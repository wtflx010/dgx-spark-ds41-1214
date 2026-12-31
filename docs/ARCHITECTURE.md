# Architecture

This document describes how **dgx-spark-ds41-1214** is put together: the components, the request path, the TP=4 ring, memory management, P/D scheduling, the long-context session store, and the operational safety nets.

Related deep dives: [ring.md](ring.md) (RDMA ring), [protocol.md](protocol.md) (frontend ↔ engine), [layout.md](layout.md) (weight file format), [engram.md](engram.md) (Engram row store), [ced.md](ced.md) (compressed-context prefill), [copy.md](copy.md) (CopySam drafts), [vision.md](vision.md) (vision pipeline), [HAIRPIN.md](HAIRPIN.md) (ConnectX-7 ASIC hairpin).

---

## 1. Components

```
                 ┌──────────────────────────────────────────────┐
 clients/agents  │ spark-tp4-front (Rust, axum/tokio)                   │
  HTTP + SSE ───▶│  • API key auth, CSRF/origin checks          │
                 │  • OpenAI / Anthropic / Responses / SGLang   │
                 │  • tokenizer (--encoding 1214), StreamParser │
                 │  • prefix-tree session planner, session table│
                 │  • /health, /metrics                         │
                 └───────────────┬──────────────────────────────┘
                                 │ UNIX socket: engine.sock (binary protocol)
                 ┌───────────────▼──────────────────────────────┐
                 │ spark-tp4-rank rank 0 (CUDA 13.5, C++20)        │
                 │  • serve loop, scheduler, P/D policy         │
                 │  • LiveKv, session store, NVMe spill         │
                 │  • ring collectives, weights, kernels        │
                 └───────┬───────────────┬───────────────┬──────┘
                         │ 200G ring     │               │
                 ┌───────▼──────┐ ┌──────▼───────┐ ┌─────▼────────┐
                 │ rank 1       │ │ rank 2       │ │ rank 3       │
                 └──────────────┘ └──────────────┘ └──────────────┘
```

- **`spark-tp4-rank`** (`engine/`): CUDA 13.5 / C++20 TP=4 inference engine. Rank 0 owns the serve loop and protocol; ranks 1–3 run the same binary as workers. Each rank holds 1/4 of the model's weights and KV cache.
- **`spark-tp4-front`** (`frontend/`): Rust HTTP/SSE server. It terminates client connections, authenticates requests, tokenizes/detokenizes, translates between wire protocols and the engine's binary protocol over `engine.sock`, and keeps the conversation/session table.
- **`service.sh`** (`engine/server/service.sh`): supervisor on rank 0. It takes the ring lock, starts ranks 1–3 over SSH, runs `spark-tp4-rank` and `spark-tp4-front`, and restarts failures with bounded backoff.
- **Optional sidecars**: ConnectX-7 hairpin daemon (`cx7_tx_tag`), vision encoder (`tools/vision/vision_encoder.py`, `127.0.0.1:18950`).

---

## 2. Request path

1. A client sends `POST /v1/chat/completions`, `/v1/messages`, `/v1/responses`, or `/v1/completions` to `spark-tp4-front`.
2. `spark-tp4-front` authenticates the API key, validates origin/CSRF on state-changing routes, and tokenizes the prompt. With `--encoding 1214`, template-emitted special markers get their own token spans while literal markers in user text stay plain text.
3. The prefix planner matches the prompt against live sessions and cached prefixes. Reused KV is skipped; only the new suffix is sent to the engine.
4. Over `engine.sock`, rank 0 submits a session request (`Submit`) carrying the token ids, slot/session id, sampling parameters, and reuse length.
5. Rank 0 schedules the work: prefill chunks (possibly interleaved with decode of other sessions under the P/D policy) and speculative decode steps. Each step runs the model layers across all four ranks with ring collectives.
6. The engine streams token events (`Token`) back to `spark-tp4-front`, which encodes them into the client's SSE format (including `thinking`, `tool_use`, usage, and finish reasons). On completion the engine reports `Done` with token counts, cached-token count, and prefill time.
7. `spark-tp4-front` updates its session table and Prometheus counters.

The binary protocol is specified in [protocol.md](protocol.md).

---

## 3. Model execution and precision

- **Model**: DeepSeek-V4.1-Flash-1214, TP=4. Weights are converted per rank into `.dsw` files (see [layout.md](layout.md)); each rank loads its own partition, its Engram shards, and the shared Engram hash map.
- **Strict zero-loss defaults**: `ENABLE_OEA=0`, `CED_MIN_SKIP=0`, `RELAX=0`. Native `MXFP4` routed experts, `MXFP8` dense weights/activations, `BF16/FP32` core layers, and native `FP8/FP4` KV cache are used without extra quantization or expert pruning.
- **Kernels** (`engine/kernels/`): hand-written `sm_121a` PTX/CUDA under CUDA 13.5 FULL-LTO:
  - W73 in-place `16U4_ALIGN16B` MoE packing (no extra VRAM) and pipelined W73 decode kernels.
  - Branchless `FP8H-P2144` split-plane lossless entropy codec (0 bit errors) and lossless `BF16X` router gate.
  - `WS128` TMA prefill, `short_router 16×16`, `pre2` dual-weight register preload, `1214` confidence MLP.
- **Speculative decode**: DSpark MTP drafts + confidence MLP, wide certified steps, and CopySam drafts. See [copy.md](copy.md) and `engine/dspark/`.
- **Engram**: a large token-conditional row store backed by NVMe, sharded across ranks, with S3-FIFO prefetch and a hot cache. See [engram.md](engram.md).
- **CED**: compressed-context prefill/decode that skips low-value prefix computation while staying exact at checkpoints. See [ced.md](ced.md).

---

## 4. The 200G switchless ring

Four nodes are cabled in a ring with two 200G ConnectX-7 RoCE ports per node (one toward `rank+1`, one toward `rank-1`). The engine implements its own all-reduce, all-gather, and reduce-scatter collectives on top of verbs.

- **Routing**: `SPARK_TP4_RING_DIRECT` selects per-op direct vs. relay forwarding. With hardware ASIC hairpin (`SPARK_TP4_RING_DIRECT=3`, `SPARK_TP4_RING_RSBAL=1`), two-hop traffic is forwarded by the ConnectX-7 ASIC at 2.30 µs, reaching ~196 Gb/s (98% line rate) without a switch.
- **Fleet config**: `fleet/homelab.conf` is read by both the engine (`engine/comm/fleet.cpp`) and scripts (`engine/server/fleet.sh`): device names, GID index, per-link addresses, SSH targets, file paths.
- **Reliability**: bounded relay buffers, CQE completion bitmask, watermark gating, bootstrap parity checks, an optional `SCHED_FIFO` proxy, and a regression test (`ring_test race`) for the pipelined reduce-scatter send-buffer hazard.
- **Ring lock**: only one ring job runs at a time. `service.sh` holds `RING_LOCK` while serving; development jobs borrow the ring through `run4.sh`/`ring.sh` after an idle period and are preempted when a request arrives.

Details and measurements: [ring.md](ring.md).

---

## 5. Memory management on a 128 GiB GB10

Each DGX Spark has 128 GiB of unified CPU+GPU memory shared by weights, KV cache, workspace, and the OS. Fitting 1/4 of the model plus 16 long-context slots requires active management:

| Mechanism | What it does |
|---|---|
| Lazy LiveKv allocation | KV slot pages are mapped on demand rather than pre-allocated for all 16 × 1M slots. |
| Weight group release | Grouped weight arenas (`ffn.gate`, attention slices, head) are freed after bind/gather. |
| Raw expert scale release | Raw FP32/FP8 expert scale tables are replaced by coded scales and freed (~4 GiB/rank). |
| `kv_trim` | Frees idle LiveKv pages when a slot becomes empty. |
| Engram grow/trim | Engram buffers grow on demand; hot-cache pages are returned with `madvise(MADV_DONTNEED)`. |
| Headroom guard | Before a spill or allocation would push the node into OOM, trims page cache and spill budget. |
| `memwatch` | Watches `MemAvailable`; logs warnings and can exit the engine as a last resort to keep the node alive. |
| Page-cache drop | `service.sh` runs `drop_caches`, swap clear, and fstrim before start when passwordless `sudo` is available. |
| GPU clock / IRQ tuning | Locks SM clocks (3003 MHz default) and pins mlx5/nvme/NIC IRQs to Cortex-A725 cores. |

On the reference cluster this raised head-node `MemAvailable` from ~1.9 GiB to ~23 GiB (workers ~26 GiB).

---

## 6. P/D coexistence scheduling

Long prefills would otherwise stall active decode streams. The engine keeps both moving with bounded, exact mechanisms:

- **Bounded speculative yield bursts**: while a long prefill runs, decode streams get bounded bursts of steps (`SPARK_TP4_PF_YIELD_CHUNK`, `SPARK_TP4_PF_YIELD_STEPS`) with speculative drafts kept alive across the pause.
- **Mid-prefill short admission**: short requests can be admitted between prefill chunks (`SPARK_TP4_PF_YIELD_ADMIT_MAX_TOK=4096`).
- **Cancelled-prefill prefix preservation**: cancelling a large prefill keeps the already-computed prefix (`SPARK_TP4_CANCEL_KEEP_MIN_TOK=16384`) so a retry resumes warm.
- **Live policy**: `SPARK_TP4_PD_POLICY_FILE` (`mode=auto|decode|prefill|custom`) can be switched without restarting the engine.

---

## 7. Session store and long-context KV

- **Slots**: 16 slots × 1,048,576 tokens (`--max-ctx 1048576 --slots 16 --big-slots 16`).
- **Session state**: compressed KV pages plus ring/window snapshots per session, enabling exact prefix reuse across turns and across sessions.
- **Spill tier**: sessions spill to local NVMe (`--disk-gib 128`, `--keep-gib 12`) via `io_uring` zero-copy `READ_FIXED`/`WRITE_FIXED` on PCIe 5.0 ×4 drives (14.84 GB/s read, 13.08 GB/s write per drive).
- **Kept sessions**: on a planned stop/restart/lend, the most recently used sessions (up to `SPARK_TP4_KEEP_GIB`, default 4 GiB) are written to disk and restored on the next start. A new engine binary does not reuse another binary's kept sessions (run ids hash the binary); they come back cold once.
- **Store guard**: `--store-min-avail-gib` prevents spurious headroom-guard spills under normal pressure.

---

## 8. Operations and safety nets

- **Supervision**: `service.sh start|stop|restart|status|forget`. It writes state to `run/state`, logs to `logs/`, rotates logs, and restarts failed ranks or `spark-tp4-front` with backoff (`ENGINE_DELAYS`, `FRONT_DELAYS`), giving up after too many failures in a window.
- **Watchdog**: `--step-timeout` (default 45 s) with `hang_diag` records the current stage, arguments, CUDA query state, and prefill hang tags so a hung step produces a diagnosis instead of a silent stall.
- **Health and metrics**: `spark-tp4-front` exposes `GET /health` and `GET /metrics` (Prometheus text format, `spark_tp4:` prefix). See [operations.md](operations.md) for series semantics and restart behavior.
- **Ring borrowing**: development jobs can borrow the ring from an idle service; requests arriving during a borrow are held up to `SPARK_TP4_HOLD_S`, then answered `503` with `Retry-After`.

---

## 9. Security model

- **API key**: read from `--api-key-file` (mode 0600, never on a command line), compared in constant time, hot-reloaded on change.
- **CSRF / Origin**: state-changing requests must be `application/json`; `Origin` and `Sec-Fetch-Site` are checked against `Host`.
- **Control-token isolation**: `--encoding 1214` prevents user text from injecting template special tokens.
- **Bounds**: request bodies capped (64 MiB for chunked/length-less bodies), bounded queues, bounded monitor/log payloads.
- **Vision fetcher**: pins DNS resolutions, blocks private/link-local/loopback ranges, enforces wall-clock deadlines and header validation.
