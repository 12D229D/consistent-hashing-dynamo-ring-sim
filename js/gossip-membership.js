/**
 * gossip-membership.js
 * Protocolo de membresía epidémico (Gossip Protocol) y detector de caídas Phi Accrual.
 * Permite a los nodos del anillo propagar el estado de salud del clúster de forma descentralizada.
 */

export class PhiAccrualFailureDetector {
    constructor(threshold = 8.0, windowSize = 20) {
        this.threshold = threshold; // Phi > 8 se considera sospechoso; Phi > 12 caído
        this.windowSize = windowSize;
        this.intervals = []; // Historial de intervalos entre heartbeats (ms)
        this.lastHeartbeatTimestamp = Date.now();
    }

    recordHeartbeat(now = Date.now()) {
        if (this.lastHeartbeatTimestamp > 0) {
            const interval = now - this.lastHeartbeatTimestamp;
            this.intervals.push(interval);
            if (this.intervals.length > this.windowSize) {
                this.intervals.shift();
            }
        }
        this.lastHeartbeatTimestamp = now;
    }

    /**
     * Calcula el valor de sospecha Phi según la distribución normal de intervalos
     * phi = -log10(P(intervalo >= delta))
     */
    computePhi(now = Date.now()) {
        if (this.intervals.length === 0) return 0.0;

        const delta = now - this.lastHeartbeatTimestamp;
        const mean = this.intervals.reduce((a, b) => a + b, 0) / this.intervals.length;

        let variance = 0;
        for (const val of this.intervals) {
            variance += Math.pow(val - mean, 2);
        }
        const stdDev = Math.sqrt(variance / this.intervals.length) || 1.0;

        // Aproximación de la función acumulada de distribución normal para calcular probabilidad de fallo
        const y = (delta - mean) / stdDev;
        const e = Math.exp(-y * (1.5976 + 0.070566 * y * y));
        const probability = 1.0 / (1.0 + e);

        // Si el tiempo transcurrido es mucho mayor a la media esperada
        if (delta > mean * 4) {
            const multiplier = delta / mean;
            return Math.min(20, (multiplier * 3.5));
        }

        const phi = -Math.log10(Math.max(1e-12, 1.0 - probability));
        return Math.max(0, Number(phi.toFixed(2)));
    }

    isSuspicious(now = Date.now()) {
        return this.computePhi(now) >= this.threshold;
    }
}

export class GossipCluster {
    constructor(hashRing) {
        this.hashRing = hashRing;
        this.heartbeatSequence = 0;
        this.peerStates = new Map(); // nodeId -> { nodeId, heartbeatSeq, status, phiDetector, lastSeen }
        this.gossipLog = [];
        this.isRunning = false;
        this.timer = null;
        this.gossipFanout = 2; // Cantidad de peers a los que contacta en cada ronda
        this.onGossipListeners = [];

        this._initCluster();
    }

    _initCluster() {
        for (const [nodeId, node] of this.hashRing.nodes) {
            const detector = new PhiAccrualFailureDetector(8.0, 15);
            // Pre-poblar con latencias típicas saludables (~1000ms)
            for (let i = 0; i < 5; i++) detector.recordHeartbeat(Date.now() - (5 - i) * 1000);

            this.peerStates.set(nodeId, {
                nodeId,
                heartbeatSeq: 1,
                status: node.status,
                detector,
                lastSeen: Date.now()
            });
        }
    }

    startGossip(intervalMs = 1500) {
        if (this.isRunning) return;
        this.isRunning = true;
        this.timer = setInterval(() => this.runGossipRound(), intervalMs);
    }

    stopGossip() {
        this.isRunning = false;
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }

    /**
     * Ejecuta una ronda del protocolo Gossip:
     * 1. Cada nodo vivo incrementa su heartbeat counter.
     * 2. Elige aleatoriamente `gossipFanout` nodos pares para intercambiar el digest de estados.
     * 3. Evalúa el Phi Accrual detector para marcar nodos caídos o recuperados.
     */
    runGossipRound() {
        const now = Date.now();
        const aliveNodes = Array.from(this.hashRing.nodes.values()).filter(n => n.status === 'ALIVE');

        if (aliveNodes.length === 0) return;

        // Actualizar heartbeats de nodos vivos
        for (const node of aliveNodes) {
            const state = this.peerStates.get(node.id);
            if (state) {
                state.heartbeatSeq += 1;
                state.detector.recordHeartbeat(now);
                state.lastSeen = now;
            }
        }

        // Simular intercambio epidémico
        for (const sender of aliveNodes) {
            const possiblePeers = aliveNodes.filter(n => n.id !== sender.id);
            if (possiblePeers.length === 0) continue;

            // Seleccionar aleatoriamente
            const targetPeer = possiblePeers[Math.floor(Math.random() * possiblePeers.length)];

            this._logGossipEvent({
                senderId: sender.id,
                receiverId: targetPeer.id,
                seq: this.peerStates.get(sender.id)?.heartbeatSeq || 0,
                type: 'HEARTBEAT_EXCHANGE',
                timestamp: now
            });
        }

        // Inspeccionar fallos con Phi Accrual
        for (const [nodeId, state] of this.peerStates) {
            const physicalNode = this.hashRing.nodes.get(nodeId);
            if (!physicalNode) continue;

            const phi = state.detector.computePhi(now);
            physicalNode.phi = phi;

            if (physicalNode.status === 'ALIVE' && phi >= 8.0) {
                // Nodo sospechoso o caído detectado por el cluster
                this._logGossipEvent({
                    senderId: 'CLUSTER_GOSSIP',
                    receiverId: nodeId,
                    seq: state.heartbeatSeq,
                    type: 'NODE_SUSPECTED',
                    details: `Phi Accrual score = ${phi} excede el umbral seguro.`,
                    timestamp: now
                });
            }
        }

        this._emitUpdate();
    }

    /**
     * Simula caída forzada de un nodo (Crash injection)
     */
    crashNode(nodeId) {
        const node = this.hashRing.nodes.get(nodeId);
        if (node) {
            node.status = 'DEAD';
            const state = this.peerStates.get(nodeId);
            if (state) {
                state.status = 'DEAD';
            }
            this._logGossipEvent({
                senderId: 'ADMIN_FAULT_INJECTION',
                receiverId: nodeId,
                seq: 0,
                type: 'NODE_CRASHED',
                details: `Nodo ${node.name} desconectado manualmente del clúster.`,
                timestamp: Date.now()
            });
            this._emitUpdate();
        }
    }

    /**
     * Recupera un nodo caído (Recovery injection)
     */
    recoverNode(nodeId) {
        const node = this.hashRing.nodes.get(nodeId);
        if (node) {
            node.status = 'ALIVE';
            const state = this.peerStates.get(nodeId);
            if (state) {
                state.status = 'ALIVE';
                state.lastSeen = Date.now();
                state.detector.recordHeartbeat(Date.now());
            }
            this._logGossipEvent({
                senderId: 'ADMIN_FAULT_INJECTION',
                receiverId: nodeId,
                seq: 0,
                type: 'NODE_RECOVERED',
                details: `Nodo ${node.name} reintegrado. Listo para recibir Hinted Handoffs.`,
                timestamp: Date.now()
            });
            this._emitUpdate();
        }
    }

    _logGossipEvent(event) {
        this.gossipLog.unshift(event);
        if (this.gossipLog.length > 50) {
            this.gossipLog.pop();
        }
    }

    onUpdate(cb) {
        this.onGossipListeners.push(cb);
    }

    _emitUpdate() {
        for (const cb of this.onGossipListeners) {
            try { cb(this.gossipLog); } catch (e) { console.error(e); }
        }
    }
}
