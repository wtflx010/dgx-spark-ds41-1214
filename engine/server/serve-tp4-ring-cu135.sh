#!/usr/bin/env bash
set -euo pipefail

# Production launcher for dgx-spark-ds41-1214 on 4x DGX Spark (switchless 200G ConnectX-7 TP=4 ring)
# spark-tp4: Fastest Switchless 4x NVIDIA DGX Spark Inference Engine
# 100% full-precision target model (zero extra weight quantization, zero lossy routing/pruning, ENABLE_OEA=0 by default).
# Built with CUDA 13.5.1 + FULL LTO + Native W73 16U4_ALIGN16B MoE + Branchless PTX FP8H-P2144 & Lossless BF16X Gate +
# WS128 TMA Prefill + Per-Op Asymmetric Hybrid Switchless Ring (CX-7 Hairpin + Dynamic RoCE GID + PCIe RO MR) +
# Wide Certified Head (R=1..16) + 1214 Confidence MLP + S3-FIFO Engram + High-QD io_uring SSD KV Pool.
# Works seamlessly from either a git checkout (engine/server/) or an extracted release tarball (scripts/).
# Usage:
#   ./serve-tp4-ring-cu135.sh start|stop|restart|status
# Optional env overrides:
#   CKPT=/path/to/DeepSeek-V4.1-Flash-1214   MODEL_NAME=deepseek-v4.1-flash-1214
#   SPARK_TP4_ENCODING=1214 (1214|1017|v4.1)    MAX_TOKENS=262144
#   SPARK_TP4_CUDA_LIB=/path/to/cuda135/compat:/path/to/cuda135/lib64
#   ENGRAM_PREFAULT=1 (commit 4 GiB Engram cache at start)
#   ENABLE_OEA=0 (default 0: 100% strictly lossless at all concurrencies; set 1 only to opt into batch MoE re-routing)   ENABLE_VISION=1
#   ENABLE_HAIRPIN=auto (auto|1|0: auto-enables Per-Op Asymmetric Hybrid Ring when cx7_tx_tag is active)   STRICT_BF16_WOA=0 (set 1 for BF16 prefill wo_a)
#   SPARK_TP4_LOCK_CLOCKS=1  SPARK_TP4_GPU_CLOCK=3003  SPARK_TP4_TUNE_IRQS=1  SPARK_TP4_IRQ_CPUS=0-4,10-14
#   SPARK_TP4_PROXY_SPIN=1   SPARK_TP4_PROXY_BACKOFF_MS=0   SPARK_TP4_NO_AFFINITY=0

ACTION="${1:-status}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
if [ -f "$SCRIPT_DIR/service.sh" ] && [ -d "$SCRIPT_DIR/../bin" ]; then
  # Extracted prebuilt release bundle layout: <bundle>/scripts/serve-tp4-ring-cu135.sh
  BUNDLE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
  WORK_DIR="${WORK_DIR:-$BUNDLE_DIR}"
  SERVICE_SH="$SCRIPT_DIR/service.sh"
  DEFAULT_BIN="$BUNDLE_DIR/bin/spark-tp4-rank"
  DEFAULT_FRONT_BIN="$BUNDLE_DIR/bin/spark-tp4-front"
  DEFAULT_CF_MLP="$BUNDLE_DIR/tools/stack4/cfmlp_1214_w58_b15.bin"
  [ -f "$DEFAULT_CF_MLP" ] || DEFAULT_CF_MLP="$BUNDLE_DIR/tools/stack4/cfmlp_cml.bin"
else
  # Git checkout layout: <repo>/engine/server/serve-tp4-ring-cu135.sh
  WORK_DIR="${WORK_DIR:-$(cd "$SCRIPT_DIR/../.." && pwd)}"
  SERVICE_SH="$WORK_DIR/engine/server/service.sh"
  DEFAULT_BIN="$WORK_DIR/engine/build/server/spark-tp4-rank"
  DEFAULT_FRONT_BIN="$WORK_DIR/frontend/target/release/spark-tp4-front"
  DEFAULT_CF_MLP="$WORK_DIR/tools/stack4/cfmlp_1214_w58_b15.bin"
  [ -f "$DEFAULT_CF_MLP" ] || DEFAULT_CF_MLP="$WORK_DIR/tools/stack4/cfmlp_cml.bin"
fi

if [ -z "${CKPT:-}" ] && [ "$ACTION" != "tune" ]; then
  for cand in \
    "$HOME/spark_tp4/weights" \
    "$HOME/models/DeepSeek-V4.1-Flash-1214-FP8" \
    "$HOME/models/DeepSeek-V4.1-Flash-1214" \
    "$HOME"/models/DeepSeek-V4.1-Flash* \
    /srv/models/DeepSeek-V4.1-Flash-1214 \
    /srv/models/DeepSeek-V4.1-Flash* \
    "$HOME/dsv41-model"; do
    if [ -f "$cand/tokenizer.json" ]; then
      CKPT="$cand"
      break
    fi
  done
fi

if [ "$ACTION" != "tune" ] && { [ -z "${CKPT:-}" ] || [ ! -f "$CKPT/tokenizer.json" ]; }; then
  echo "Error: set CKPT=/path/to/checkpoint (containing tokenizer.json)" >&2
  exit 2
fi

export SPARK_TP4_LOCK_CLOCKS="${SPARK_TP4_LOCK_CLOCKS:-1}"
export SPARK_TP4_GPU_CLOCK="${SPARK_TP4_GPU_CLOCK:-3003}"
export SPARK_TP4_TUNE_IRQS="${SPARK_TP4_TUNE_IRQS:-1}"
export SPARK_TP4_IRQ_CPUS="${SPARK_TP4_IRQ_CPUS:-0-4,10-14}"
export SPARK_TP4_FSTRIM="${SPARK_TP4_FSTRIM:-1}"
export SPARK_TP4_SPILL_CPUS="${SPARK_TP4_SPILL_CPUS:-18}"
export SPARK_TP4_PROXY_SPIN="${SPARK_TP4_PROXY_SPIN:-1}"
if [ "$SPARK_TP4_PROXY_SPIN" = "0" ]; then
  export SPARK_TP4_PROXY_BACKOFF_MS="${SPARK_TP4_PROXY_BACKOFF_MS:-1000}"
else
  export SPARK_TP4_PROXY_BACKOFF_MS="${SPARK_TP4_PROXY_BACKOFF_MS:-0}"
fi

# Idempotent GB10 node tuning (executed locally here on start|restart|tune, and across all 4 ranks in
# service.sh start_engine() via fleet.conf's FLEET_WORKERS before launching spark-tp4-rank).
tune_gb10_node() {
  if [ "${SPARK_TP4_LOCK_CLOCKS:-1}" = "1" ]; then
    sudo -n nvidia-smi -pm 1 >/dev/null 2>&1 || true
    sudo -n nvidia-smi -lgc "${SPARK_TP4_GPU_CLOCK:-3003},${SPARK_TP4_GPU_CLOCK:-3003}" >/dev/null 2>&1 || true
    sudo -n sh -c 'for f in /sys/class/nvme/nvme*/power/pm_qos_latency_tolerance_us; do [ -f "$f" ] && printf "0\n" > "$f" 2>/dev/null || true; done' >/dev/null 2>&1 || true
  fi
  if [ "${SPARK_TP4_TUNE_IRQS:-1}" = "1" ] && [ "$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 0)" -ge 20 ]; then
    sudo -n sysctl -qw kernel.sched_rt_runtime_us=-1 >/dev/null 2>&1 || true
    sudo -n sh -s -- "${SPARK_TP4_IRQ_CPUS:-0-4,10-14}" >/dev/null 2>&1 <<'IRQEOF' || true
cpus=$1
for irq in $(awk '/(mlx5|nvme|eth[0-9]|en[Pp0-9o]|roce)/ { sub(/:/, "", $1); if ($1 ~ /^[0-9]+$/) print $1 }' /proc/interrupts); do
  [ -f "/proc/irq/$irq/smp_affinity_list" ] && printf '%s\n' "$cpus" > "/proc/irq/$irq/smp_affinity_list" 2>/dev/null || true
done
IRQEOF
  fi
}

if [ "$ACTION" = "tune" ]; then
  tune_gb10_node
  if [ "${SPARK_TP4_FSTRIM:-1}" = "1" ]; then
    sudo -n fstrim -a >/dev/null 2>&1 || sudo -n fstrim / >/dev/null 2>&1 || true
  fi
  exit 0
fi
if [ "${SPARK_TP4_MOCK:-0}" != "1" ] && { [ "$ACTION" = "start" ] || [ "$ACTION" = "restart" ]; }; then
  tune_gb10_node
fi

MODEL_NAME="${MODEL_NAME:-deepseek-v4.1-flash}"
SPARK_TP4_ENCODING="${SPARK_TP4_ENCODING:-1214}"
MAX_TOKENS="${MAX_TOKENS:-262144}"
DISK_GIB="${DISK_GIB:-128}"
export FLEET="${FLEET:-$HOME/spark_tp4/fleet.conf}"
export SPARK_TP4_HOME="${SPARK_TP4_HOME:-$HOME/spark_tp4/service}"
export SPARK_TP4_KEY_FILE="${SPARK_TP4_KEY_FILE:-$HOME/spark_tp4/api-key}"
export SPARK_TP4_PD_POLICY_FILE="${SPARK_TP4_PD_POLICY_FILE:-$HOME/spark_tp4/pd-policy.conf}"
export SPARK_TP4_CANCEL_KEEP_MIN_TOK="${SPARK_TP4_CANCEL_KEEP_MIN_TOK:-16384}"
export SPARK_TP4_ADDR="${SPARK_TP4_ADDR:-127.0.0.1}"
export KEEP_GIB="${KEEP_GIB:-12}"
export SPARK_TP4_KEEP_GIB="${SPARK_TP4_KEEP_GIB:-$KEEP_GIB}"
export SPARK_TP4_PORT="${SPARK_TP4_PORT:-8888}"
export SPARK_TP4_PROD=1
export SPARK_TP4_BIN="${SPARK_TP4_BIN:-$DEFAULT_BIN}"
export SPARK_TP4_FRONT_BIN="${SPARK_TP4_FRONT_BIN:-$DEFAULT_FRONT_BIN}"

CF_MLP_PATH="${SPARK_TP4_CF_MLP:-}"
if [ -z "$CF_MLP_PATH" ]; then
  if [ -f "$HOME/spark_tp4/cfmlp_1214_w58_b15.bin" ]; then
    CF_MLP_PATH="$HOME/spark_tp4/cfmlp_1214_w58_b15.bin"
  elif [ -f "$DEFAULT_CF_MLP" ]; then
    CF_MLP_PATH="$DEFAULT_CF_MLP"
  else
    CF_MLP_PATH="$HOME/spark_tp4/cfmlp_cml.bin"
  fi
fi

CUDA_LIB_ARGS=""
if [ -n "${SPARK_TP4_CUDA_LIB:-}" ]; then
  export LD_LIBRARY_PATH="${SPARK_TP4_CUDA_LIB}:${LD_LIBRARY_PATH:-}"
  CUDA_LIB_ARGS="--setenv LD_LIBRARY_PATH=${SPARK_TP4_CUDA_LIB}"
elif [ -d "$HOME/cuda135/compat" ]; then
  export LD_LIBRARY_PATH="$HOME/cuda135/compat:$HOME/cuda135/lib64:${LD_LIBRARY_PATH:-}"
  CUDA_LIB_ARGS="--setenv LD_LIBRARY_PATH=$HOME/cuda135/compat:$HOME/cuda135/lib64"
fi

OEA_ARGS=""
if [ "${ENABLE_OEA:-0}" = "1" ]; then
  OEA_ARGS="--setenv SPARK_TP4_OEA=4,16,9"
fi

# Per-Op Asymmetric Hybrid Switchless Ring (auto-enabled when ConnectX-7 hardware hairpin daemon is active;
# falls back cleanly to 16-slice cut-through ring when hairpin is not installed).
HAIRPIN_MODE="${ENABLE_HAIRPIN:-auto}"
HAIRPIN_ON=0
if [ "$HAIRPIN_MODE" = "1" ]; then
  HAIRPIN_ON=1
elif [ "$HAIRPIN_MODE" = "auto" ]; then
  cx7_pid="$(cat /run/cx7_tx_tag.pid 2>/dev/null || true)"
  if { [ -n "$cx7_pid" ] && [ -d "/proc/$cx7_pid" ]; } || pgrep -x cx7_tx_tag >/dev/null 2>&1; then
    HAIRPIN_ON=1
  fi
fi
if [ "$HAIRPIN_ON" = "1" ]; then
  RING_HYBRID_ARGS="--setenv SPARK_TP4_RING_DIRECT=3 --setenv SPARK_TP4_RING_RSBAL=1 --setenv SPARK_TP4_RING_DIRECT_MAX=1048576 --setenv SPARK_TP4_RING_RO=2"
else
  RING_HYBRID_ARGS="--setenv SPARK_TP4_RING_DIRECT=0 --setenv SPARK_TP4_RING_RO=0"
fi

# Prefill wo_a activation format: 0 = MXFP8 (same as wq_a/wq_b/wo_b; 0 flips on qeval /75, 16K cold prefill);
# set STRICT_BF16_WOA=1 to force BF16 activations on Prefill wo_a too.
if [ "${STRICT_BF16_WOA:-0}" = "1" ]; then
  PF_WOA_ARGS="--setenv SPARK_TP4_PF_WOA_FP8=0"
else
  PF_WOA_ARGS="--setenv SPARK_TP4_PF_WOA_FP8=1"
fi

PREFAULT_ARGS=""
if [ "${ENGRAM_PREFAULT:-0}" = "1" ]; then
  PREFAULT_ARGS="--engram-prefault"
fi

VISION_ARGS=""
if [ "${ENABLE_VISION:-1}" = "1" ]; then
  VISION_ARGS="--vision-addr 127.0.0.1:18950 --max-image-rows-in-flight 40000"
fi

MEM_ARGS="--store-min-avail-gib ${SPARK_TP4_STORE_MIN_AVAIL_GIB:-1.5}"
[ -n "${SPARK_TP4_SESSION_GIB:-}" ] && MEM_ARGS="${MEM_ARGS} --session-gib ${SPARK_TP4_SESSION_GIB}"
[ -n "${SPARK_TP4_SESSION_MARGIN_GIB:-}" ] && MEM_ARGS="${MEM_ARGS} --session-margin-gib ${SPARK_TP4_SESSION_MARGIN_GIB}"
[ -n "${SPARK_TP4_ENGRAM_CACHE_MIB:-}" ] && MEM_ARGS="${MEM_ARGS} --engram-cache-mib ${SPARK_TP4_ENGRAM_CACHE_MIB}"

TOPO_ARGS="--setenv SPARK_TP4_PROXY_SPIN=${SPARK_TP4_PROXY_SPIN} --setenv SPARK_TP4_PROXY_BACKOFF_MS=${SPARK_TP4_PROXY_BACKOFF_MS} --setenv SPARK_TP4_SPILL_CPUS=${SPARK_TP4_SPILL_CPUS}"
[ -n "${SPARK_TP4_NO_AFFINITY:-}" ] && TOPO_ARGS="${TOPO_ARGS} --setenv SPARK_TP4_NO_AFFINITY=${SPARK_TP4_NO_AFFINITY}"
[ -n "${SPARK_TP4_PROXY_CPU:-}" ] && TOPO_ARGS="${TOPO_ARGS} --setenv SPARK_TP4_PROXY_CPU=${SPARK_TP4_PROXY_CPU}"
[ -n "${SPARK_TP4_MAIN_CPU:-}" ] && TOPO_ARGS="${TOPO_ARGS} --setenv SPARK_TP4_MAIN_CPU=${SPARK_TP4_MAIN_CPU}"
[ -n "${SPARK_TP4_ENGRAM_CPU:-}" ] && TOPO_ARGS="${TOPO_ARGS} --setenv SPARK_TP4_ENGRAM_CPU=${SPARK_TP4_ENGRAM_CPU}"
[ -n "${SPARK_TP4_ENGRAM_KEEPALIVE_MS:-}" ] && TOPO_ARGS="${TOPO_ARGS} --setenv SPARK_TP4_ENGRAM_KEEPALIVE_MS=${SPARK_TP4_ENGRAM_KEEPALIVE_MS}"

L2PF_ARGS=""
[ -n "${SPARK_TP4_L2PF:-}" ] && L2PF_ARGS="--setenv SPARK_TP4_L2PF=${SPARK_TP4_L2PF}"

export SPARK_TP4_ENGINE_ARGS="--max-ctx 1048576 --slots ${SPARK_TP4_SLOTS:-16} --big-slots ${SPARK_TP4_BIG_SLOTS:-16} --disk-gib ${DISK_GIB} --keep-days 14 --step-timeout 45 \
  --prefill-rows ${SPARK_TP4_PREFILL_ROWS:-32768} --snap-every 1024 --ring-cap ${SPARK_TP4_RING_CAP:-33554432} ${PREFAULT_ARGS} ${MEM_ARGS} \
  ${CUDA_LIB_ARGS} ${TOPO_ARGS} ${L2PF_ARGS} \
  --setenv SPARK_TP4_UCLAMP_MIN=1024 --setenv SPARK_TP4_HANG_TAG=1 \
  --setenv SPARK_TP4_BUDGET=1 --setenv SPARK_TP4_END_EARLY=1 ${OEA_ARGS} \
  --setenv SPARK_TP4_MOE_W73=1 --setenv SPARK_TP4_W73_W2_TMP_BF16=0 --setenv SPARK_TP4_W73_W2_COLD_W=1 --setenv SPARK_TP4_W73_FUSE_HC_POST=0 \
  --setenv SPARK_TP4_PF_FP8_WS128=1 --setenv SPARK_TP4_PF_FP8_AG_OVERLAP=2 \
  --setenv SPARK_TP4_PF_KV_AG_FP8=1 --setenv SPARK_TP4_PF_IDX_PREP_OV=1 --setenv SPARK_TP4_PF_ENG_AG_OV=1 --setenv SPARK_TP4_PF_ENG_GEMM_OV=0 \
  --setenv SPARK_TP4_PF_TUNE=hc,small,down --setenv SPARK_TP4_PF_DP=1 --setenv SPARK_TP4_PF_SH=1 \
  --setenv SPARK_TP4_PF_TMA=-1 --setenv SPARK_TP4_PF_MOE_TMA=-1 \
  --setenv SPARK_TP4_PF_ATTN32=1 --setenv SPARK_TP4_PF_ATTN_HAD=0 ${PF_WOA_ARGS} \
  --setenv SPARK_TP4_PF_MHC_PARTS=1 --setenv SPARK_TP4_PF_MHC_R=16 \
  --setenv SPARK_TP4_PF_MOE_AT=20 --setenv SPARK_TP4_PF_MOE_DET=1 --setenv SPARK_TP4_PF_RSB=16,8,8 \
  --setenv SPARK_TP4_PF_AG_SPLIT=1 --setenv SPARK_TP4_PF_AG_CHUNK=8388608 --setenv SPARK_TP4_PF_AG_SLICES=4 --setenv SPARK_TP4_PF_ZERO_ON_CONSUME=0 \
  --setenv SPARK_TP4_PF_IDX_PRUNE=1 --setenv SPARK_TP4_PF_IDX_NTHRESH=131072 --setenv SPARK_TP4_PF_IDX_MODE=2 \
  --setenv SPARK_TP4_CED_MIN_SKIP=0 --setenv SPARK_TP4_CED_PYRAMID=0 \
  ${RING_HYBRID_ARGS} \
  --setenv SPARK_TP4_ENGRAM_PREFETCH=1 --setenv SPARK_TP4_ENGRAM_S3FIFO=1 --setenv SPARK_TP4_ENGRAM_HOT_MIB=1536 --setenv SPARK_TP4_ENGRAM_QD=512 --setenv SPARK_TP4_ENGRAM_STREAM_SCAN=1 \
  --setenv SPARK_TP4_SPILL_PEER_RAM=1 --setenv SPARK_TP4_SPILL_PEER_MIB=512 \
  --setenv SPARK_TP4_FUSED_AR_MHC=1 --setenv SPARK_TP4_FUSED_AR_MHC_WIDE=0 --setenv SPARK_TP4_KV_L2_PREFETCH=1 \
  --setenv SPARK_TP4_PD_POLICY_FILE=${SPARK_TP4_PD_POLICY_FILE} --setenv SPARK_TP4_PF_YIELD_CHUNK=${SPARK_TP4_PF_YIELD_CHUNK:-16384} --setenv SPARK_TP4_PF_YIELD_STEPS=${SPARK_TP4_PF_YIELD_STEPS:-2} --setenv SPARK_TP4_PF_YIELD_ADMIT_MAX_TOK=${SPARK_TP4_PF_YIELD_ADMIT_MAX_TOK:-4096} --setenv SPARK_TP4_CANCEL_KEEP_MIN_TOK=${SPARK_TP4_CANCEL_KEEP_MIN_TOK} \
  --setenv SPARK_TP4_BATCH_PREFILL=4096,2 --setenv SPARK_TP4_BATCH_PREFILL_MAXLEN=4096 --setenv SPARK_TP4_BATCH_PREFILL_WAIT_MS=6,4,20 --setenv SPARK_TP4_BATCH_PREFILL_MINTOK=128 \
  --setenv SPARK_TP4_DRAFT1=4 --setenv SPARK_TP4_WIDE=${SPARK_TP4_WIDE:-896} --setenv SPARK_TP4_WIDE_S=6 --setenv SPARK_TP4_WIDE_THRESH=0.10 \
  --setenv SPARK_TP4_WIDE_ROWS_MAXR=64 --setenv SPARK_TP4_WIDE_ROWS_BITS=79 --setenv SPARK_TP4_PF_FP8_BM32_MAXM=64 \
  --setenv SPARK_TP4_WIDE_MOE_BM=auto --setenv SPARK_TP4_WIDE_SH=1 --setenv SPARK_TP4_WIDE_AR=2 --setenv SPARK_TP4_WIDE_PINGPONG=0 \
  --setenv SPARK_TP4_WIDE_PIPE=4 --setenv SPARK_TP4_WIDE_ATTN_PIPE=2 --setenv SPARK_TP4_WIDE_PIPE_BLOCKS=12 --setenv SPARK_TP4_WIDE_PIPE_MIN=64 --setenv SPARK_TP4_WIDE_ATTN_PIPE_MIN=64 \
  --setenv SPARK_TP4_DRAFT_FP4=127 --draft-head4 --draft-markov8 --setenv SPARK_TP4_HEAD4_C1=1 --setenv SPARK_TP4_DRAFT_HEAD4_K128=1 --setenv SPARK_TP4_DRAFT_ASYNC_MH=1 \
  --setenv SPARK_TP4_CF_MLP=${CF_MLP_PATH} --setenv SPARK_TP4_CF_ALPHA=1.0 --setenv SPARK_TP4_CF_MLP_BATCH=1 \
  --setenv SPARK_TP4_GCOUPLE_CF=0.835,-0.044 --setenv SPARK_TP4_GCOUPLE_CFB=1.0,0.0 --setenv SPARK_TP4_CF_TAIL=0.355,0.473 \
  --setenv SPARK_TP4_CERT=2 --setenv SPARK_TP4_WIDE_CERT=1 --setenv SPARK_TP4_HEADG=2 --setenv SPARK_TP4_HEAD_GEMM=1 \
  --setenv SPARK_TP4_GSAMPLE=1 --setenv SPARK_TP4_GCOUPLE=0.8 --setenv SPARK_TP4_GATE_SEP=1 \
  --setenv SPARK_TP4_DRAFT_MAX=7 --setenv SPARK_TP4_DRAFT_MAXB=7 --setenv SPARK_TP4_DRAFT_WIDE_ND=8:5,176:4,224:3 --setenv SPARK_TP4_DRAFT_DYN=2 \
  --spec-gate ratio --spec-row-ms 17.50,20.30,23.20,25.90,28.40,30.80,33.20,36.20 \
  --setenv SPARK_TP4_WIDE_COST=19.0,2.53,68.4,0.483,320,0.205,0.030 \
  --setenv SPARK_TP4_THINK_EXACT=7 --setenv SPARK_TP4_DSML_EXACT=1 --setenv SPARK_TP4_THINK_EXACT_WIDE_MAXR=0 --setenv SPARK_TP4_REUSE_EXACT=1 \
  --setenv SPARK_TP4_EXACT_SOLO=136 --setenv SPARK_TP4_NORM_EXACT=1 --setenv SPARK_TP4_WIDE_EXACT=95 --setenv SPARK_TP4_WIDE_EXACT_MT=2 \
  --setenv SPARK_TP4_COPY=1 --setenv SPARK_TP4_COPY_SELF=1 --setenv SPARK_TP4_COPY_SAM=1 --setenv SPARK_TP4_COPY_ROWS=64 --setenv SPARK_TP4_COPY_SHARED=160 --setenv SPARK_TP4_COPY_N0=31 --setenv SPARK_TP4_COPY_RESET=1 --setenv SPARK_TP4_COPY_MODE=1 --setenv SPARK_TP4_COPY_MATCH=6 --setenv SPARK_TP4_COPY_ENTER=10 --setenv SPARK_TP4_COPY_SW=1 --setenv SPARK_TP4_COPY_DELTA=1 --setenv SPARK_TP4_COPY_SHARED_MATCH=5 --setenv SPARK_TP4_COPY_SHARED_MODE=0 --setenv SPARK_TP4_COPY_SHARED_N0=16 \
  --setenv SPARK_TP4_DEC_FP4=0 --setenv SPARK_TP4_DEC_FP4_SKIP=0 --setenv SPARK_TP4_DEC_GATE=0 --setenv SPARK_TP4_WIDE_FP4=0 \
  --setenv SPARK_TP4_FP4_MSE=0 --setenv SPARK_TP4_DEC_HADAMARD=0 --setenv SPARK_TP4_FP8X=1 --setenv SPARK_TP4_GATE_BF16X=1 --setenv SPARK_TP4_L2_PIN=0 \
  --setenv SPARK_TP4_PF_DENSE_FP4=0 --setenv SPARK_TP4_PF_MOE_FP4=0 --setenv SPARK_TP4_PF_DOWN_REG_FP8=0 \
  --setenv SPARK_TP4_PF_MOE_AT_BF16=0 --setenv SPARK_TP4_PF_MOE_BF16RS=0 --setenv SPARK_TP4_WIDE_BF16RS=0 --setenv SPARK_TP4_WIDE_WOA_FP8=0 \
  --setenv SPARK_TP4_ECOSPEC=0 --setenv SPARK_TP4_OEA_CONF_EXACT=0 --setenv SPARK_TP4_STRUCT_EXACT=0 \
  ${EXTRA_ENGINE_ARGS:-}"

export SPARK_TP4_FRONT_ARGS="--tokenizer ${CKPT}/tokenizer.json \
  --encoding ${SPARK_TP4_ENCODING} \
  --max-tokens ${MAX_TOKENS} \
  --model-name ${MODEL_NAME} \
  --max-body-mb 128 --prediction ${VISION_ARGS}"

cd "$WORK_DIR"
exec "$SERVICE_SH" "$ACTION"
