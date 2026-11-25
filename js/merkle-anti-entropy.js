/**
 * merkle-anti-entropy.js
 * Generador, inspector y comparador de Árboles de Merkle para sincronización
 * eficiente de réplicas en segundo plano (Active Anti-Entropy al estilo Dynamo).
 */

import { HashUtil } from './hash-ring.js';

export class MerkleNode {
    constructor(hash = '', left = null, right = null, range = null, keys = []) {
        this.hash = hash;
        this.left = left;
        this.right = right;
        this.range = range; // { start, end }
        this.keys = keys;   // Claves contenidas en esta hoja
    }

    isLeaf() {
        return this.left === null && this.right === null;
    }
}

export class MerkleTree {
    constructor(depth = 4) {
        this.depth = depth; // Por defecto 4 niveles = 16 cubos de hash (buckets)
        this.root = null;
    }

    /**
     * Construye un árbol de Merkle a partir de un conjunto de pares clave-valor de un nodo
     */
    buildTree(records = []) {
        const numBuckets = Math.pow(2, this.depth);
        const maxToken = 0xFFFFFFFF;
        const bucketSpan = Math.floor((maxToken + 1) / numBuckets);

        // Crear los cubos (hojas base)
        const buckets = Array.from({ length: numBuckets }, (_, i) => {
            const start = i * bucketSpan;
            const end = (i === numBuckets - 1) ? maxToken : (start + bucketSpan - 1);
            return {
                start,
                end,
                keys: [],
                leafHash: '00000000'
            };
        });

        // Distribuir cada registro en su cubo correspondiente según su hash
        for (const item of records) {
            const hash = item.hashValue !== undefined ? item.hashValue : HashUtil.murmurHash3(item.key);
            const bucketIndex = Math.min(Math.floor(hash / bucketSpan), numBuckets - 1);
            buckets[bucketIndex].keys.push(item);
        }

        // Calcular el hash de cada cubo (hoja) combinando los hashes de sus claves y versiones
        const leafNodes = buckets.map(b => {
            let combinedStr = '';
            // Ordenar claves alfabéticamente para determinismo
            b.keys.sort((a, b) => a.key.localeCompare(b.key));
            for (const k of b.keys) {
                const vecStr = typeof k.versionVector === 'string' ? k.versionVector : JSON.stringify(k.versionVector);
                combinedStr += `${k.key}:${k.value}:${vecStr};`;
            }

            const leafHash = combinedStr.length > 0 
                ? HashUtil.murmurHash3(combinedStr).toString(16).padStart(8, '0')
                : '00000000';

            return new MerkleNode(leafHash, null, null, { start: b.start, end: b.end }, b.keys);
        });

        // Elevar el árbol binario hasta la raíz
        let currentLevel = leafNodes;
        while (currentLevel.length > 1) {
            const nextLevel = [];
            for (let i = 0; i < currentLevel.length; i += 2) {
                const left = currentLevel[i];
                const right = currentLevel[i + 1] || left;

                const parentHash = HashUtil.murmurHash3(`${left.hash}:${right.hash}`).toString(16).padStart(8, '0');
                const parentRange = {
                    start: left.range.start,
                    end: right.range.end
                };

                const parentNode = new MerkleNode(parentHash, left, right, parentRange);
                nextLevel.push(parentNode);
            }
            currentLevel = nextLevel;
        }

        this.root = currentLevel[0] || new MerkleNode('00000000', null, null, { start: 0, end: maxToken });
        return this.root;
    }

    /**
     * Compara dos árboles de Merkle y encuentra los rangos disjuntos (divergentes)
     * Complejidad: O(log N) para encontrar diferencias sin transferir todos los datos.
     */
    static compareTrees(treeA, treeB) {
        const divergentRanges = [];
        const diffKeys = [];

        function traverse(nodeA, nodeB) {
            if (!nodeA || !nodeB) return;

            // Si los hashes coinciden en este nivel, toda la subrama es idéntica
            if (nodeA.hash === nodeB.hash) {
                return;
            }

            // Si llegamos a hojas y los hashes difieren, hay discrepancia
            if (nodeA.isLeaf() && nodeB.isLeaf()) {
                divergentRanges.push({
                    range: nodeA.range,
                    hashA: nodeA.hash,
                    hashB: nodeB.hash,
                    keysInA: nodeA.keys,
                    keysInB: nodeB.keys
                });

                // Extraer claves discrepantes
                const keysA = new Set(nodeA.keys.map(k => k.key));
                const keysB = new Set(nodeB.keys.map(k => k.key));

                for (const k of nodeA.keys) {
                    const matchB = nodeB.keys.find(b => b.key === k.key);
                    if (!matchB || JSON.stringify(matchB.versionVector) !== JSON.stringify(k.versionVector)) {
                        diffKeys.push({ key: k.key, side: 'DIVERGENT' });
                    }
                }
                for (const k of nodeB.keys) {
                    if (!keysA.has(k.key)) {
                        diffKeys.push({ key: k.key, side: 'MISSING_IN_A' });
                    }
                }
                return;
            }

            // Descender recursivamente por la rama izquierda y derecha
            traverse(nodeA.left, nodeB.left);
            traverse(nodeA.right, nodeB.right);
        }

        traverse(treeA.root, treeB.root);

        return {
            isIdentical: divergentRanges.length === 0,
            divergentRanges,
            diffKeysCount: diffKeys.length,
            divergentBucketsCount: divergentRanges.length
        };
    }

    /**
     * Serializa el árbol para renderizado visual jerárquico
     */
    toJSON() {
        function serialize(node) {
            if (!node) return null;
            return {
                hash: node.hash,
                isLeaf: node.isLeaf(),
                range: node.range,
                keysCount: node.keys ? node.keys.length : 0,
                left: serialize(node.left),
                right: serialize(node.right)
            };
        }
        return serialize(this.root);
    }
}
