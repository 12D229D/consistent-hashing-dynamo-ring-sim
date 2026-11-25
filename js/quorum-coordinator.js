/**
 * quorum-coordinator.js
 * Orquestador de lecturas y escrituras distribuidas al estilo Amazon Dynamo.
 * Gestiona quórums configurables (N, R, W), detección de consistencia fuerte vs eventual,
 * Version Vectors (Vector Clocks), Sloppy Quorum, retención de Hinted Handoffs y Read Repair.
 */

export class QuorumCoordinator {
    constructor(hashRing, dbStorage) {
        this.hashRing = hashRing;
        this.db = dbStorage;

        // Parámetros de quórum por defecto (Dynamo N=3, R=2, W=2)
        this.N = 3;
        this.R = 2;
        this.W = 2;
        this.enableSloppyQuorum = true;
        this.enableReadRepair = true;

        // Historial de eventos y transacciones
        this.eventListeners = [];
    }

    setQuorum(N, R, W) {
        this.N = Math.max(1, Math.min(N, this.hashRing.nodes.size || 1));
        this.R = Math.max(1, Math.min(R, this.N));
        this.W = Math.max(1, Math.min(W, this.N));
    }

    /**
     * Evalúa el nivel de consistencia según el teorema de quórums
     */
    getConsistencyModel() {
        const isStrictQuorum = (this.R + this.W) > this.N;
        const isFastWrite = this.W === 1;
        const isFastRead = this.R === 1;

        let statusText = '';
        let badgeColor = '';

        if (isStrictQuorum) {
            statusText = `Strong Consistency (R + W = ${this.R + this.W} > N=${this.N})`;
            badgeColor = 'hsl(145, 75%, 45%)';
        } else {
            statusText = `Eventual Consistency (R + W = ${this.R + this.W} <= N=${this.N})`;
            badgeColor = 'hsl(35, 95%, 55%)';
        }

        return {
            isStrictQuorum,
            isFastWrite,
            isFastRead,
            statusText,
            badgeColor,
            formula: `R (${this.R}) + W (${this.W}) ${isStrictQuorum ? '>' : '≤'} N (${this.N})`
        };
    }

    /**
     * Operación PUT (Escritura Distribuida):
     * 1. Determina la Preference List para la clave.
     * 2. Si hay nodos caídos y Sloppy Quorum está activo, incluye nodos sanos adicionales (fallback).
     * 3. Incrementa el Version Vector.
     * 4. Envía la escritura a las réplicas en paralelo esperando W confirmaciones.
     */
    async put(key, value) {
        const startTime = performance.now();
        const preferenceList = this.hashRing.getPreferenceList(key, this.N);
        const coordinator = preferenceList[0]?.node;

        if (!coordinator) {
            throw new Error("No hay nodos disponibles en el anillo para coordinar la petición.");
        }

        this._emitEvent({
            type: 'PUT_START',
            key,
            value,
            coordinatorId: coordinator.id,
            timestamp: Date.now()
        });

        // Obtener el vector de versiones más reciente de la clave para incrementarlo
        const existingData = await this.db.getLatestKeyVersion(key);
        const newVersionVector = { ...(existingData?.versionVector || {}) };
        newVersionVector[coordinator.id] = (newVersionVector[coordinator.id] || 0) + 1;

        // Construir la lista de destinos considerando Sloppy Quorum
        const targets = [];
        const hintedNodes = [];

        // Primero los nodos primarios de la lista de preferencia
        for (const item of preferenceList) {
            if (item.node.status === 'ALIVE') {
                targets.push({ node: item.node, isHint: false });
            } else {
                hintedNodes.push(item.node);
            }
        }

        // Si faltan réplicas para completar N y Sloppy Quorum está activo, buscar nodos fallback
        if (this.enableSloppyQuorum && targets.length < this.N) {
            const allNodes = Array.from(this.hashRing.nodes.values()).filter(n => n.status === 'ALIVE');
            for (const fallbackNode of allNodes) {
                if (!targets.some(t => t.node.id === fallbackNode.id)) {
                    const forDownNode = hintedNodes.shift();
                    if (forDownNode) {
                        targets.push({
                            node: fallbackNode,
                            isHint: true,
                            targetOriginalNodeId: forDownNode.id
                        });
                    }
                }
                if (targets.length >= this.N) break;
            }
        }

        let acks = 0;
        const nodeResponses = [];

        // Escribir en los nodos seleccionados
        for (const target of targets) {
            try {
                if (target.isHint) {
                    // Guardar como Hinted Handoff en el nodo sustituto
                    await this.db.saveHintedHandoff({
                        targetNodeId: target.targetOriginalNodeId,
                        heldByNodeId: target.node.id,
                        key,
                        value,
                        versionVector: newVersionVector,
                        timestamp: Date.now()
                    });
                    acks++;
                    nodeResponses.push({
                        nodeId: target.node.id,
                        status: 'HINT_STORED',
                        targetOriginal: target.targetOriginalNodeId
                    });
                } else {
                    // Escritura directa en réplica viva
                    await this.db.putData(target.node.id, {
                        key,
                        value,
                        versionVector: newVersionVector,
                        timestamp: Date.now(),
                        hashValue: this.hashRing.getHash(key)
                    });
                    acks++;
                    nodeResponses.push({ nodeId: target.node.id, status: 'SUCCESS' });
                }
            } catch (err) {
                nodeResponses.push({ nodeId: target.node.id, status: 'ERROR', error: err.message });
            }
        }

        const duration = (performance.now() - startTime).toFixed(2);
        const quorumSuccess = acks >= this.W;

        const result = {
            success: quorumSuccess,
            key,
            value,
            acks,
            requiredW: this.W,
            durationMs: duration,
            coordinatorId: coordinator.id,
            versionVector: newVersionVector,
            preferenceList: preferenceList.map(p => ({ id: p.node.id, status: p.node.status })),
            nodeResponses
        };

        this._emitEvent({
            type: 'PUT_COMPLETE',
            result,
            timestamp: Date.now()
        });

        if (!quorumSuccess) {
            throw new Error(`Quórum de escritura fallido: Solo ${acks}/${this.W} réplicas respondieron.`);
        }

        return result;
    }

    /**
     * Operación GET (Lectura Distribuida):
     * 1. Consulta en paralelo a R réplicas vivas de la Preference List.
     * 2. Compara los vectores de versión recibidos.
     * 3. Si detecta divergencias o réplicas desactualizadas, dispara Read Repair asíncrono.
     */
    async get(key) {
        const startTime = performance.now();
        const preferenceList = this.hashRing.getPreferenceList(key, this.N);
        const coordinator = preferenceList[0]?.node;

        if (!coordinator) {
            throw new Error("No hay nodos disponibles para coordinar la lectura.");
        }

        this._emitEvent({
            type: 'GET_START',
            key,
            coordinatorId: coordinator.id,
            timestamp: Date.now()
        });

        const aliveReplicas = preferenceList.filter(p => p.node.status === 'ALIVE');
        const replicasToQuery = aliveReplicas.slice(0, Math.max(this.R, aliveReplicas.length));

        const reads = [];
        for (const item of replicasToQuery) {
            const data = await this.db.getData(item.node.id, key);
            reads.push({
                nodeId: item.node.id,
                data
            });
        }

        const validReads = reads.filter(r => r.data !== null);
        const acks = reads.length;
        const quorumSuccess = acks >= this.R;

        if (!quorumSuccess) {
            throw new Error(`Quórum de lectura fallido: Solo ${acks}/${this.R} réplicas respondieron.`);
        }

        // Reconciliación de versiones basada en Version Vectors
        const reconciliation = this._reconcileVersions(validReads);
        let readRepairTriggered = false;

        // Si hay divergencia o réplicas rezagadas, activar Read Repair
        if (this.enableReadRepair && reconciliation.outdatedNodes.length > 0 && reconciliation.latestValue) {
            readRepairTriggered = true;
            this._triggerReadRepair(key, reconciliation.latestValue, reconciliation.latestVector, reconciliation.outdatedNodes);
        }

        const duration = (performance.now() - startTime).toFixed(2);

        const result = {
            success: true,
            key,
            value: reconciliation.latestValue,
            versionVector: reconciliation.latestVector,
            isConflict: reconciliation.isConflict,
            siblings: reconciliation.siblings,
            readRepairTriggered,
            outdatedNodes: reconciliation.outdatedNodes,
            acks,
            requiredR: this.R,
            durationMs: duration,
            coordinatorId: coordinator.id,
            reads: reads.map(r => ({
                nodeId: r.nodeId,
                found: !!r.data,
                vector: r.data?.versionVector || {}
            }))
        };

        this._emitEvent({
            type: 'GET_COMPLETE',
            result,
            timestamp: Date.now()
        });

        return result;
    }

    /**
     * Compara los Version Vectors de las réplicas para determinar la versión dominante o conflicto (siblings)
     */
    _reconcileVersions(validReads) {
        if (validReads.length === 0) {
            return { latestValue: null, latestVector: {}, isConflict: false, siblings: [], outdatedNodes: [] };
        }

        let dominant = validReads[0].data;
        const outdatedNodes = [];
        let isConflict = false;
        const siblings = [];

        for (let i = 1; i < validReads.length; i++) {
            const current = validReads[i].data;
            const comp = this._compareVersionVectors(dominant.versionVector, current.versionVector);

            if (comp === 1) {
                // dominant domina a current
                outdatedNodes.push(validReads[i].nodeId);
            } else if (comp === -1) {
                // current domina a dominant
                outdatedNodes.push(validReads[0].nodeId);
                dominant = current;
            } else if (comp === 0) {
                // Conflicto concurrente (vectores incomparables) -> Generar Sibling
                isConflict = true;
                siblings.push(dominant.value, current.value);
                // En Dynamo, se retiene la versión con mayor timestamp como valor provisional
                if (current.timestamp > dominant.timestamp) {
                    dominant = current;
                }
            }
        }

        return {
            latestValue: dominant?.value,
            latestVector: dominant?.versionVector || {},
            isConflict,
            siblings: Array.from(new Set(siblings)),
            outdatedNodes
        };
    }

    /**
     * Retorna:
     *  1 si V1 domina estrictamente a V2 (V1 > V2)
     * -1 si V2 domina estrictamente a V1 (V2 > V1)
     *  0 si son concurrentes o idénticos
     */
    _compareVersionVectors(v1 = {}, v2 = {}) {
        let v1Greater = false;
        let v2Greater = false;

        const allKeys = new Set([...Object.keys(v1), ...Object.keys(v2)]);

        for (const k of allKeys) {
            const val1 = v1[k] || 0;
            const val2 = v2[k] || 0;

            if (val1 > val2) v1Greater = true;
            if (val2 > val1) v2Greater = true;
        }

        if (v1Greater && !v2Greater) return 1;
        if (v2Greater && !v1Greater) return -1;
        return 0; // Concurrentes o idénticos
    }

    /**
     * Dispara Read Repair en segundo plano hacia los nodos con datos desactualizados
     */
    async _triggerReadRepair(key, value, versionVector, outdatedNodeIds) {
        for (const nodeId of outdatedNodeIds) {
            await this.db.putData(nodeId, {
                key,
                value,
                versionVector,
                timestamp: Date.now(),
                hashValue: this.hashRing.getHash(key)
            });
            this._emitEvent({
                type: 'READ_REPAIR',
                key,
                targetNodeId: nodeId,
                timestamp: Date.now()
            });
        }
    }

    /**
     * Entrega las pistas acumuladas (Hinted Handoff) una vez que un nodo se recupera
     */
    async deliverHintedHandoffsForNode(nodeId) {
        const pendingHints = await this.db.getPendingHintsForNode(nodeId);
        let deliveredCount = 0;

        for (const hint of pendingHints) {
            await this.db.putData(nodeId, {
                key: hint.keyName,
                value: hint.value,
                versionVector: JSON.parse(hint.versionVector),
                timestamp: hint.timestamp,
                hashValue: this.hashRing.getHash(hint.keyName)
            });
            await this.db.markHintDelivered(hint.id);
            deliveredCount++;
        }

        if (deliveredCount > 0) {
            this._emitEvent({
                type: 'HINTS_DELIVERED',
                targetNodeId: nodeId,
                deliveredCount,
                timestamp: Date.now()
            });
        }

        return deliveredCount;
    }

    onEvent(callback) {
        this.eventListeners.push(callback);
    }

    _emitEvent(event) {
        for (const cb of this.eventListeners) {
            try { cb(event); } catch (e) { console.error(e); }
        }
    }
}
