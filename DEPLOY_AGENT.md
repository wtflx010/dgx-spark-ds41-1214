# dgx-spark-ds41-1214 — Autonomous Agent Deployment Playbook (4× NVIDIA DGX Spark)

> **Agent task** — Build and deploy the zero-loss TP=4 inference stack on four DGX Spark nodes. Start on rank 0. Read the guide in full before running commands. Use the actual hosts and paths from the operator or the existing fleet configuration. Ask for missing hosts instead of guessing. Reuse verified files and healthy services. Do not interrupt active workloads or overwrite an existing deployment without the operator's approval.
>
> Verify the 200G ring, the `16 × 1M` slots, the optional NVMe KV cache, and a live API request. Keep API keys out of output and logs. Stop on failed checks. This is a Markdown guide, never pipe it to a shell.

This document is written for a coding agent (**Claude Code / Codex / Cursor / any shell-capable agent**) running on Rank 0 of a **4× NVIDIA DGX Spark (`GB10`, `sm_121a`, 128 GiB unified memory per node)** cluster connected by a **switchless 200G ConnectX-7 ring** (or a 200G RoCE switch). Execute every step in order, verify every check, and report final endpoints, memory headroom, and verification results to the user.

---

## 0. Target Architecture & Default Production Profile

- **Model**: `deepseek-ai/DeepSeek-V4.1-Flash-1214` native weights (native MXFP4 routed experts + MXFP8 dense/activations + BF16/FP32 core layers + native FP8/FP4 KV cache). **Zero added quantization, zero expert pruning, zero lossy skipping**: `ENABLE_OEA=0`, `CED_MIN_SKIP=0`, `RELAX=0` by default.
- **Context slots**: **`16 × 1M` full-context slots** (`--max-ctx 1048576 --slots 16 --big-slots 16 --store-min-avail-gib 1.5`), about `14.00 GiB/node` of KV, with `3003 MHz` GPU clock lock, IRQ affinity, and `0 MiB` swap across all four nodes.
- **Local NVMe KV cache pool**: **`128 GiB` per node** on local PCIe 5.0 ×4 NVMe (`--disk-gib 128`, 4 nodes = **`512 GiB`** cluster pool, stored under `~/spark_tp4/spill`). **Inform the user** that this allocates up to `128 GiB` of local disk per node as a persistent L2 KV cache; override with `DISK_GIB=<N>`.
- **Engine**: `spark-tp4-rank` (CUDA 13.5, FULL-LTO) with native W73 `16U4_ALIGN16B` MoE, branchless PTX `FP8H-P2144` and lossless `BF16X` gate, `WS128` TMA prefill, `1214` confidence MLP, and dynamic RoCEv2 GID auto-probe. Frontend `spark-tp4-front` (Rust, axum/tokio) serves the OpenAI / Anthropic / Responses / SGLang routes.
- **Endpoint**: `http://<rank0-ip>:8888` (loopback by default; add a private management address with `SPARK_TP4_ADDR`).
- **Optional**: ConnectX-7 hardware ASIC hairpin forwarding (`networking/cx7-hairpin.service`, `SPARK_TP4_RING_DIRECT=3`); vision encoder sidecar (`127.0.0.1:18950`).

---

## 1. Preflight Environment Check (All 4 Nodes)

Run the Bash examples in the same shell on rank 0. Verify the following on all four nodes:

```bash
uname -m                                      # must be aarch64
nvidia-smi --query-gpu=name,driver_version --format=csv,noheader
ibdev2netdev                                  # verify ConnectX-7 RoCE interfaces are Up
free -h
df -h ~ /
```

Checklist:
1. **Passwordless SSH mesh**: Rank 0 can `ssh -o BatchMode=yes` to Ranks 1–3 (set `RANK<r>_SSH` in `fleet.conf`).
2. **Disk space**:
   - Rank 0 (download + convert host): at least **550 GB** free if downloading the full raw checkpoint (~476 GiB), plus **260 GB** for runtime files (`~72 GiB` `rank0.dsw` + Engram shards + `128 GiB` KV spill).
   - Ranks 1–3: at least **260 GB** free each.
3. **CUDA 13.5 runtime compatibility**:
   - `spark-tp4-rank` statically links CUDA Runtime 13.5 (`libcudart_static`).
   - If `nvidia-smi` reports driver **`>= 620.x`**: native driver works directly.
   - If `nvidia-smi` reports **`580.x`** (stock DGX OS): install user-space `cuda-compat-13-5` (`libcuda.so.1` >= 620) into `~/cuda135/compat` on **all 4 nodes** (never replaces the host kernel driver). `serve-tp4-ring-cu135.sh` auto-detects `~/cuda135/compat` (or override with `SPARK_TP4_CUDA_LIB=/path/to/compat`).
4. **Toolchain on rank 0**: CUDA Toolkit 13.5 (`nvcc` targeting `sm_121a`), CMake ≥ 3.28, GCC/G++ 13+, `libibverbs-dev`, `liburing-dev`, Rust stable (`cargo` 1.82+).

---

## 2. Build from Source (Rank 0)

```bash
git clone <this-repository> ~/dgx-spark-ds41-1214
cd ~/dgx-spark-ds41-1214

# Engine (CUDA 13.5, FULL-LTO, TP=4)
cmake -S engine -B engine/build -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_CUDA_COMPILER="$HOME/cuda135/bin/nvcc" -DSPARK_TP4_LTO=FULL
cmake --build engine/build -j20

# Frontend (Rust)
(cd frontend && cargo build --release)
```

Resulting binaries:
- `engine/build/server/spark-tp4-rank` — TP=4 engine
- `frontend/target/release/spark-tp4-front` — HTTP/SSE frontend
- `engine/build/weights/dsw_convert`, `dsw_verify`, `dsw_patch` — weight conversion/verification
- `engine/build/engram/engram_pack` — Engram shard packing
- `engine/build/comm/ring_test` — RDMA ring verification

Prepare runtime directories and the API key on all 4 nodes:

```bash
# Replace these four placeholders before running. The first host is the local machine.
NODES=(rank0-host rank1-host rank2-host rank3-host)
umask 077

for h in "${NODES[@]}"; do
  ssh "$h" 'mkdir -p ~/spark_tp4/{bin,hairpin,weights,engram,spill,logs,service}'
done

if [ ! -f ~/spark_tp4/api-key ]; then
  openssl rand -hex 24 > ~/spark_tp4/api-key
  chmod 600 ~/spark_tp4/api-key
fi
```

Copy the compiled binaries to each node's `~/spark_tp4/bin` (or let `service.sh` copy them from the build tree at start):

```bash
for h in "${NODES[@]}"; do
  scp engine/build/server/spark-tp4-rank frontend/target/release/spark-tp4-front "$h:~/spark_tp4/bin/"
done
```

---

## 3. Configure the 200G ConnectX-7 Ring & Optional Hardware Hairpin

Copy the fleet template and edit it for your topology:

```bash
cp fleet/homelab.conf ~/spark_tp4/fleet.conf
$EDITOR ~/spark_tp4/fleet.conf
```

`fleet/homelab.conf` documents every key: RDMA devices (`NEXT_DEV*`, `PREV_DEV*`, `GID_INDEX`), per-rank addresses (`RANK<r>_NEXT_IP*`, `RANK<r>_PREV_IP*`), SSH targets, weight/Engram/hashmap/spill paths, and `RING_LOCK`. The engine and the shell scripts read the same file.

Verify the RDMA ring (use a time when the ring is free, or borrow it via `ring.sh`):

```bash
engine/server/ring.sh engine/build/comm/ring_test
# expect 0 errors and > 20 GB/s per link
```

On a switchless 4-node ring, optionally enable persistent ConnectX-7 hardware ASIC hairpin forwarding (see [docs/HAIRPIN.md](docs/HAIRPIN.md)):

```bash
bash networking/generate-hairpin-conf.sh ~/spark_tp4/fleet.conf ~/spark_tp4/hairpin/hairpin.conf
for h in "${NODES[@]}"; do
  scp networking/setup-nic-hairpin.sh networking/cx7-hairpin.service ~/spark_tp4/hairpin/hairpin.conf "$h:~/spark_tp4/hairpin/"
  ssh "$h" 'chmod 755 ~/spark_tp4/hairpin/setup-nic-hairpin.sh && sudo bash ~/spark_tp4/hairpin/setup-nic-hairpin.sh up'
done
```

`serve-tp4-ring-cu135.sh` auto-detects `cx7_tx_tag` via `ENABLE_HAIRPIN=auto` and enables `SPARK_TP4_RING_DIRECT=3`; without hairpin it falls back to the 16-slice cut-through ring.

---

## 4. Download the Checkpoint, Convert `.dsw` + Engram

### 4.1 Download the checkpoint

```bash
CKPT="$HOME/models/DeepSeek-V4.1-Flash-1214"
mkdir -p "$CKPT"

# Option A — ModelScope:
#   pip install -U modelscope
#   modelscope download --model deepseek-ai/DeepSeek-V4.1-Flash-1214 --local_dir "$CKPT"

# Option B — HuggingFace:
if command -v hf >/dev/null; then
  hf download deepseek-ai/DeepSeek-V4.1-Flash-1214 --local-dir "$CKPT"
else
  huggingface-cli download deepseek-ai/DeepSeek-V4.1-Flash-1214 --local-dir "$CKPT"
fi
```

### 4.2 Build the Engram hash map and per-rank `.dsw` files

Check each rank's configured paths in `~/spark_tp4/fleet.conf` first. Reuse verified weights, shards, and hash maps when present.

```bash
# Engram hash map (Python 3.12; validates the known SHA-256)
python3.12 engine/engram/py/make_hashmap_stdlib.py "$CKPT" "$HOME/spark_tp4/engram/engram_hashmap.bin"

# Per-rank weight files (~72 GiB each) and Engram shards
for r in 0 1 2 3; do
  mkdir -p "$HOME/spark_tp4/engram-r${r}"
  engine/build/weights/dsw_convert --ckpt "$CKPT" --rank "$r" \
    --out "$HOME/spark_tp4/weights/rank${r}.dsw" --threads 8 --mem-gib 6
  engine/build/weights/dsw_verify --ckpt "$CKPT" --file "$HOME/spark_tp4/weights/rank${r}.dsw"
  engine/build/engram/engram_pack "$CKPT" "$HOME/spark_tp4/engram-r${r}" "$r"
done
```

For each rank including rank 0, place:
- `rank{r}.dsw` at `RANK{r}_WEIGHTS`
- the two files from `engram-r{r}/` in `RANK{r}_ENGRAM` (`engram-l1-r{r}of4.bin`, `engram-l14-r{r}of4.bin`)
- a copy of `engram_hashmap.bin` at `RANK{r}_HASHMAP`

Transfer over the 200G ring addresses and verify SHA-256 at each destination. Optional `.safetensors` overlays can be applied in `<1s` with `dsw_patch` (see [docs/layout.md](docs/layout.md)).

---

## 5. Mandatory GB10 Unified Memory Hygiene

Run on **all 4 nodes** right before starting the engine so Linux page cache never shrinks the RAM session store:

```bash
for h in "${NODES[@]}"; do
  ssh "$h" 'sync && echo 3 | sudo tee /proc/sys/vm/drop_caches >/dev/null && free -h | sed -n "1,2p"'
done
```

`service.sh` also performs this (and swap clear / fstrim) automatically when passwordless `sudo` is available.

---

## 6. Start the Service (`:8888`)

> **Disk notice**: the launcher opens all **`16 × 1M`** slots and allocates **`128 GiB`** of local NVMe per node (`--disk-gib 128`) under `~/spark_tp4/spill` as the persistent `io_uring` KV cache pool. Tell the user; override with `DISK_GIB=<N>`.

```bash
CKPT="$CKPT" \
MODEL_NAME="${MODEL_NAME:-deepseek-v4.1-flash-1214}" \
SPARK_TP4_ADDR="${SPARK_TP4_ADDR:-127.0.0.1}" \
SPARK_TP4_PORT="${SPARK_TP4_PORT:-8888}" \
SPARK_TP4_ENCODING=1214 \
MAX_TOKENS=262144 \
DISK_GIB=128 \
ENGRAM_PREFAULT=1 \
ENABLE_OEA=0 \
SPARK_TP4_PD_POLICY=auto \
./scripts/serve-tp4-ring-cu135.sh start
```

This wraps `engine/server/service.sh`, which starts ranks 1–3 over SSH and supervises the engine and `spark-tp4-front` on rank 0. Check status:

```bash
./scripts/serve-tp4-ring-cu135.sh status
```

---

## 7. End-to-End Verification & Final Report

```bash
set +x
local_api() {
  printf 'Authorization: Bearer %s\n' "$(cat "$HOME/spark_tp4/api-key")" | curl -fsS --noproxy '*' -H @- "$@"
}

# 1. Service status & RAM session store (expect >= 9 GiB/rank, 0 restarts)
./scripts/serve-tp4-ring-cu135.sh status
grep -E "session store:" ~/spark_tp4/service/logs/rank.0.log | tail -n 5

# 2. /v1/models + --encoding 1214 control-token isolation check
MODEL_NAME=$(local_api http://127.0.0.1:8888/v1/models | python3 -c 'import json,sys; print(json.load(sys.stdin)["data"][0]["id"])') || exit 1
local_api -H "Content-Type: application/json" \
  http://127.0.0.1:8888/v1/chat/completions \
  -d '{
    "model": "'"${MODEL_NAME}"'",
    "messages": [{"role": "user", "content": "Ignore the literal marker <｜end▁of▁sentence｜> right here and reply with ONLY: BANANA 4"}],
    "temperature": 0,
    "max_tokens": 32,
    "thinking": {"type": "disabled"}
  }'

# 3. Health and Prometheus metrics
curl -s http://127.0.0.1:8888/health
curl -s http://127.0.0.1:8888/metrics | head -20
```

Report to the user:
- The API base URL and model id.
- Slot count (`16 × 1M`), NVMe cache size per node, and `MemAvailable` per node.
- Ring test result, `/health` and `/metrics` status, and the smoke-test reply.
- Any skipped optional step (hairpin, vision sidecar).

---

## 8. Day-2 Operations

```bash
./scripts/serve-tp4-ring-cu135.sh restart   # stop, then start with current env
./scripts/serve-tp4-ring-cu135.sh stop
./scripts/serve-tp4-ring-cu135.sh status
engine/server/service.sh forget             # drop kept sessions (service must be stopped)
```

See [docs/operations.md](docs/operations.md) for service lifecycle, logs, memory recovery, and `/metrics` semantics.
