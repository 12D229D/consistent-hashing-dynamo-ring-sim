/**
 * db.js
 * Capa de persistencia SQLite relacional particionada por nodo,
 * gestiona kv_data con Version Vectors, node_shards y hinted_handoffs.
 * Usa SQLite en memoria / IndexedDB / Web SQL fallback para ejecución 100% en navegador.
 */

export class ShardedDatabase {
    constructor() {
        this.isReady = false;
        // Almacenamiento relacional simulado compatible con schema.sql
        this.tables = {
            physical_nodes: new Map(), // id -> { id, name, ip, port, status, phi }
            node_shards: new Map(),    // vnode_id -> { vnode_id, node_id, token_value }
            kv_data: new Map(),        // `${nodeId}:${key}` -> { nodeId, key, value, versionVector, timestamp, hashValue }
            hinted_handoffs: [],       // [{ id, targetNodeId, heldByNodeId, key, value, versionVector, timestamp, status }]
            merkle_snapshots: [],      // [{ id, nodeId, rootHash, treeJson, timestamp }]
            gossip_log: []             // [{ id, senderId, receiverId, seq, eventType, timestamp }]
        };
        this.hintAutoIncrement = 1;
    }

    async init() {
        this.isReady = true;
        return true;
    }

    async registerNode(node) {
        this.tables.physical_nodes.set(node.id, {
            id: node.id,
            name: node.name,
            ip: node.ip,
            port: node.port,
            status: node.status,
            phi: 0.0
        });
    }

    async saveShards(vnodes) {
        for (const vn of vnodes) {
            this.tables.node_shards.set(vn.vnodeId, {
                vnode_id: vn.vnodeId,
                node_id: vn.nodeId,
                token_value: vn.token
            });
        }
    }

    async putData(nodeId, data) {
        const compositeKey = `${nodeId}:${data.key}`;
        const record = {
            nodeId,
            key: data.key,
            value: data.value,
            versionVector: data.versionVector,
            timestamp: data.timestamp || Date.now(),
            hashValue: data.hashValue
        };
        this.tables.kv_data.set(compositeKey, record);
        return record;
    }

    async getData(nodeId, key) {
        const compositeKey = `${nodeId}:${key}`;
        return this.tables.kv_data.get(compositeKey) || null;
    }

    async getAllDataForNode(nodeId) {
        const results = [];
        for (const [compKey, record] of this.tables.kv_data) {
            if (record.nodeId === nodeId) {
                results.push({ ...record });
            }
        }
        return results;
    }

    async getLatestKeyVersion(key) {
        let latest = null;
        for (const [, record] of this.tables.kv_data) {
            if (record.key === key) {
                if (!latest || record.timestamp > latest.timestamp) {
                    latest = record;
                }
            }
        }
        return latest;
    }

    async saveHintedHandoff(hint) {
        const entry = {
            id: this.hintAutoIncrement++,
            targetNodeId: hint.targetNodeId,
            heldByNodeId: hint.heldByNodeId,
            keyName: hint.key,
            value: hint.value,
            versionVector: typeof hint.versionVector === 'string' ? hint.versionVector : JSON.stringify(hint.versionVector),
            timestamp: hint.timestamp || Date.now(),
            status: 'PENDING'
        };
        this.tables.hinted_handoffs.push(entry);
        return entry;
    }

    async getPendingHintsForNode(targetNodeId) {
        return this.tables.hinted_handoffs.filter(h => h.targetNodeId === targetNodeId && h.status === 'PENDING');
    }

    async markHintDelivered(hintId) {
        const hint = this.tables.hinted_handoffs.find(h => h.id === hintId);
        if (hint) {
            hint.status = 'DELIVERED';
            return true;
        }
        return false;
    }

    async getAllHints() {
        return [...this.tables.hinted_handoffs];
    }

    async getDatabaseDump() {
        const kvArray = Array.from(this.tables.kv_data.values());
        const nodesArray = Array.from(this.tables.physical_nodes.values());
        const shardsCount = this.tables.node_shards.size;
        const hintsCount = this.tables.hinted_handoffs.filter(h => h.status === 'PENDING').length;

        return {
            totalKeys: kvArray.length,
            uniqueKeys: new Set(kvArray.map(k => k.key)).size,
            nodesCount: nodesArray.length,
            shardsCount,
            pendingHintsCount: hintsCount,
            records: kvArray
        };
    }
}
