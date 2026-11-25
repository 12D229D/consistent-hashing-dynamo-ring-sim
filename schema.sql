-- =======================================================================
-- schema.sql: Esquema SQLite para simulador Dynamo Ring & Consistent Hashing
-- =======================================================================

-- 1. Nodos físicos y metadatos del cluster
CREATE TABLE IF NOT EXISTS physical_nodes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    ip_address TEXT NOT NULL,
    port INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'ALIVE', -- ALIVE, DEAD, SUSPECT
    phi_accrual REAL DEFAULT 0.0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 2. Shards y asignación de tokens/vnodes
CREATE TABLE IF NOT EXISTS node_shards (
    vnode_id TEXT PRIMARY KEY,
    node_id TEXT NOT NULL,
    token_value UNSIGNED BIG INT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (node_id) REFERENCES physical_nodes(id) ON DELETE CASCADE
);

-- 3. Almacenamiento Clave-Valor con Version Vectors
CREATE TABLE IF NOT EXISTS kv_data (
    node_id TEXT NOT NULL,
    key_name TEXT NOT NULL,
    value TEXT NOT NULL,
    version_vector TEXT NOT NULL, -- JSON con el vector clock {nodeId: counter}
    timestamp_ms INTEGER NOT NULL,
    hash_value UNSIGNED BIG INT NOT NULL,
    is_deleted INTEGER DEFAULT 0,
    PRIMARY KEY (node_id, key_name),
    FOREIGN KEY (node_id) REFERENCES physical_nodes(id) ON DELETE CASCADE
);

-- 4. Cola de Hinted Handoffs para tolerancia a particiones de red
CREATE TABLE IF NOT EXISTS hinted_handoffs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    target_node_id TEXT NOT NULL,
    held_by_node_id TEXT NOT NULL,
    key_name TEXT NOT NULL,
    value TEXT NOT NULL,
    version_vector TEXT NOT NULL,
    timestamp_ms INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING', -- PENDING, DELIVERED, EXPIRED
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (target_node_id) REFERENCES physical_nodes(id),
    FOREIGN KEY (held_by_node_id) REFERENCES physical_nodes(id)
);

-- 5. Árboles de Merkle y hashes por rango de tokens (Anti-Entropía)
CREATE TABLE IF NOT EXISTS merkle_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id TEXT NOT NULL,
    range_start UNSIGNED BIG INT NOT NULL,
    range_end UNSIGNED BIG INT NOT NULL,
    tree_depth INTEGER NOT NULL,
    root_hash TEXT NOT NULL,
    tree_json TEXT NOT NULL,
    computed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (node_id) REFERENCES physical_nodes(id) ON DELETE CASCADE
);

-- 6. Bitácora de eventos del protocolo Gossip
CREATE TABLE IF NOT EXISTS gossip_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_node_id TEXT NOT NULL,
    receiver_node_id TEXT NOT NULL,
    heartbeat_seq INTEGER NOT NULL,
    event_type TEXT NOT NULL, -- HEARTBEAT, STATUS_CHANGE, SYNC
    details TEXT,
    logged_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Índices para búsqueda de alta eficiencia
CREATE INDEX IF NOT EXISTS idx_shards_token ON node_shards(token_value);
CREATE INDEX IF NOT EXISTS idx_kv_key ON kv_data(key_name);
CREATE INDEX IF NOT EXISTS idx_hints_target ON hinted_handoffs(target_node_id, status);
