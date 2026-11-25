/**
 * app.js
 * Controlador principal e integrador de la aplicación.
 * Conecta el Anillo de Hash, Coordinador de Quórums, Árboles de Merkle,
 * Base de Datos Sharded SQLite y visualización interactiva Canvas 2D.
 */

import { HashRing, HashUtil } from './hash-ring.js';
import { QuorumCoordinator } from './quorum-coordinator.js';
import { ShardedDatabase } from './db.js';
import { MerkleTree } from './merkle-anti-entropy.js';
import { GossipCluster } from './gossip-membership.js';

class DynamoSimulatorApp {
    constructor() {
        this.db = new ShardedDatabase();
        this.hashRing = new HashRing({ vnodesPerNode: 3, hashAlgorithm: 'murmur3' });
        this.quorum = new QuorumCoordinator(this.hashRing, this.db);
        this.gossip = null;

        this.canvas = document.getElementById('ringCanvas');
        this.ctx = this.canvas.getContext('2d');

        this.activeKeys = []; // Claves dibujadas en el anillo
        this.lastSelectedKey = null;

        this.init();
    }

    async init() {
        await this.db.init();

        // Crear nodos físicos iniciales
        const initialNodes = [
            { id: 'node-A', name: 'Nodo Alfa', color: 'hsl(215, 90%, 55%)' },
            { id: 'node-B', name: 'Nodo Beta', color: 'hsl(165, 80%, 45%)' },
            { id: 'node-C', name: 'Nodo Gamma', color: 'hsl(280, 85%, 65%)' },
            { id: 'node-D', name: 'Nodo Delta', color: 'hsl(35, 95%, 55%)' }
        ];

        for (const n of initialNodes) {
            this.hashRing.addNode(n);
            await this.db.registerNode(n);
        }
        await this.db.saveShards(this.hashRing.ring);

        // Iniciar cluster Gossip
        this.gossip = new GossipCluster(this.hashRing);
        this.gossip.startGossip(1500);

        this.bindEvents();
        this.renderAll();

        // Suscribirse a eventos de quórum y gossip para refrescar terminal
        this.quorum.onEvent(event => this.handleQuorumEvent(event));
        this.gossip.onUpdate(logs => this.renderGossipLogs(logs));
    }

    bindEvents() {
        // Sliders Quórum
        const sliderN = document.getElementById('sliderN');
        const sliderR = document.getElementById('sliderR');
        const sliderW = document.getElementById('sliderW');
        const vnodesSlider = document.getElementById('vnodesSlider');
        const hashAlgoSelect = document.getElementById('hashAlgoSelect');

        const updateQuorumSliders = () => {
            const N = parseInt(sliderN.value, 10);
            const R = parseInt(sliderR.value, 10);
            const W = parseInt(sliderW.value, 10);

            document.getElementById('valN').textContent = N;
            document.getElementById('valR').textContent = R;
            document.getElementById('valW').textContent = W;

            this.quorum.setQuorum(N, R, W);
            this.updateCAPBadge();
        };

        sliderN.addEventListener('input', updateQuorumSliders);
        sliderR.addEventListener('input', updateQuorumSliders);
        sliderW.addEventListener('input', updateQuorumSliders);

        vnodesSlider.addEventListener('input', (e) => {
            const val = parseInt(e.target.value, 10);
            document.getElementById('vnodesVal').textContent = val;
            this.hashRing.setVnodesCount(val);
            this.db.saveShards(this.hashRing.ring);
            this.renderAll();
        });

        hashAlgoSelect.addEventListener('change', (e) => {
            this.hashRing.setHashAlgorithm(e.target.value);
            this.db.saveShards(this.hashRing.ring);
            this.renderAll();
        });

        // Checkboxes
        document.getElementById('checkSloppyQuorum').addEventListener('change', (e) => {
            this.quorum.enableSloppyQuorum = e.target.checked;
        });

        document.getElementById('checkReadRepair').addEventListener('change', (e) => {
            this.quorum.enableReadRepair = e.target.checked;
        });

        // Botones de Nodos (Añadir / Retirar)
        document.getElementById('btnAddNode').addEventListener('click', () => this.addNewPhysicalNode());
        document.getElementById('btnRemoveNode').addEventListener('click', () => this.removePhysicalNode());

        // Inyección de Fallos
        document.getElementById('btnCrashNode').addEventListener('click', () => {
            const nodeId = document.getElementById('selectTargetNode').value;
            if (nodeId) {
                this.gossip.crashNode(nodeId);
                this.renderAll();
            }
        });

        document.getElementById('btnRecoverNode').addEventListener('click', async () => {
            const nodeId = document.getElementById('selectTargetNode').value;
            if (nodeId) {
                this.gossip.recoverNode(nodeId);
                const delivered = await this.quorum.deliverHintedHandoffsForNode(nodeId);
                this.renderAll();
            }
        });

        // Operaciones PUT / GET
        document.getElementById('btnPut').addEventListener('click', () => this.executePut());
        document.getElementById('btnGet').addEventListener('click', () => this.executeGet());
        document.getElementById('btnInsertSample').addEventListener('click', () => this.insertSampleKeys());

        // Comparador de Árboles de Merkle
        document.getElementById('btnCompareMerkle').addEventListener('click', () => this.compareMerkleTrees());

        // Interacción con Canvas (Mouse hover sobre tokens)
        this.canvas.addEventListener('mousemove', (e) => this.handleCanvasHover(e));
    }

    addNewPhysicalNode() {
        const char = String.fromCharCode(65 + this.hashRing.nodes.size);
        const nodeId = `node-${char}`;
        const name = `Nodo ${char}`;
        const node = { id: nodeId, name };
        this.hashRing.addNode(node);
        this.db.registerNode(node);
        this.db.saveShards(this.hashRing.ring);
        this.gossip._initCluster();
        this.renderAll();
    }

    removePhysicalNode() {
        if (this.hashRing.nodes.size <= 2) {
            alert("Se requieren al menos 2 nodos para el clúster.");
            return;
        }
        const lastKey = Array.from(this.hashRing.nodes.keys()).pop();
        this.hashRing.removeNode(lastKey);
        this.renderAll();
    }

    async executePut() {
        const key = document.getElementById('inputKey').value.trim();
        const value = document.getElementById('inputValue').value.trim();
        if (!key || !value) return;

        try {
            const res = await this.quorum.put(key, value);
            this.lastSelectedKey = key;
            if (!this.activeKeys.includes(key)) this.activeKeys.push(key);

            this.showOpResult(`PUT Exitoso: Clave '${key}' replicada con éxito. ACKs: ${res.acks}/${res.requiredW}. Vector: ${JSON.stringify(res.versionVector)}`, 'success');
            this.renderAll();
        } catch (err) {
            this.showOpResult(`Error en PUT: ${err.message}`, 'error');
        }
    }

    async executeGet() {
        const key = document.getElementById('inputKey').value.trim();
        if (!key) return;

        try {
            const res = await this.quorum.get(key);
            this.lastSelectedKey = key;

            let msg = `GET Exitoso: Valor: "${res.value}" (ACKs: ${res.acks}/${res.requiredR})`;
            if (res.readRepairTriggered) {
                msg += ` ⚡ [Read Repair disparado hacia: ${res.outdatedNodes.join(', ')}]`;
            }
            if (res.isConflict) {
                msg += ` ⚠️ Conflicto detectado (Siblings: ${res.siblings.join(' | ')})`;
            }

            this.showOpResult(msg, 'success');
            this.renderAll();
        } catch (err) {
            this.showOpResult(`Error en GET: ${err.message}`, 'error');
        }
    }

    async insertSampleKeys() {
        const samples = [
            { k: 'user:101', v: 'profile_alice' },
            { k: 'user:102', v: 'profile_bob' },
            { k: 'order:5001', v: 'item_laptop' },
            { k: 'order:5002', v: 'item_keyboard' },
            { k: 'session:auth_token_99', v: 'active_session' },
            { k: 'cart:user_carol', v: 'cart_items_3' },
            { k: 'billing:inv_882', v: 'paid_true' },
            { k: 'cache:home_feed', v: 'feed_json_v1' },
            { k: 'metrics:latency', v: '18ms' },
            { k: 'feature_flags:beta', v: 'enabled' }
        ];

        for (const s of samples) {
            try {
                await this.quorum.put(s.k, s.v);
                if (!this.activeKeys.includes(s.k)) this.activeKeys.push(s.k);
            } catch (e) {
                console.error(e);
            }
        }
        this.showOpResult("10 claves de muestra distribuidas en el anillo.", 'success');
        this.renderAll();
    }

    async compareMerkleTrees() {
        const nodeAId = document.getElementById('selectMerkleNodeA').value;
        const nodeBId = document.getElementById('selectMerkleNodeB').value;

        if (!nodeAId || !nodeBId || nodeAId === nodeBId) {
            alert("Selecciona dos nodos físicos diferentes para comparar sus árboles de Merkle.");
            return;
        }

        const dataA = await this.db.getAllDataForNode(nodeAId);
        const dataB = await this.db.getAllDataForNode(nodeBId);

        const treeA = new MerkleTree(3);
        const treeB = new MerkleTree(3);

        treeA.buildTree(dataA);
        treeB.buildTree(dataB);

        const comp = MerkleTree.compareTrees(treeA, treeB);
        this.renderMerkleComparison(treeA, treeB, comp, nodeAId, nodeBId);
    }

    renderMerkleComparison(treeA, treeB, comp, idA, idB) {
        const container = document.getElementById('merkleContainer');
        container.innerHTML = '';

        const header = document.createElement('div');
        header.style.marginBottom = '0.75rem';
        header.style.fontSize = '0.78rem';

        if (comp.isIdentical) {
            header.innerHTML = `<span style="color: var(--accent-emerald);">✔ Árboles Sincronizados:</span> ${idA} y ${idB} comparten raíz Merkle <code style="color: var(--accent-cyan);">${treeA.root.hash}</code>.`;
        } else {
            header.innerHTML = `<span style="color: var(--accent-rose);">❌ Divergencia Detectada:</span> ${comp.divergentBucketsCount} cubos de hash difieren. Anti-Entropía requiere sincronizar claves específicas sin full-scan.`;
        }
        container.appendChild(header);

        // Renderizar ramas visuales
        const treeRow = document.createElement('div');
        treeRow.style.display = 'flex';
        treeRow.style.flexDirection = 'column';
        treeRow.style.gap = '6px';

        const jsonA = treeA.toJSON();
        const rowDiv = document.createElement('div');
        rowDiv.innerHTML = `<strong>Raíz ${idA}:</strong> <span class="merkle-node-chip ${comp.isIdentical ? 'leaf' : 'divergent'}">${jsonA.hash}</span> | <strong>Raíz ${idB}:</strong> <span class="merkle-node-chip ${comp.isIdentical ? 'leaf' : 'divergent'}">${treeB.root.hash}</span>`;
        treeRow.appendChild(rowDiv);

        if (!comp.isIdentical) {
            const diffList = document.createElement('ul');
            diffList.style.paddingLeft = '1.2rem';
            diffList.style.marginTop = '0.5rem';
            for (const r of comp.divergentRanges) {
                const li = document.createElement('li');
                li.innerHTML = `Rango [${r.range.start.toString(16)} - ${r.range.end.toString(16)}]: Hash A=<code>${r.hashA}</code> vs Hash B=<code>${r.hashB}</code>`;
                diffList.appendChild(li);
            }
            treeRow.appendChild(diffList);
        }

        container.appendChild(treeRow);
    }

    updateCAPBadge() {
        const model = this.quorum.getConsistencyModel();
        const capBadge = document.getElementById('capBadge');
        const capDesc = document.getElementById('capDesc');
        const headerBadge = document.getElementById('headerQuorumBadge');

        capBadge.textContent = model.statusText;
        headerBadge.textContent = `Quórum: N=${this.quorum.N}, R=${this.quorum.R}, W=${this.quorum.W}`;

        if (model.isStrictQuorum) {
            capBadge.style.background = 'hsla(155, 75%, 45%, 0.2)';
            capBadge.style.color = 'var(--accent-emerald)';
            headerBadge.className = 'badge badge-quorum';
            capDesc.innerHTML = `<strong>Garantía Fuerte:</strong> R (${this.quorum.R}) + W (${this.quorum.W}) > N (${this.quorum.N}). El conjunto de lectura siempre intersecta al menos una réplica con la última versión de escritura.`;
        } else {
            capBadge.style.background = 'hsla(38, 92%, 50%, 0.2)';
            capBadge.style.color = 'var(--accent-amber)';
            headerBadge.className = 'badge';
            headerBadge.style.color = 'var(--accent-amber)';
            headerBadge.style.borderColor = 'hsla(38, 92%, 50%, 0.4)';
            capDesc.innerHTML = `<strong>Consistencia Eventual (Baja Latencia):</strong> R + W ≤ N. Permite lecturas o escrituras ultra-rápidas pero con riesgo transitorio de stale reads (lecturas desactualizadas).`;
        }
    }

    renderAll() {
        this.updateCAPBadge();
        this.updateNodeSelects();
        this.renderCanvasRing();
        this.renderBalanceMetrics();
        this.renderNodesGrid();
    }

    updateNodeSelects() {
        const selTarget = document.getElementById('selectTargetNode');
        const selA = document.getElementById('selectMerkleNodeA');
        const selB = document.getElementById('selectMerkleNodeB');

        const prevTarget = selTarget.value;
        const prevA = selA.value;
        const prevB = selB.value;

        selTarget.innerHTML = '';
        selA.innerHTML = '';
        selB.innerHTML = '';

        for (const [id, node] of this.hashRing.nodes) {
            const opt1 = new Option(`${node.name} (${node.status})`, id);
            const opt2 = new Option(node.name, id);
            const opt3 = new Option(node.name, id);

            selTarget.add(opt1);
            selA.add(opt2);
            selB.add(opt3);
        }

        if (prevTarget) selTarget.value = prevTarget;
        if (prevA) selA.value = prevA;
        if (prevB) selB.value = prevB;
    }

    renderCanvasRing() {
        const { ctx, canvas } = this;
        const width = canvas.width;
        const height = canvas.height;
        const centerX = width / 2;
        const centerY = height / 2;
        const radius = width * 0.38;

        ctx.clearRect(0, 0, width, height);

        // 1. Dibujar Anillo Exterior Base
        ctx.beginPath();
        ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
        ctx.lineWidth = 14;
        ctx.strokeStyle = 'hsl(220, 32%, 24%)';
        ctx.stroke();

        // 2. Dibujar arcos coloreados de los vnodes
        const ranges = this.hashRing.getVnodeRanges();
        const maxVal = 0xFFFFFFFF;

        for (const r of ranges) {
            const startAngle = (r.startToken / maxVal) * Math.PI * 2 - Math.PI / 2;
            const endAngle = (r.endToken / maxVal) * Math.PI * 2 - Math.PI / 2;

            const node = this.hashRing.nodes.get(r.nodeId);
            const color = node ? node.color : 'hsl(215, 90%, 55%)';

            ctx.beginPath();
            ctx.arc(centerX, centerY, radius, startAngle, endAngle);
            ctx.lineWidth = 10;
            ctx.strokeStyle = color;
            ctx.stroke();
        }

        // 3. Dibujar Tokens de los Vnodes (Nodos Virtuales)
        for (const vn of this.hashRing.ring) {
            const angle = (vn.token / maxVal) * Math.PI * 2 - Math.PI / 2;
            const x = centerX + Math.cos(angle) * radius;
            const y = centerY + Math.sin(angle) * radius;

            const node = this.hashRing.nodes.get(vn.nodeId);
            const isDead = node?.status === 'DEAD';

            ctx.beginPath();
            ctx.arc(x, y, 7, 0, Math.PI * 2);
            ctx.fillStyle = isDead ? 'hsl(345, 80%, 58%)' : (node?.color || '#fff');
            ctx.fill();
            ctx.lineWidth = 2;
            ctx.strokeStyle = '#fff';
            ctx.stroke();
        }

        // 4. Dibujar Claves Almacenadas en el Anillo
        for (const key of this.activeKeys) {
            const hash = this.hashRing.getHash(key);
            const angle = (hash / maxVal) * Math.PI * 2 - Math.PI / 2;
            const keyRadius = radius - 30;
            const kx = centerX + Math.cos(angle) * keyRadius;
            const ky = centerY + Math.sin(angle) * keyRadius;

            // Línea conectora hacia el token coordinador
            const coord = this.hashRing.getCoordinatorNode(key);
            if (coord) {
                const targetAngle = (coord.vnode.token / maxVal) * Math.PI * 2 - Math.PI / 2;
                const tx = centerX + Math.cos(targetAngle) * radius;
                const ty = centerY + Math.sin(targetAngle) * radius;

                ctx.beginPath();
                ctx.moveTo(kx, ky);
                ctx.lineTo(tx, ty);
                ctx.setLineDash([4, 4]);
                ctx.strokeStyle = 'hsla(38, 92%, 50%, 0.6)';
                ctx.lineWidth = 1.5;
                ctx.stroke();
                ctx.setLineDash([]);
            }

            ctx.beginPath();
            ctx.arc(kx, ky, 5, 0, Math.PI * 2);
            ctx.fillStyle = key === this.lastSelectedKey ? 'hsl(38, 92%, 50%)' : 'hsl(190, 95%, 48%)';
            ctx.fill();
            ctx.lineWidth = 1.5;
            ctx.strokeStyle = '#fff';
            ctx.stroke();
        }
    }

    renderBalanceMetrics() {
        const stats = this.hashRing.getDistributionStats();
        document.getElementById('metricStdDev').textContent = `${stats.stdDev}%`;
        document.getElementById('metricScore').textContent = `${stats.balanceScore}/100`;

        const container = document.getElementById('balanceBarsContainer');
        container.innerHTML = '';

        for (const n of stats.nodes) {
            const wrapper = document.createElement('div');
            wrapper.className = 'balance-bar-wrapper';

            const header = document.createElement('div');
            header.className = 'balance-bar-header';
            header.innerHTML = `<span>${n.name} (${n.vnodesCount} vnodes)</span><span>${n.totalPercentage.toFixed(1)}%</span>`;

            const track = document.createElement('div');
            track.className = 'balance-track';

            const fill = document.createElement('div');
            fill.className = 'balance-fill';
            fill.style.width = `${Math.min(100, n.totalPercentage)}%`;
            fill.style.background = n.color;

            track.appendChild(fill);
            wrapper.appendChild(header);
            wrapper.appendChild(track);
            container.appendChild(wrapper);
        }
    }

    async renderNodesGrid() {
        const container = document.getElementById('nodesGridContainer');
        container.innerHTML = '';

        for (const [id, node] of this.hashRing.nodes) {
            const data = await this.db.getAllDataForNode(id);
            const card = document.createElement('div');
            card.className = `node-card ${node.status === 'DEAD' ? 'dead' : ''}`;

            card.innerHTML = `
                <div class="node-card-header">
                    <span style="color: ${node.color}; font-weight: 700;">${node.name}</span>
                    <span class="node-status-dot ${node.status === 'DEAD' ? 'dead' : 'alive'}"></span>
                </div>
                <div style="font-size: 0.72rem; color: var(--text-muted); font-family: var(--font-mono);">
                    IP: ${node.ip}:${node.port}
                </div>
                <div style="font-size: 0.75rem; display: flex; justify-content: space-between; margin-top: 4px;">
                    <span>Claves: <strong>${data.length}</strong></span>
                    <span>Phi: <strong>${(node.phi || 0).toFixed(1)}</strong></span>
                </div>
            `;
            container.appendChild(card);
        }
    }

    handleCanvasHover(e) {
        const rect = this.canvas.getBoundingClientRect();
        const scaleX = this.canvas.width / rect.width;
        const scaleY = this.canvas.height / rect.height;
        const x = (e.clientX - rect.left) * scaleX - this.canvas.width / 2;
        const y = (e.clientY - rect.top) * scaleY - this.canvas.height / 2;

        let angle = Math.atan2(y, x) + Math.PI / 2;
        if (angle < 0) angle += Math.PI * 2;

        const maxVal = 0xFFFFFFFF;
        const token = Math.floor((angle / (Math.PI * 2)) * maxVal);

        document.getElementById('canvasInfo').textContent = `Puntero: 0x${token.toString(16).toUpperCase().padStart(8, '0')} (Token: ${token.toLocaleString()})`;
    }

    handleQuorumEvent(event) {
        const term = document.getElementById('gossipTerminal');
        const line = document.createElement('div');
        line.className = 'terminal-line';

        const time = new Date(event.timestamp || Date.now()).toLocaleTimeString();
        let badgeClass = 'badge-PUT';

        if (event.type.includes('GET')) badgeClass = 'badge-GET';
        if (event.type.includes('REPAIR')) badgeClass = 'badge-REPAIR';
        if (event.type.includes('HINT')) badgeClass = 'badge-REPAIR';

        line.innerHTML = `
            <span class="terminal-time">[${time}]</span>
            <span class="terminal-badge ${badgeClass}">${event.type}</span>
            <span>${event.key || event.targetNodeId || ''} ${event.result ? `(${event.result.durationMs}ms)` : ''}</span>
        `;
        term.prepend(line);
    }

    renderGossipLogs(logs) {
        const term = document.getElementById('gossipTerminal');
        // Mantener terminal con actividad fluida
        if (logs.length > 0 && Math.random() < 0.2) {
            const top = logs[0];
            const line = document.createElement('div');
            line.className = 'terminal-line';
            line.innerHTML = `
                <span class="terminal-time">[${new Date(top.timestamp).toLocaleTimeString()}]</span>
                <span class="terminal-badge badge-HEARTBEAT">${top.type}</span>
                <span>${top.senderId} ➔ ${top.receiverId} (seq:${top.seq})</span>
            `;
            term.prepend(line);
        }
    }

    showOpResult(msg, type = 'success') {
        const box = document.getElementById('opResultBox');
        box.style.display = 'block';
        box.textContent = msg;
        box.style.borderColor = type === 'success' ? 'var(--accent-emerald)' : 'var(--accent-rose)';
        box.style.color = type === 'success' ? 'var(--accent-emerald)' : 'var(--accent-rose)';
    }
}

// Inicializar la SPA al cargar el DOM
window.addEventListener('DOMContentLoaded', () => {
    new DynamoSimulatorApp();
});
