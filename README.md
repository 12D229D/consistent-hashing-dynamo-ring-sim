# Consistent Hashing & Dynamo Quorum Ring Simulator

> **Subproyecto:** `consistent-hashing-dynamo-ring-sim`  
> **Categoría:** 🪐 Cómputo Distribuido / Almacenamiento & Consistencia Eventual  
> **Versión:** `v1.0.0` (Completado Local)  
> **Stack:** HTML5 Semántico + CSS3 HSL + ES2024 Modules + Canvas 2D + SQLite Sharded Schema  

---

## 📖 Descripción General

`consistent-hashing-dynamo-ring-sim` es un laboratorio interactivo y simulador de arquitectura distribuida **Leaderless (Masterless)** basado en el paper fundacional de **Amazon Dynamo (2007)** y los algoritmos modernos de **Consistent Hashing** utilizados en bases de datos NoSQL como Apache Cassandra, Riak y DynamoDB.

El simulador permite experimentar en tiempo real con:
1. **Espacio de Identificadores Circular:** Mapeo de tokens en el rango $[0, 2^{32} - 1]$ usando **MurmurHash3** (32-bit) y **SHA-256**.
2. **Nodos Virtuales (*vnodes*):** Balanceo de carga y mitigación de puntos calientes (*hotspots*) asignando múltiples tokens a cada servidor físico.
3. **Quórums Tunables ($N, R, W$):** Conmutación interactiva entre **Consistencia Fuerte** ($R + W > N$) y **Consistencia Eventual** ($R + W \le N$), visualizando el Teorema **CAP** y **PACELC**.
4. **Vectores de Versión (*Version Vectors / Vector Clocks*):** Detección de causalidad, concurrencia y generación de bifurcaciones (*siblings*).
5. **Tolerancia a Particiones de Red:** *Sloppy Quorum* y almacenamiento transitorio en nodos suplentes mediante *Hinted Handoff*.
6. **Reparación Activa Anti-Entropía:** Detección de divergencias en tiempo $O(\log N)$ entre réplicas desactualizadas utilizando **Árboles de Merkle (*Merkle Trees*)**.
7. **Detección de Caídas y Membresía Descentralizada:** Protocolo epidémico **Gossip** asistido por el detector de fallas **Phi Accrual ($\Phi$)**.

---

## 🏛️ Arquitectura del Sistema

```text
consistent-hashing-dynamo-ring-sim/
├── index.html                  # Interfaz principal con 1 único <h1>, sliders N/R/W y Canvas
├── css/
│   └── style.css               # Diseño visual con tokens HSL oscuros, glassmorphism y terminal
├── js/
│   ├── hash-ring.js            # Algoritmo de Consistent Hashing determinista, vnodes y Preference List
│   ├── quorum-coordinator.js   # Orquestador distribuido de lecturas/escrituras (N, R, W) y Read Repair
│   ├── merkle-anti-entropy.js  # Construcción jerárquica y comparación de Árboles de Merkle
│   ├── gossip-membership.js    # Protocolo Gossip epidémico y detector de fallas Phi Accrual
│   ├── db.js                   # Base de datos particionada (Sharded) con soporte de schema.sql
│   └── app.js                  # Controlador central de UI, Canvas 2D interactivo y eventos
├── schema.sql                  # Contrato DDL relacional SQLite para nodos, shards y hinted handoffs
├── README.md                   # Documentación teórica y guía técnica
└── plan.md                     # Bitácora de ingeniería y estado v1.0.0
```

---

## 🚀 Guía de Uso

1. Abre `index.html` en cualquier navegador web moderno (Chrome, Edge, Firefox, Safari) o sírvelo localmente mediante cualquier servidor estático:
   ```bash
   # Ejemplo usando python
   python -m http.server 8080
   # O usando npx serve
   npx serve .
   ```
2. **Experimentación con Vnodes:** Desplaza el slider de *Nodos Virtuales (vnodes / nodo)* entre 1 y 16 para observar cómo la desviación estándar de la carga se reduce a valores inferiores al 3%.
3. **Escritura y Lectura Quórum:**
   - Escribe una clave `user:101` y valor `{'tier': 'gold'}` con el botón **Escribir (PUT)**.
   - Observa cómo se identifica la **Preference List** de $N$ nodos y se reciben las confirmaciones $W$.
4. **Inyección de Fallos y Sloppy Quorum:**
   - Selecciona un nodo (ej. `node-B`) y haz clic en **Desconectar (Crash)**.
   - Envía una nueva escritura: el sistema utilizará *Sloppy Quorum*, guardando un *Hinted Handoff* en un nodo alternativo sano.
   - Haz clic en **Recuperar (Recover)**: el nodo se reintegrará y las pistas pendientes serán entregadas de inmediato.
5. **Anti-Entropía con Árboles de Merkle:**
   - Selecciona dos nodos en el comparador de Merkle y haz clic en **Comparar**.
   - Si un nodo estuvo desconectado, el árbol señalará en color rojo los cubos divergentes sin requerir un escaneo exhaustivo de todas las filas.

---

## 📚 Fundamentos Teóricos

### 1. Ecuación de Quórum
$$\text{Si } R + W > N \implies \text{Consistencia Fuerte (Strong Consistency)}$$
$$\text{Si } R + W \le N \implies \text{Consistencia Eventual (High Availability / Low Latency)}$$

### 2. Desviación Estándar de Carga
$$\sigma = \sqrt{\frac{1}{M}\sum_{i=1}^{M} (p_i - p_{\text{ideal}})^2}$$
A mayor cantidad de nodos virtuales (*vnodes*), menor es el desbalance $\sigma$, permitiendo particiones perfectamente homogéneas sin reconfigurar hardware físico.

---

## 📜 Licencia
Proyecto desarrollado bajo los lineamientos de arquitectura y diseño estipulados en `Codex/AGENTS.md` y `Codex/DESIGN.md`.
