/**
 * hash-ring.js
 * Algoritmo de Consistent Hashing determinista con soporte para Nodos Virtuales (vnodes),
 * Preference List (Lista de Preferencia) de réplicas únicas y métricas de dispersión.
 */

export class HashUtil {
    /**
     * MurmurHash3 32-bit determinista y de alta velocidad.
     * Genera un valor entero positivo sin signo en el rango [0, 2^32 - 1].
     */
    static murmurHash3(key, seed = 0x9747b28c) {
        let remainder, bytes, h1, k1;
        remainder = key.length & 3;
        bytes = key.length - remainder;
        h1 = seed;

        const c1 = 0xcc9e2d51;
        const c2 = 0x1b873593;

        let i = 0;
        while (i < bytes) {
            k1 = ((key.charCodeAt(i) & 0xff)) |
                 ((key.charCodeAt(++i) & 0xff) << 8) |
                 ((key.charCodeAt(++i) & 0xff) << 16) |
                 ((key.charCodeAt(++i) & 0xff) << 24);
            ++i;

            k1 = Math.imul(k1, c1);
            k1 = (k1 << 15) | (k1 >>> 17);
            k1 = Math.imul(k1, c2);

            h1 ^= k1;
            h1 = (h1 << 13) | (h1 >>> 19);
            h1 = Math.imul(h1, 5) + 0xe6546b64;
        }

        k1 = 0;
        switch (remainder) {
            case 3:
                k1 ^= (key.charCodeAt(i + 2) & 0xff) << 16;
                // fall through
            case 2:
                k1 ^= (key.charCodeAt(i + 1) & 0xff) << 8;
                // fall through
            case 1:
                k1 ^= (key.charCodeAt(i) & 0xff);
                k1 = Math.imul(k1, c1);
                k1 = (k1 << 15) | (k1 >>> 17);
                k1 = Math.imul(k1, c2);
                h1 ^= k1;
        }

        h1 ^= key.length;
        h1 ^= h1 >>> 16;
        h1 = Math.imul(h1, 0x85ebca6b);
        h1 ^= h1 >>> 13;
        h1 = Math.imul(h1, 0xc2b2ae35);
        h1 ^= h1 >>> 16;

        return h1 >>> 0; // Garantizar entero sin signo de 32 bits
    }

    /**
     * SHA-256 determinista mapeado a entero de 32 bits
     */
    static async sha256Int(key) {
        const msgUint8 = new TextEncoder().encode(key);
        const hashBuffer = await crypto.subtle.digest('SHA-256', msgUint8);
        const hashArray = new DataView(hashBuffer);
        return hashArray.getUint32(0, false); // Tomar los primeros 32 bits
    }
}

export class HashRing {
    constructor(options = {}) {
        this.vnodesPerNode = options.vnodesPerNode || 3;
        this.hashAlgorithm = options.hashAlgorithm || 'murmur3'; // 'murmur3' o 'sha256'
        
        // Estructura del anillo: lista ordenada de tokens
        // [{ token: 12345, nodeId: 'node-A', vnodeIndex: 0, vnodeId: 'node-A#0' }]
        this.ring = [];
        this.nodes = new Map(); // nodeId -> { id, name, color, status, ip, port, keysCount }
    }

    setVnodesCount(count) {
        this.vnodesPerNode = Math.max(1, Math.min(count, 32));
        this.rebuildRing();
    }

    setHashAlgorithm(algorithm) {
        this.hashAlgorithm = algorithm;
        this.rebuildRing();
    }

    getHash(input) {
        if (this.hashAlgorithm === 'murmur3') {
            return HashUtil.murmurHash3(input);
        }
        // Fallback síncrono para sha256 aproximado usando murmur con semilla alternativa o hash
        return HashUtil.murmurHash3(input, 0x5bd1e995);
    }

    /**
     * Registra un nuevo nodo físico en el anillo y genera sus vnodes correspondientes
     */
    addNode(node) {
        if (this.nodes.has(node.id)) {
            return false;
        }

        const nodeData = {
            id: node.id,
            name: node.name || `Node ${node.id.toUpperCase()}`,
            color: node.color || this._generateNodeColor(node.id),
            status: node.status || 'ALIVE', // 'ALIVE', 'DEAD', 'SUSPECT'
            ip: node.ip || `192.168.1.${this.nodes.size + 10}`,
            port: node.port || 7000 + this.nodes.size,
            keysCount: 0
        };

        this.nodes.set(node.id, nodeData);

        for (let i = 0; i < this.vnodesPerNode; i++) {
            const vnodeId = `${node.id}#vn${i}`;
            const token = this.getHash(vnodeId);
            this.ring.push({
                token,
                nodeId: node.id,
                vnodeIndex: i,
                vnodeId
            });
        }

        this._sortRing();
        return true;
    }

    /**
     * Remueve un nodo físico del anillo y elimina todos sus tokens
     */
    removeNode(nodeId) {
        if (!this.nodes.has(nodeId)) return false;

        this.nodes.delete(nodeId);
        this.ring = this.ring.filter(item => item.nodeId !== nodeId);
        this._sortRing();
        return true;
    }

    /**
     * Reconstruye todos los tokens del anillo si cambia la configuración de vnodes
     */
    rebuildRing() {
        this.ring = [];
        for (const [nodeId] of this.nodes) {
            for (let i = 0; i < this.vnodesPerNode; i++) {
                const vnodeId = `${nodeId}#vn${i}`;
                const token = this.getHash(vnodeId);
                this.ring.push({
                    token,
                    nodeId,
                    vnodeIndex: i,
                    vnodeId
                });
            }
        }
        this._sortRing();
    }

    _sortRing() {
        this.ring.sort((a, b) => a.token - b.token);
    }

    /**
     * Búsqueda binaria para encontrar el token inmediatamente superior o igual a keyHash (sentido horario)
     */
    findVnodeIndex(keyHash) {
        if (this.ring.length === 0) return -1;

        let low = 0;
        let high = this.ring.length - 1;

        if (keyHash > this.ring[high].token || keyHash <= this.ring[0].token) {
            return 0; // Wrap around circular
        }

        while (low <= high) {
            const mid = Math.floor((low + high) / 2);
            if (this.ring[mid].token >= keyHash) {
                if (mid === 0 || this.ring[mid - 1].token < keyHash) {
                    return mid;
                }
                high = mid - 1;
            } else {
                low = mid + 1;
            }
        }

        return 0;
    }

    /**
     * Retorna el nodo físico primario (coordinador natural) para una clave dada
     */
    getCoordinatorNode(key) {
        const hash = this.getHash(key);
        const idx = this.findVnodeIndex(hash);
        if (idx === -1) return null;
        const targetVnode = this.ring[idx];
        return {
            hash,
            vnode: targetVnode,
            node: this.nodes.get(targetVnode.nodeId)
        };
    }

    /**
     * Calcula la Preference List (Lista de Preferencia) de tamaño N.
     * Contiene exactamente N nodos físicos DISTINTOS en sentido horario desde el token inicial.
     */
    getPreferenceList(key, N = 3) {
        if (this.ring.length === 0) return [];
        const hash = this.getHash(key);
        const startIndex = this.findVnodeIndex(hash);

        const preferenceList = [];
        const seenNodeIds = new Set();
        const totalVnodes = this.ring.length;

        for (let i = 0; i < totalVnodes; i++) {
            const currentIndex = (startIndex + i) % totalVnodes;
            const currentVnode = this.ring[currentIndex];
            const currentPhysicalNode = this.nodes.get(currentVnode.nodeId);

            if (!seenNodeIds.has(currentVnode.nodeId)) {
                seenNodeIds.add(currentVnode.nodeId);
                preferenceList.push({
                    rank: preferenceList.length + 1,
                    isCoordinator: preferenceList.length === 0,
                    node: currentPhysicalNode,
                    vnode: currentVnode,
                    token: currentVnode.token
                });
            }

            if (preferenceList.length >= N || seenNodeIds.size >= this.nodes.size) {
                break;
            }
        }

        return preferenceList;
    }

    /**
     * Calcula el rango de tokens bajo la responsabilidad de cada vnode
     */
    getVnodeRanges() {
        if (this.ring.length === 0) return [];
        const ranges = [];
        const maxToken = 0xFFFFFFFF;

        for (let i = 0; i < this.ring.length; i++) {
            const current = this.ring[i];
            const prevIndex = (i === 0) ? this.ring.length - 1 : i - 1;
            const prev = this.ring[prevIndex];

            let startToken = (prev.token + 1) >>> 0;
            let endToken = current.token >>> 0;

            let span;
            if (endToken >= startToken) {
                span = endToken - startToken + 1;
            } else {
                span = (maxToken - startToken + 1) + (endToken + 1);
            }

            const percentage = ((span / (maxToken + 1)) * 100);

            ranges.push({
                vnodeId: current.vnodeId,
                nodeId: current.nodeId,
                token: current.token,
                startToken,
                endToken,
                span,
                percentage
            });
        }

        return ranges;
    }

    /**
     * Calcula métricas de balanceo de carga: porcentaje por nodo físico y desviación estándar
     */
    getDistributionStats() {
        const ranges = this.getVnodeRanges();
        const nodeStats = new Map();

        for (const [nodeId, node] of this.nodes) {
            nodeStats.set(nodeId, {
                id: nodeId,
                name: node.name,
                color: node.color,
                status: node.status,
                totalPercentage: 0,
                vnodesCount: 0,
                keysCount: node.keysCount || 0
            });
        }

        for (const r of ranges) {
            const stat = nodeStats.get(r.nodeId);
            if (stat) {
                stat.totalPercentage += r.percentage;
                stat.vnodesCount += 1;
            }
        }

        const totalNodes = this.nodes.size;
        const idealPercentage = totalNodes > 0 ? (100 / totalNodes) : 0;
        let varianceSum = 0;

        const statsArray = Array.from(nodeStats.values());
        for (const s of statsArray) {
            varianceSum += Math.pow(s.totalPercentage - idealPercentage, 2);
        }

        const stdDev = totalNodes > 0 ? Math.sqrt(varianceSum / totalNodes) : 0;

        return {
            nodes: statsArray,
            idealPercentage,
            stdDev: Number(stdDev.toFixed(2)),
            balanceScore: Math.max(0, Number((100 - (stdDev * 3)).toFixed(1))) // 100 es balance perfecto
        };
    }

    _generateNodeColor(nodeId) {
        // Paleta HSL estética adaptada a DESIGN.md
        const colors = [
            'hsl(215, 90%, 55%)', // Azul neón
            'hsl(165, 80%, 45%)', // Esmeralda / Menta
            'hsl(280, 85%, 65%)', // Púrpura eléctrico
            'hsl(35, 95%, 55%)',  // Ámbar brillante
            'hsl(340, 85%, 60%)', // Rosa fucsia
            'hsl(190, 95%, 50%)', // Cian / Turquesa
            'hsl(120, 60%, 50%)', // Lima
            'hsl(15, 90%, 60%)'   // Coral naranja
        ];
        const hash = HashUtil.murmurHash3(nodeId);
        return colors[hash % colors.length];
    }
}
