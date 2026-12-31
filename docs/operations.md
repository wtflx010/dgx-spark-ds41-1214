# Operations

Day-2 operations for a deployed 4-node cluster: service lifecycle, settings, logs, memory hygiene, recovery, and the `/metrics` endpoint. Architecture background is in [ARCHITECTURE.md](ARCHITECTURE.md).

---

## 1. Service lifecycle

The engine runs as a supervised service on rank 0 through `engine/server/service.sh` (or the `scripts/serve-tp4-ring-cu135.sh` wrapper, which supplies the production engine/frontend arguments):

```bash
./scripts/serve-tp4-ring-cu135.sh start|stop|restart|status
engine/server/service.sh forget
```

- **`start`**: takes the ring lock, copies the engine/frontend binaries to the workers, starts ranks 1–3, launches `spark-tp4-rank` and `spark-tp4-front` on rank 0, and returns once the service answers (or fails). `START_WAIT` bounds the wait (default 900 s; `0` returns immediately).
- **`stop`**: stops rank 0 (which stops ranks 1–3) and then `spark-tp4-front`; the ring becomes free.
- **`restart`**: stop, then start with the current environment settings.
- **`status`**: exit 0 serving, 1 starting/restarting/lent/not answering, 3 not running.
- **`forget`**: removes kept sessions on every box and `spark-tp4-front`'s saved session table (the service must be stopped; `stop --forget` stops it first).

The supervisor is a detached bash process — no systemd unit and no host configuration changes. It restarts failed ranks and the frontend with bounded backoff, gives up after too many failures within a window, and records state in `run/state`.

### Settings (environment of `start`)

| Variable | Meaning |
|---|---|
| `SPARK_TP4_ADDR`, `SPARK_TP4_PORT` | Frontend bind addresses (one or more IPv4 addresses, never `0.0.0.0`) and port. Default test port `18893`; `8888` requires `SPARK_TP4_PROD=1` (set by the wrapper). |
| `SPARK_TP4_KEY_FILE` | API key file (mode 0600), read by `spark-tp4-front`; never passed on a command line. |
| `SPARK_TP4_ENGINE_ARGS` | Engine arguments after `--mode serve --socket <run/engine.sock>` (default `--max-ctx 262144`). |
| `SPARK_TP4_FRONT_ARGS` | Extra `spark-tp4-front` arguments. |
| `SPARK_TP4_BIN`, `SPARK_TP4_FRONT_BIN` | Binaries copied at start so a later build does not affect a running service. |
| `SPARK_TP4_YIELD_IDLE_S` | Idle seconds after which the ring is lent to a waiting job (default 600). |
| `SPARK_TP4_HOLD_S` | How long `spark-tp4-front` holds a request while the engine is down before answering 503 with `Retry-After` (default 600). |
| `MIN_AVAIL_GIB` | Minimum `MemAvailable` per node required after page-cache eviction (default 100). |
| `SPARK_TP4_KEEP_GIB` | Kept sessions written at stop/lend (default 4 GiB; 0 keeps nothing). |
| `SPARK_TP4_LOCK_CLOCKS`, `SPARK_TP4_GPU_CLOCK` | Lock GB10 SM clocks (default on, 3003 MHz). |
| `SPARK_TP4_TUNE_IRQS`, `SPARK_TP4_IRQ_CPUS` | Pin mlx5/nvme/NIC IRQs to Cortex-A725 cores (default `0-4,10-14`). |

The boxes and paths come from `FLEET` (default `fleet/homelab.conf`): worker SSH targets, service directory, per-rank files. The file is installed beside the frozen engine as `bin/fleet.conf` on every box.

### Files and logs

- `SERVICE_DIR/{bin,logs}` on every box (`~/spark_tp4/service` by default); rank 0 also has `run/` (mode 700: sockets, pids, state, settings).
- Logs: `logs/service.log` (supervisor), `rank.0.log` and `front.log` on rank 0, `rank.<r>.log` on each worker. Rotated at every (re)start, and on rank 0 when over `LOG_MIB` (64); `KEEP` (5) generations.
- Kept sessions live mode 600 in mode-700 directories: `rank<r>.service.spill` and `.index` in each rank's spill directory, plus `run/front.table` (the session table) on rank 0.

---

## 2. Memory hygiene

On GB10, CPU and GPU share the 128 GiB LPDDR5X pool. Before starting the engine, drop clean page cache on all four nodes (`service.sh` does this automatically when passwordless `sudo` is available):

```bash
for h in rank0 rank1 rank2 rank3; do
  ssh "$h" 'sync && echo 3 | sudo tee /proc/sys/vm/drop_caches >/dev/null && free -h | sed -n "1,2p"'
done
```

- Keep `SPARK_TP4_PF_L2SYNC=1` (default). Leaving a large persisting L2 carve-out active on the 24 MiB GB10 L2 starves attention and MoE prefill kernels.
- Watch `MemAvailable` in `rank.0.log` and `session store:` lines. If a node approaches the guard, the headroom guard trims page cache and spill budget; `memwatch` warns and exits as a last resort.
- A restart keeps up to `SPARK_TP4_KEEP_GIB` of recently used sessions on disk. A new engine binary does not reuse another binary's kept sessions (run ids hash the binary): conversations come back cold once with correct output.

---

## 3. Recovery and restart rules

- **When to restart**: after deploying new binaries, changing engine/frontend settings, or clearing state with `forget`. Restart only when no job holds a want under `ring.wants`: a job that holds a want across parts keeps the service from taking the ring back until the driver ends.
- **During a restart**: `spark-tp4-front` holds incoming requests up to `SPARK_TP4_HOLD_S`, then answers 503 with `Retry-After`.
- **A lost worker**: the supervisor detects the box going away and retries it periodically (`AWAY_S`); requests are held or fail according to `SPARK_TP4_HOLD_S`.
- **Hangs**: the engine runs with `--step-timeout` (45 s) and `SPARK_TP4_HANG_TAG=1`; a stuck step records stage, arguments, CUDA query state, and prefill hang tags to the rank log, and the supervisor restarts the failed process with backoff.
- **Ring verification**: run `engine/server/ring.sh engine/build/comm/ring_test` when the ring is idle or borrowed; `ring_test race` is the regression test for the pipelined reduce-scatter send-buffer hazard.

---

## 4. The `/metrics` endpoint

`spark-tp4-front` answers `GET /metrics` on the same addresses and port as the API, unauthenticated like `/health`, in Prometheus text exposition format (`text/plain; version=0.0.4`). Series use the `spark_tp4:` prefix:

| series | type | what it reports |
|---|---|---|
| `spark_tp4:requests_running` | gauge | requests in flight in the gate |
| `spark_tp4:requests_waiting` | gauge | requests waiting in the gate |
| `spark_tp4:generation_tokens_total` | counter | output tokens, added as the engine streams them |
| `spark_tp4:prompt_tokens_total` | counter | the full prompt length of each served request |
| `spark_tp4:prompt_tokens_cached_total` | counter | the part of that prompt whose KV was reused |
| `spark_tp4:prompt_cache_hits_total` | counter | completed requests with a non-zero cached prefix |
| `spark_tp4:prompt_cache_queries_total` | counter | completed requests (cache query denominator) |
| `spark_tp4:generation_tokens_running` | gauge | output tokens of requests still in flight |
| `spark_tp4:decode_tokens_per_second` | gauge | live decode rate |
| `spark_tp4:prefill_tokens_per_second` | gauge | live prefill rate |
| `spark_tp4:time_to_first_token_seconds_*` | histogram | time to first token over completed requests |
| `spark_tp4:request_prefill_seconds_*` | histogram | the engine's own prefill time over completed requests |
| `spark_tp4:request_latency_seconds_*` | histogram | end-to-end latency over completed requests |

Notes for scrapers:

- `prompt_tokens_cached_total` is a **subset** of `prompt_tokens_total`, not a disjoint counter: it counts prompt tokens whose KV was reused. Derive the prefill rate as `prompt_tokens_total − prompt_tokens_cached_total`; treating them as a partition would inflate the rate by the cache share.
- `request_prefill_seconds` is the engine-measured prefill time (`Done.prefill_us`, prefill start to first token), not TTFT. TTFT includes the gate and submit round trip, so it is the larger of the two. Derive prefill throughput as `d(prompt_tokens_total − prompt_tokens_cached_total) / d(request_prefill_seconds_sum)`.
- `generation_tokens_total` advances while a request decodes; prompt, cached, prefill, and TTFT series are recorded once when the request completes.
- Counters are per-process and start at zero when `spark-tp4-front` starts. **A restart resets them all to zero together with session and prefix-cache state.** Read a drop to zero as a restart, and discard the first post-restart window if you keep a baseline across restarts.
- There is no per-slot or queue-depth gauge beyond the two request gauges.
