**English** · [简体中文](README.zh-CN.md)

# dgx-spark-ds41-1214

[![License: MIT](https://img.shields.io/badge/license-MIT-22c55e.svg)](LICENSE)
[![CUDA 13.5 · sm_121a](https://img.shields.io/badge/CUDA-13.5%20%C2%B7%20sm__121a-76B900.svg)](#2-hardware--topology)
[![4× DGX Spark · GB10](https://img.shields.io/badge/4%C3%97%20DGX%20Spark-GB10-76B900.svg)](#2-hardware--topology)
[![GitHub stars](https://img.shields.io/github/stars/wtflx010/dgx-spark-ds41-1214?style=flat&label=stars&color=f59e0b)](https://github.com/wtflx010/dgx-spark-ds41-1214/stargazers)

**Zero-loss, switchless 4× NVIDIA DGX Spark (`GB10`, `sm_121a`) inference engine and deployment stack for DeepSeek-V4.1-Flash-1214.**

> ⭐ **If this project saves you time, please [star the repo](https://github.com/wtflx010/dgx-spark-ds41-1214/stargazers) — stars help more DGX Spark users find it.**

A complete, production-oriented solution: a CUDA 13.5 C++20 TP=4 engine (`spark-tp4-rank`), a Rust HTTP/SSE frontend and session router (`spark-tp4-front`), a switchless 200G ConnectX-7 RDMA ring with optional hardware ASIC hairpin, an SSD-backed KV/session store, multimodal (image/video) support, live P/D scheduling, and operational scripts for supervised start/stop/restart, health checks and watchdog recovery.

![spark-tp4 demo — 4× DGX Spark decode scaling, cold prefill and reference numbers](assets/demo.gif)

![decode throughput](assets/chart-decode-scaling.png)

---

## 1. What this project is

This repository packages everything needed to run **DeepSeek-V4.1-Flash-1214** on four DGX Spark boxes connected by a direct 200G ConnectX-7 ring (no switch):

- **Strict zero-loss target precision**: native `MXFP4` routed experts, `MXFP8` dense weights/activations, `BF16/FP32` core layers, native `FP8/FP4` KV cache — no extra quantization, no expert pruning, no lossy skipping (`ENABLE_OEA=0`, `CED_MIN_SKIP=0`, T=0 bit-exact).
- **Native `sm_121a` PTX kernels** (CUDA 13.5, FULL-LTO): in-place W73 MoE packing, branchless `FP8H-P2144` lossless split-plane codec, lossless `BF16X` router gate, `WS128` TMA prefill, speculative MTP + confidence MLP, `CopySam` draft continuation.
- **P/D coexistence scheduling**: bounded speculative yield bursts during long prefill, mid-prefill admission for short requests, and cancelled-prefill prefix preservation.
- **Memory-first design**: lazy LiveKv allocation, weight-group release, raw expert-scale release, KV trim, Engram hot-cache trimming — raising head-node free memory from ~1.9 GiB to ~23 GiB on a 128 GiB GB10 box.
- **Long-context session store**: 16 × 1M slots, compressed KV pages, ring/window snapshots, `io_uring` zero-copy NVMe spill (128 GiB per node, 512 GiB cluster).
- **Operations**: `service.sh` supervisor with automatic restart, watchdog + `hang_diag` stage tags, memory watchdog, hardware/IRQ/clock tuning scripts.
- **Security**: constant-time API key auth, CSRF/origin checks, control-token isolation, bounded request bodies, SSRF-hardened vision fetcher.

---

## 2. Hardware & topology

| Item | Value |
|---|---|
| Nodes | 4 × NVIDIA DGX Spark (`GB10`, 128 GiB unified memory per node) |
| GPU arch | `sm_121a` (CUDA 13.5, FULL-LTO) |
| Parallelism | TP=4 |
| Interconnect | Switchless 200G ConnectX-7 ring (2 RoCE ports per node, `SPARK_TP4_RING_DIRECT` hybrid direct/relay) |
| Optional | ConnectX-7 hardware ASIC hairpin forwarding (`cx7-hairpin`) |
| Local storage | NVMe PCIe 5.0 ×4, 128 GiB KV spill pool per node |
| Slots | 16 × 1M context (16.78M aggregate slot capacity) |

```
clients / agents
      │  HTTP + SSE
      ▼
 spark-tp4-front (Rust, axum/tokio)        ── API key, session table, prefix planner,
      │  UNIX socket engine.sock        OpenAI / Anthropic / Responses / SGLang routes
      ▼
 spark-tp4-rank rank 0..3 (CUDA 13.5) ── 200G switchless RDMA ring, TP=4,
                                        W73/WS128/FP8H/BF16X kernels,
                                        LiveKv + session store + NVMe spill
```

---

## 3. Key capabilities

### 3.1 Zero-loss kernels
- In-place W73 `16U4_ALIGN16B` MoE packing (no extra VRAM), pipelined W73 decode.
- Branchless PTX `FP8H-P2144` split-plane entropy codec (0 bit errors) and lossless `BF16X` router gate.
- `WS128` TMA prefill, `short_router 16×16`, `pre2` dual-weight register preload, `1214` confidence MLP.
- `ENABLE_OEA=0`, `CED_MIN_SKIP=0`, `RELAX=0` by default.

### 3.2 Switchless 200G ring
- Dual-domain RoCE v2 ring with per-op hybrid direct/relay routing.
- Hardware ASIC hairpin mode (`cx7-hairpin.service`, 2.30 µs two-hop, ~196 Gb/s).
- Bounded relay buffers, CQE completion bitmask, watermark gating, bootstrap parity checks, optional `SCHED_FIFO` guard.

### 3.3 P/D coexistence (prefill + decode together)
- **Bounded speculative yield bursts**: while a long prefill is running, decode streams continue in bounded bursts (`SPARK_TP4_PF_YIELD_CHUNK`, `SPARK_TP4_PF_YIELD_STEPS`) with speculation kept alive.
- **Mid-prefill short admission**: short requests can be admitted between prefill chunks (`SPARK_TP4_PF_YIELD_ADMIT_MAX_TOK=4096`) instead of waiting for the whole prefill.
- **Cancelled-prefill prefix preservation**: when a large prefill is cancelled, the already-prefilled prefix is kept (`SPARK_TP4_CANCEL_KEEP_MIN_TOK=16384`) so a retry resumes warm.
- Live P/D policy switching (`mode=auto|decode|prefill|custom`).

### 3.4 Memory optimizations (why a 128 GiB box runs 4×1M-context weights + 16 slots)

| Optimization | What it does | Effect |
|---|---|---|
| Lazy LiveKv allocation | KV slots are mapped on demand instead of pre-allocating all 16 × 1M | saves ~10 GiB on head |
| Weight group release | grouped weight arena dropped after bind/gather (`ffn.gate`, attention slices, head) | saves ~1.4 GiB |
| Raw expert scale release | raw FP32/FP8 expert scales replaced by coded scales, raw tables freed | saves ~4 GiB/rank |
| `kv_trim` | frees idle LiveKv pages when a slot becomes empty | returns long-context KV pages to the allocator |
| Engram growing / trimming | Engram buffers grow on demand; hot-cache pages returned via `madvise(MADV_DONTNEED)` | avoids eager faulting |
| Headroom guard + memwatch | trims page cache / spill budget before OOM; last-resort exit | protects the node |

Measured on the reference 4-node cluster: head `MemAvailable` went from **~1.9 GiB** (baseline) to **~23 GiB**; workers to **~26 GiB**.

### 3.5 Long-context sessions
- 16 slots × 1,048,576 tokens.
- Compressed KV pages + ring/window snapshots per session; exact prefix reuse across turns.
- Session store spills to local NVMe (`--disk-gib 128`, `--keep-gib 12`) with `io_uring` zero-copy reads/writes.
- Kept sessions survive a planned stop/restart.

### 3.6 Multimodal & vision
- Image/video input through an optional vision encoder sidecar (`tools/vision/vision_encoder.py`).
- Sparse image prefix reuse: identical image spans reuse encoder output and engine rows.
- Bounded rows/frames and SSRF-hardened URL fetching.

### 3.7 Operations & observability
- `engine/server/service.sh start|stop|restart|status|forget` supervisor on rank 0, restarts failed ranks/front-end with bounded backoff.
- `--step-timeout` watchdog with `hang_diag` (stage, args, CUDA query state, prefill hang tags).
- `memwatch` low-memory warnings/exit; Prometheus `/metrics`; `/health`.
- GB10 tuning helpers: GPU clock lock (default 3003 MHz), IRQ affinity (`0-4,10-14`), page-cache drop before start.

### 3.8 Security
- Constant-time API key auth (`--api-key-file`, mode 0600, hot reload).
- CSRF / Origin / `Sec-Fetch-Site` checks on state-changing endpoints.
- Prompt control-token isolation (`--encoding 1214`): literal markers in user input are inert text.
- Bounded bodies (64 MiB for chunked/length-less bodies), bounded thread-pool queues.
- Vision fetcher DNS pinning and private-range blocking.

### 3.9 YYDATA dashboard (recommended)

**YYDATA** is the dashboard we actually use for daily monitoring. Its static frontend is bundled (sanitized) under [`integrations/yydata/static/`](integrations/yydata/static/) together with a small Python adapter (`integrations/yydata/adapter.py`) that feeds the live dashboard from spark-tp4 `/health`, `/metrics` and `/v1/models`. It shows the running model, live prefill/decode throughput, concurrency, token totals, TTFT, prefix-cache hit rate, KV usage and rate history, in Chinese and English.

![YYDATA dashboard](assets/yydata/overview-en.png)

```bash
python3 integrations/yydata/adapter.py --upstream http://127.0.0.1:8002 --port 8894
# open http://127.0.0.1:8894/
```

See [`integrations/yydata/README.md`](integrations/yydata/README.md) for options and sanitization notes.

### 3.10 Built-in Web UI (testing / debugging only)

A pure C++20 real-time dashboard (`spark-tp4-webui`) is built from `engine/webui/` with all browser assets embedded into the binary — no Node.js, no external web server. It is intended for local testing and debugging, not as the production dashboard. It reads live data from the engine (`/health`, `/v1/chat/completions`, `/metrics`) and ships with:

- **Overview**: total tokens, prefix-cache hit rate, generation / prefill throughput, running and queued requests, per-slot state.
- **Hardware**: GPU unified-memory usage, load and temperature history, slot / precision / ring / CUDA information.
- **Logs & request capture**: live engine/front log tail and request tracing for debugging.
- **Bench**: built-in decode / prefill benchmark runner with concurrency and prompt-type selection.
- **API & keys**: API key display/rotation, admin controls, P/D scheduling mode.

![spark-tp4 webui overview](assets/webui/dashboard.png)

| Hardware tab | Request capture tab |
|---|---|
| ![hardware](assets/webui/hardware.png) | ![capture](assets/webui/capture.png) |

```bash
# standalone preview against a running engine (default port 8000)
spark-tp4-webui --port 8000 --upstream http://127.0.0.1:8888 --scrape-metrics
```

---

## 4. Benchmarks (reference cluster)

### 4.1 Decode throughput (`16×1M`, 256 tok, T=0)

| Workload | 1× | 2× | 4× | 8× | 16× |
|---|---:|---:|---:|---:|---:|
| Python functions | 184.4 | 216.8 | 227.0 | 382.5 | 527.6 |
| JSON | 174.2 | 210.4 | 275.1 | 578.3 | 922.1 |
| Count 1–200 | 199.4 | 317.4 | 340.3 | 897.6 | 1,441.7 |
| Prose | 99.0 | 142.5 | 184.4 | 271.6 | 384.1 |

### 4.2 Cold prefill (`cached=0`, `CED_MIN_SKIP=0`)

| Tokens | TTFT | Throughput |
|---:|---:|---:|
| 4,108 | 0.320 s | 12,846.7 tok/s |
| 32,780 | 1.721 s | 19,043.6 tok/s |
| 131,083 | 6.706 s | 19,546.0 tok/s |
| 524,299 | 28.00 s | 18,724.9 tok/s |
| 983,051 | 55.10 s | 17,842.3 tok/s |

### 4.3 Hardware efficiency

| Metric | Result |
|---|---|
| Effective DRAM bandwidth (`FP8H-P2144` / `BF16X`) | up to 314 GB/s, 0 bit errors |
| 200G switchless ring | 196.0 Gb/s (98% line rate), 2.30 µs ASIC hairpin |
| Local NVMe (`io_uring`) | 14.84 GB/s read, 13.08 GB/s write per drive |
| Accuracy (T=0) | 8/8 T=0 bit-exact; HumanEval 157/164; MATH-500 476/500 |

Per-run data is in [assets/benchmarks.json](assets/benchmarks.json) and [assets/numbers.json](assets/numbers.json). How to reproduce is in [docs/GUIDE.md](docs/GUIDE.md#benchmark-records).

---

## 5. Quick start

### 5.1 Build from source (rank 0)

Prerequisites (aarch64, DGX OS / Ubuntu 24.04):
- CUDA Toolkit 13.5 (`nvcc` targeting `sm_121a`)
- CMake ≥ 3.28, GCC/G++ 13+, `libibverbs-dev`, `liburing-dev`
- Rust stable (`cargo` 1.82+)

```bash
# 1. Engine (FULL-LTO, TP=4)
cmake -S engine -B engine/build -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_CUDA_COMPILER="$HOME/cuda135/bin/nvcc" -DSPARK_TP4_LTO=FULL
cmake --build engine/build -j20

# 2. Frontend (spark-tp4-front)
(cd frontend && cargo build --release)

# 3. Web UI / API gateway (spark-tp4-webui) — also built as part of step 1
cmake -S engine/webui -B engine/webui/build -DCMAKE_BUILD_TYPE=Release
cmake --build engine/webui/build -j8
engine/webui/build/spark_tp4_webui_test
```

The browser assets in `web/` are embedded into the binary by `python3 tools/embed_web_assets.py`; `shared/ui_contract.json` is the single source for the C++/JS contract (`python3 tools/sync_ui_contract.py`). Re-run both after editing `web/` or `shared/ui_contract.json`.

### 5.2 Prepare the cluster

```bash
# 1. Copy fleet template and edit addresses/devices/paths
cp fleet/homelab.conf ~/spark_tp4/fleet.conf
$EDITOR ~/spark_tp4/fleet.conf

# 2. Passwordless SSH from rank 0 to ranks 1..3, then verify RDMA links
bash engine/server/ring.sh verify

# 3. Convert weights + Engram shards (see docs/layout.md and docs/engram.md)
#    dsw_convert / engram_pack / dsw_verify
```

### 5.3 Start and check

```bash
export SPARK_TP4_KEY_FILE="$HOME/spark_tp4/api-key"
[ -f "$SPARK_TP4_KEY_FILE" ] || { openssl rand -hex 24 > "$SPARK_TP4_KEY_FILE"; chmod 600 "$SPARK_TP4_KEY_FILE"; }

# Start the supervised service (rank 0 starts ranks 1-3)
engine/server/service.sh start
engine/server/service.sh status

# Smoke test
curl -s http://127.0.0.1:8888/health
curl -s http://127.0.0.1:8888/v1/models -H "Authorization: Bearer $(cat "$SPARK_TP4_KEY_FILE")"
```

Full deployment walkthrough: **[DEPLOY_AGENT.md](DEPLOY_AGENT.md)** · 中文部署指南: **[docs/DEPLOY.zh-CN.md](docs/DEPLOY.zh-CN.md)**.

---

## 6. Repository layout

```
engine/            CUDA/C++20 TP=4 engine
  kernels/         sm_121a PTX kernels (W73, WS128, FP8H, BF16X, attention, MoE)
  model/           model, prefill, state, LiveKv, spill
  server/          spark-tp4-rank serve loop, cmd protocol, service.sh, launchers
  comm/            200G RDMA ring + fleet config
  engram/          Engram hash map and row store
  weights/         weight loader, conversion tools
  webui/           C++20 Web UI, API gateway & telemetry server (spark-tp4-webui)
web/               browser assets embedded into spark-tp4-webui
shared/            UI contract shared by C++ webui and web/ (ui_contract.json)
frontend/          Rust HTTP/SSE frontend and session router (spark-tp4-front)
ref/               reference model/tokenizer code
assets/            benchmark charts and data
bench/             benchmark helpers
micro/             RDMA / kernel microbenchmarks
networking/        ConnectX-7 hairpin config and setup
tools/             benchmark, vision encoder, weight utilities
integrations/      optional integrations (yydata/: sanitized YYDATA static frontend + spark-tp4 adapter)
fleet/             fleet.conf template
docs/              architecture, deployment, protocol, ring, vision, engram, ...
scripts/           test runner and launcher shim
```

---

## 7. Documentation

| Document | Contents |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System architecture, memory management, P/D scheduling, session store, watchdog |
| [DEPLOY_AGENT.md](DEPLOY_AGENT.md) | Step-by-step 4-node deployment playbook |
| [docs/DEPLOY.zh-CN.md](docs/DEPLOY.zh-CN.md) | 中文部署手册 |
| [docs/GUIDE.md](docs/GUIDE.md) | Client/agent integration, APIs, benchmarking, security, tests |
| [docs/operations.md](docs/operations.md) | Day-2 operations: service lifecycle, logs, memory, recovery |
| [docs/protocol.md](docs/protocol.md) | Frontend ↔ engine protocol |
| [docs/ring.md](docs/ring.md) | RDMA ring design and measurements |
| [docs/engram.md](docs/engram.md) | Engram row store |
| [docs/layout.md](docs/layout.md) | Per-rank weight file format |
| [docs/ced.md](docs/ced.md) | Compressed-context decode/prefill |
| [docs/copy.md](docs/copy.md) | CopySam speculative drafts |
| [docs/vision.md](docs/vision.md) | Vision pipeline |
| [docs/HAIRPIN.md](docs/HAIRPIN.md) | ConnectX-7 ASIC hairpin |
| [CHANGES.md](CHANGES.md) | Release notes |

---

## 8. Tests

```bash
# Rust frontend unit tests
(cd frontend && cargo test --release)

# Live API smoke test against a running cluster
python3 tools/api_smoke_test.py "http://127.0.0.1:8888" --key-file "$HOME/spark_tp4/api-key"
```

`scripts/run_tests.sh` wraps both (the live smoke test is optional).

---

## 9. License & third-party notices

This project is released under the [MIT License](LICENSE). Third-party components and their licenses are listed in [NOTICE](NOTICE). No model weights are included in this repository.

---

⭐ **Found this useful? [Star the repo](https://github.com/wtflx010/dgx-spark-ds41-1214/stargazers) — it helps more 4× DGX Spark users find it.**
