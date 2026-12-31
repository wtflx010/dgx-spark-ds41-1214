# Release Notes

## v1.0.0 (2026-12-30) — Complete Zero-Loss 4× DGX Spark Engine & Deployment Stack

First consolidated release of **dgx-spark-ds41-1214**: a complete, production-oriented solution for running **DeepSeek-V4.1-Flash-1214** on 4× NVIDIA DGX Spark (`GB10`, `sm_121a`, 128 GiB unified memory) over a switchless 200G ConnectX-7 ring.

### Precision and kernels
- Strict zero-loss target execution by default: native `MXFP4` routed experts, `MXFP8` dense weights/activations, `BF16/FP32` core layers, native `FP8/FP4` KV cache (`ENABLE_OEA=0`, `CED_MIN_SKIP=0`, `RELAX=0`; `T=0` bit-exact).
- Native `sm_121a` PTX kernels under CUDA 13.5 FULL-LTO: W73 in-place `16U4_ALIGN16B` MoE packing, pipelined W73 decode, branchless `FP8H-P2144` split-plane lossless codec, lossless `BF16X` router gate, `WS128` TMA prefill, `short_router 16×16`, `pre2` dual-weight register preload, `1214` confidence MLP.
- Speculative decode with DSpark MTP, confidence MLP, wide certified steps, and CopySam draft continuation.
- Engram row store with S3-FIFO prefetch, hot cache, and per-rank sharding; CED compressed-context prefill/decode.

### Networking
- Switchless 200G ConnectX-7 dual-domain RoCE v2 ring with per-op hybrid direct/relay routing (`SPARK_TP4_RING_DIRECT`), dynamic RoCEv2 GID auto-probe, and optional hardware ASIC hairpin forwarding (`cx7-hairpin`, 2.30 µs two-hop, ~196 Gb/s).
- Bounded relay buffers, CQE completion bitmask, watermark gating, bootstrap parity checks, optional `SCHED_FIFO` proxy, and a regression test for the pipelined reduce-scatter send-buffer hazard.

### Scheduling and memory
- P/D coexistence: bounded speculative yield bursts during long prefill, mid-prefill admission of short requests, cancelled-prefill prefix preservation, and live policy switching (`auto|decode|prefill|custom`).
- Memory optimizations that raise head-node `MemAvailable` from ~1.9 GiB to ~23 GiB on a 128 GiB GB10: lazy LiveKv allocation, weight-group release, raw expert-scale release, `kv_trim`, Engram grow/trim, headroom guard, and `memwatch`.
- Long-context session store: 16 × 1M slots, compressed KV pages, ring/window snapshots, `io_uring` zero-copy NVMe spill (128 GiB/node, 512 GiB cluster), and kept sessions across planned restarts.

### Operations, security, and multimodal
- `service.sh` supervisor on rank 0 with automatic restart, bounded backoff, ring lock and ring lending, page-cache/swap/fstrim hygiene, GPU clock lock, and IRQ affinity tuning.
- `--step-timeout` watchdog with `hang_diag` stage tags; `memwatch`; `/health`; Prometheus `/metrics` (`spark_tp4:` prefix).
- Constant-time API key auth with hot reload, CSRF/Origin checks, control-token isolation (`--encoding 1214`), bounded request bodies, and an SSRF-hardened vision fetcher.
- Multimodal image/video input with sparse image prefix reuse.

### Benchmark summary (reference 4-node cluster)
- **Decode (`16×1M`, 256 tok, T=0)**: Python functions up to 527.6 tok/s, JSON 922.1 tok/s, count 1–200 1,441.7 tok/s, prose 384.1 tok/s at 16×.
- **Cold prefill (`cached=0`)**: 128K at 19,546.0 tok/s (6.706 s); 960K (983,051 tokens) at 17,842.3 tok/s (55.10 s).
- **Hardware**: effective DRAM bandwidth up to 314 GB/s with 0 bit errors; ring 196.0 Gb/s (98% line rate); local NVMe 14.84 GB/s read / 13.08 GB/s write per drive.
- **Accuracy (T=0)**: `8/8 T=0` bit-exact; HumanEval 157/164; MATH-500 476/500.
