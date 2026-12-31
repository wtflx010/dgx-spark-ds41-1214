# User, Agent Integration, Benchmark & Developer Guide

This guide covers the API surface of `spark-tp4-front`, Coding Agent configuration (**Claude Code**, **OpenAI Codex CLI**, **Cursor / OpenAI SDKs**), security controls, the test suite, and how to reproduce the benchmark numbers for **dgx-spark-ds41-1214** on **4× NVIDIA DGX Spark (`GB10`, `sm_121a`)**.

Architecture background: [ARCHITECTURE.md](ARCHITECTURE.md). Deployment: [DEPLOY_AGENT.md](../DEPLOY_AGENT.md) · [DEPLOY.zh-CN.md](DEPLOY.zh-CN.md).

---

## 1. Architecture overview

The stack runs `DeepSeek-V4.1-Flash-1214` at full target precision (`ENABLE_OEA=0`, `RELAX=0`, `CED_MIN_SKIP=0`) across 4 DGX Spark nodes using Tensor Parallelism (`TP=4`) over a direct **switchless 200G ConnectX-7 RDMA ring**:

```text
Clients & Coding Agents (Claude Code / Codex CLI / Cursor / OpenAI SDK)
                                   │
                         HTTP / SSE│<rank0-ip>:8888 (spark-tp4-front)
                                   ▼
 ┌─────────────────────────────────────────────────────────────────────────┐
 │ spark-tp4-front (Rust axum/tokio, --encoding 1214, <250ms key reload)           │
 │  • OpenAI /v1/chat/completions, /v1/completions, /v1/responses          │
 │  • Anthropic /v1/messages, /v1/messages/count_tokens & Claude probes    │
 │  • SGLang ops (/tokenize, /detokenize, /flush_cache, /get_model_info)   │
 │  • Prefix-tree session planner + optional Vision sidecar (:18950)       │
 │  • /health, /metrics                                                    │
 └─────────────────────────────────┬───────────────────────────────────────┘
                          UNIX IPC │engine.sock
                                   ▼
 ┌─────────────────────────────────────────────────────────────────────────┐
 │ spark-tp4-rank (Rank 0..3, CUDA 13.5 FULL-LTO, sm_121a, 16 × 1M Slots)     │
 │  • 200G ConnectX-7 Dual-Domain RDMA Ring + ASIC Hairpin (2.30 µs 2-hop) │
 │  • WIDE=128 Tensor-Core speculative batching (DSpark + Consensus PLD)   │
 │  • Dynamic Mixed P+D piggybacking + hot draft continuation              │
 │  • 4 × 128 GiB PCIe 5.0 NVMe io_uring zero-copy KV spill pool           │
 └─────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Deployment and building

### 2.1 Building from source

Prerequisites on Rank 0 (`aarch64` Ubuntu 24.04 / DGX OS):
- CUDA Toolkit `13.5+` (`nvcc` targeting `compute_121a,code=sm_121a`)
- CMake `>= 3.28`, GCC/G++ `13+` (`-std=c++20`), `libibverbs-dev`, `liburing-dev`
- Rust stable toolchain (`cargo 1.82+`)

```bash
# 1. Build the TP=4 CUDA engine (FULL-LTO)
cmake -S engine -B engine/build \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_CUDA_COMPILER="$HOME/cuda135/bin/nvcc" \
  -DSPARK_TP4_LTO=FULL
cmake --build engine/build -j20

# 2. Build the Rust HTTP/SSE frontend
(cd frontend && cargo build --release)
```

### 2.2 Starting and restarting

Follow [DEPLOY_AGENT.md](../DEPLOY_AGENT.md) for first-time setup. To start or restart an already-configured cluster:

```bash
./scripts/serve-tp4-ring-cu135.sh start
./scripts/serve-tp4-ring-cu135.sh status
```

### 2.3 GB10 unified-memory hygiene

On NVIDIA Grace-Blackwell `GB10`, CPU and GPU share the `128 GiB` LPDDR5X pool. Drop clean Linux page cache across all 4 nodes prior to starting `spark-tp4-rank` so full unified RAM remains available for the KV session store (`serve-tp4-ring-cu135.sh` automates this when `sudo` is passwordless):

```bash
for h in rank0 rank1 rank2 rank3; do
  ssh "$h" 'sync && echo 3 | sudo tee /proc/sys/vm/drop_caches >/dev/null'
done
```

> **L2 cache note**: keep `SPARK_TP4_PF_L2SYNC=1` (the default). Do not set `SPARK_TP4_PF_L2SYNC=3` on `GB10` (`24 MiB` L2), as leaving a large persisting L2 carve-out active starves `attention_p` and `moe_up` (`-25%` cold prefill throughput).

---

## 3. APIs

All protocols are served on **`http://<rank0-ip>:8888`** with `Authorization: Bearer <KEY>` or `x-api-key: <KEY>` authentication. Use the model id returned by `GET /v1/models` in place of the example id.

### 3.1 Endpoints

- **OpenAI**: `POST /v1/chat/completions`, `POST /v1/completions`, `GET /v1/models`, `GET /v1/models/{id}`.
  - `chat/completions`: `reasoning_effort` (`none/minimal/low/medium/high/xhigh/max` or `1..100`), `chat_template_kwargs.thinking`, `tools` / `tool_choice`, `response_format`, `prediction` copy-drafts, `ignore_eos`, `stream_options.include_usage`.
- **Anthropic Messages**: `POST /v1/messages`, `POST /v1/messages/count_tokens`, `GET/HEAD /api/hello`.
  - Streaming SSE (`message_start`, `content_block_start/delta/stop` for `thinking`, `text`, `tool_use`, `message_delta`, `message_stop`), `system` prompt strings and block arrays, multi-turn `tool_use` / `tool_result`, `thinking` budgets and `output_config.effort`, `output_config.format` JSON schema, `stop_sequences`, and graceful `400 capability_rejected` fallback for unsupported beta headers.
- **OpenAI Responses**: `POST /v1/responses`, `POST /v1/responses/input_tokens`.
  - `instructions`, string and structured item `input` (`message`, `function_call`, `function_call_output`), `reasoning.effort`, `text.format` (`json_object` / `json_schema`), strictly monotonic `sequence_number` SSE streaming.
- **SGLang & Ops**: `GET /health`, `GET /api/health`, `GET /health_generate`, `GET /get_model_info`, `GET /get_server_info`, `POST /tokenize`, `POST /detokenize`, `POST /flush_cache`, `GET /metrics`.
- **Multimodal**: pass base64 `data:image/...` or HTTP image URLs in OpenAI `image_url` or Anthropic `image` blocks (encoded by `tools/vision/vision_encoder.py` on `127.0.0.1:18950`). Video input is also supported; see [vision.md](vision.md).

### 3.2 Live P/D scheduling policies

The engine reads its P/D policy from `SPARK_TP4_PD_POLICY_FILE` (default `~/spark_tp4/pd-policy.conf`) and applies changes without a restart:

| Mode | Recommended use case |
|---|---|
| `decode` | Maximum uninterrupted pure decode wide-batching and full-speed cold prefill. |
| `auto` | Coding agents and multi-turn tool use: preempts decode briefly for warm tool-result/subagent turns and keeps hot speculative drafts. |
| `prefill` | Lowest TTFT for incoming prompts. |
| `custom` | Fine-grained `piggy_max`, `min_steps`, `max_pause_ms`, `burst_steps`. |

Relevant engine environment variables: `SPARK_TP4_PF_YIELD_CHUNK`, `SPARK_TP4_PF_YIELD_STEPS`, `SPARK_TP4_PF_YIELD_ADMIT_MAX_TOK`, `SPARK_TP4_CANCEL_KEEP_MIN_TOK`.

---

## 4. Coding Agent & SDK integration

### 4.1 Claude Code (Anthropic Messages API `/v1/messages`)

```bash
export ANTHROPIC_BASE_URL="http://<rank0-ip>:8888"
export ANTHROPIC_API_KEY="$(cat ~/spark_tp4/api-key)"
claude --model <model-id>
```

### 4.2 OpenAI Codex CLI (`/v1/responses`)

```toml
# ~/.codex/config.toml
model = "<model-id>"
model_provider = "dgx-spark"

[model_providers.dgx-spark]
name = "dgx-spark"
base_url = "http://<rank0-ip>:8888/v1"
env_key = "SPARK_TP4_API_KEY"
wire_api = "responses"
```

```bash
export SPARK_TP4_API_KEY="$(cat ~/spark_tp4/api-key)"
codex
```

### 4.3 OpenAI SDKs / Cursor

Set the base URL to `http://<rank0-ip>:8888/v1` and the API key to the contents of `~/spark_tp4/api-key`. Both `Authorization: Bearer` and `x-api-key` are accepted.

---

## 5. Security architecture

1. **Authentication & key safety**: constant-time SHA-256 comparison for `Bearer` and `x-api-key`; keys are read from `--api-key-file` (mode 0600, `O_NOFOLLOW`) and hot-reloaded in `<250 ms`.
2. **CSRF & origin protection**: state-changing POSTs require `Content-Type: application/json` (`415` on simple-POST `text/plain` or form bodies) and validate `Sec-Fetch-Site` / `Origin` against `Host` (`403` on cross-site requests).
3. **Prompt control-token isolation (`--encoding 1214`)**: only template-emitted markers carry special-token byte spans; literal `<｜end▁of▁sentence｜>`, `<｜User｜>`, `<｜System｜>` strings inside user/tool payloads are tokenized as inert plain text.
4. **Bounds & SSRF**: request bodies are capped (64 MiB for chunked/length-less bodies); queues and monitor payloads are bounded; the vision fetcher pins DNS IPs, blocks private/link-local/loopback ranges, and enforces deadlines.

---

## 6. Running the test suite

```bash
# Local: frontend unit tests (encoding 1214, StreamParser, session/router)
(cd frontend && cargo test --release)

# Optional live API smoke test against an isolated test instance
python3 tools/api_smoke_test.py "http://127.0.0.1:8888" --key-file ~/spark_tp4/api-key
```

Or run `./scripts/run_tests.sh` (add a URL to include the live smoke test).

> **Use an isolated deployment for live tests.** They send real requests and may flush the prefix cache; avoid running them on an instance serving users.

---

<a id="benchmark-records"></a>
## 7. Benchmark records

Use [assets/benchmarks.json](../assets/benchmarks.json) for individual decode and agent measurements. [assets/numbers.json](../assets/numbers.json) also lists archived cold-prefill sizes, prompt counts, TTFTs, and rates. Displayed times are rounded.

### 7.1 Decode and prefill

Set output limit to 256 tokens per stream and temperature to 0, and run when the cluster has no other traffic.

| Workload | Prompt type |
|---|---|
| Python functions | code |
| Count from 1 to 200 | structured |
| Synthetic GPU records | json |
| Explain a hash map | prose |

Test 1, 2, 4, 8 and 16 concurrent streams separately after a 32-token warm-up. Record the first complete wave at each setting; exclude waves with a failed stream, an early stop, or concurrent external traffic.

**Cold prefill clears the shared KV cache.** On an idle test cluster, run the presets from 4K to 960K and confirm zero cached tokens (`POST /flush_cache` between sizes). The largest preset is 983,040 tokens before prompt formatting; the archived run measured 983,059 tokens, below the 1,048,576-token slot capacity.

```bash
BASE="http://127.0.0.1:8888"
KEY_FILE="$HOME/spark_tp4/api-key"
test -s "$KEY_FILE" || exit 1
```

### 7.2 Agent simulation and distinct prompts

These commands generate real traffic but simulate tool delays. Replace `<model-id>` with the id returned by `/v1/models`.

```bash
# Multi-turn agent benchmark (Anthropic Messages / OpenAI Chat)
python3 tools/bench_pi_agent.py --url "$BASE" --key-file "$KEY_FILE" --protocol anthropic \
  --concurrency 1,8,16 --turns 4 --ctx-tokens 2400 --thinking off --out-json messages-auto.json

# P/D coexistence retention benchmark
python3 tools/bench_pd_retention.py --url "$BASE" --key-file "$KEY_FILE" --out pd-retention.json

# Distinct 16-concurrency sweep (512 tok cap per request, including TTFT)
(
unset SPARK_TP4_KEY
export SPARK_TP4_KEY_FILE="$KEY_FILE"
export SPARK_TP4_MODEL="<model-id>"
for run in 1 2 3; do
  python3 tools/bench/bench.py "$BASE/v1/chat/completions" distinct 16
done
)
```

The agent benchmark counts generated tokens over the full session, including the first turn and tool waits. Compare turns 2–4 separately for follow-up latency.

### 7.3 Hardware measurements

The 200G ring test reached 196.0 Gb/s and measured 2.30 µs over two hops. Per-node streaming kernels reached 255–270 GB/s against a 271.5 GB/s reference. The single-step test with speculation disabled took 16.05 ms. Per-drive sequential reads and writes reached 14.84 and 13.08 GB/s. These microbenchmarks measure individual components independently of HTTP.
