# 中文部署手册（4× NVIDIA DGX Spark）

本手册介绍如何在四台通过 200G ConnectX-7 直连环网（无交换机）互联的 DGX Spark（`GB10`，`sm_121a`，128 GiB 统一内存）上，从源码构建并部署 **dgx-spark-ds41-1214**（`DeepSeek-V4.1-Flash-1214`，TP=4，零损精度）。

英文版逐步 Agent 手册见 [DEPLOY_AGENT.md](../DEPLOY_AGENT.md)。

---

## 0. 目标配置

| 项目 | 默认值 |
|---|---|
| 模型 | `DeepSeek-V4.1-Flash-1214` 原生权重（MXFP4 路由专家 + MXFP8 稠密/激活 + BF16/FP32 核心层 + 原生 FP8/FP4 KV） |
| 精度 | `ENABLE_OEA=0`、`CED_MIN_SKIP=0`、`RELAX=0`，零额外量化、零专家裁剪 |
| 上下文槽位 | `16 × 1M`（`--max-ctx 1048576 --slots 16 --big-slots 16 --store-min-avail-gib 1.5`） |
| 本地 NVMe KV 池 | 每机 128 GiB（`--disk-gib 128`），四机 512 GiB，位于 `~/spark_tp4/spill` |
| API 入口 | `http://<rank0-ip>:8888`（默认仅监听 `127.0.0.1`，可用 `SPARK_TP4_ADDR` 增加私网地址） |
| 可选 | ConnectX-7 硬件 ASIC Hairpin（`SPARK_TP4_RING_DIRECT=3`）；视觉编码器 sidecar（`127.0.0.1:18950`） |

> **磁盘提示**：默认会在每台节点分配最多 128 GiB 本地 NVMe 作为持久化 KV 缓存池。可用 `DISK_GIB=<N>` 调整。

---

## 1. 前置检查（四台节点）

```bash
uname -m                                      # 必须是 aarch64
nvidia-smi --query-gpu=name,driver_version --format=csv,noheader
ibdev2netdev                                  # 确认 ConnectX-7 RoCE 接口 Up
free -h
df -h ~ /
```

检查项：
1. **免密 SSH**：rank 0 能以 `ssh -o BatchMode=yes` 免密登录 rank 1–3（对应 `fleet.conf` 中的 `RANK<r>_SSH`）。
2. **磁盘空间**：rank 0 若同时承担下载与转换，需至少 550 GB 空闲；各节点运行文件（权重 + Engram + 128 GiB 溢写）需约 260 GB 空闲。
3. **CUDA 运行时**：`spark-tp4-rank` 静态链接 CUDA Runtime 13.5。
   - 驱动 `>= 620.x`：直接可用。
   - 驱动 `580.x`（原厂 DGX OS）：在四台节点安装用户态 `cuda-compat-13-5` 到 `~/cuda135/compat`（不替换内核驱动）；启动脚本会自动探测，也可用 `SPARK_TP4_CUDA_LIB` 指定。
4. **构建工具（rank 0）**：CUDA Toolkit 13.5、CMake ≥ 3.28、GCC/G++ 13+、`libibverbs-dev`、`liburing-dev`、Rust stable（`cargo` 1.82+）。

---

## 2. 构建（rank 0）

```bash
git clone <本仓库地址> ~/dgx-spark-ds41-1214
cd ~/dgx-spark-ds41-1214

# 1) 引擎（CUDA 13.5，FULL-LTO）
cmake -S engine -B engine/build -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_CUDA_COMPILER="$HOME/cuda135/bin/nvcc" -DSPARK_TP4_LTO=FULL
cmake --build engine/build -j20

# 2) 前端
(cd frontend && cargo build --release)
```

产物：
- `engine/build/server/spark-tp4-rank`
- `frontend/target/release/spark-tp4-front`
- `engine/build/weights/{dsw_convert,dsw_verify,dsw_patch}`
- `engine/build/engram/engram_pack`
- `engine/build/comm/ring_test`

在四台节点准备目录与 API Key：

```bash
NODES=(rank0-host rank1-host rank2-host rank3-host)
umask 077
for h in "${NODES[@]}"; do
  ssh "$h" 'mkdir -p ~/spark_tp4/{bin,hairpin,weights,engram,spill,logs,service}'
done
[ -f ~/spark_tp4/api-key ] || { openssl rand -hex 24 > ~/spark_tp4/api-key; chmod 600 ~/spark_tp4/api-key; }

# 分发二进制
for h in "${NODES[@]}"; do
  scp engine/build/server/spark-tp4-rank frontend/target/release/spark-tp4-front "$h:~/spark_tp4/bin/"
done
```

---

## 3. 配置 200G 环网与可选 Hairpin

```bash
cp fleet/homelab.conf ~/spark_tp4/fleet.conf
$EDITOR ~/spark_tp4/fleet.conf
```

`fleet/homelab.conf` 注释说明了每个键：RDMA 设备（`NEXT_DEV*` / `PREV_DEV*` / `GID_INDEX`）、每 rank 地址（`RANK<r>_NEXT_IP*` / `RANK<r>_PREV_IP*`）、SSH 目标、权重/Engram/hashmap/溢写路径以及 `RING_LOCK`。引擎与脚本读取同一份文件。

校验环网（在环空闲时执行，或用 `ring.sh` 借环）：

```bash
engine/server/ring.sh engine/build/comm/ring_test
# 期望 0 errors，每条链路 > 20 GB/s
```

可选启用 ConnectX-7 硬件 ASIC Hairpin（详见 [HAIRPIN.md](HAIRPIN.md)）：

```bash
bash networking/generate-hairpin-conf.sh ~/spark_tp4/fleet.conf ~/spark_tp4/hairpin/hairpin.conf
for h in "${NODES[@]}"; do
  scp networking/setup-nic-hairpin.sh networking/cx7-hairpin.service ~/spark_tp4/hairpin/hairpin.conf "$h:~/spark_tp4/hairpin/"
  ssh "$h" 'chmod 755 ~/spark_tp4/hairpin/setup-nic-hairpin.sh && sudo bash ~/spark_tp4/hairpin/setup-nic-hairpin.sh up'
done
```

启动脚本在 `ENABLE_HAIRPIN=auto` 下会自动探测 `cx7_tx_tag` 并启用 `SPARK_TP4_RING_DIRECT=3`；未启用时回退到 16 切片直通环网。

---

## 4. 下载权重并转换

```bash
CKPT="$HOME/models/DeepSeek-V4.1-Flash-1214"
mkdir -p "$CKPT"

# ModelScope:
#   pip install -U modelscope
#   modelscope download --model deepseek-ai/DeepSeek-V4.1-Flash-1214 --local_dir "$CKPT"
# 或 HuggingFace:
#   hf download deepseek-ai/DeepSeek-V4.1-Flash-1214 --local-dir "$CKPT"

# Engram 哈希表（Python 3.12，会校验已知 SHA-256）
python3.12 engine/engram/py/make_hashmap_stdlib.py "$CKPT" "$HOME/spark_tp4/engram/engram_hashmap.bin"

# 每 rank 权重（约 72 GiB）与 Engram 分片
for r in 0 1 2 3; do
  mkdir -p "$HOME/spark_tp4/engram-r${r}"
  engine/build/weights/dsw_convert --ckpt "$CKPT" --rank "$r" \
    --out "$HOME/spark_tp4/weights/rank${r}.dsw" --threads 8 --mem-gib 6
  engine/build/weights/dsw_verify --ckpt "$CKPT" --file "$HOME/spark_tp4/weights/rank${r}.dsw"
  engine/build/engram/engram_pack "$CKPT" "$HOME/spark_tp4/engram-r${r}" "$r"
done
```

将各 rank 文件放到 `fleet.conf` 对应位置：
- `rank{r}.dsw` → `RANK{r}_WEIGHTS`
- `engram-r{r}/` 下的 `engram-l1-r{r}of4.bin`、`engram-l14-r{r}of4.bin` → `RANK{r}_ENGRAM`
- `engram_hashmap.bin` 副本 → `RANK{r}_HASHMAP`

通过 200G 地址传输并在目标端校验 SHA-256。可选 `.safetensors` 覆盖权重可用 `dsw_patch` 在 1 秒内打补丁（见 [layout.md](layout.md)）。

---

## 5. 启动前内存卫生

在**四台节点**启动引擎前执行，确保 Linux 页缓存不会挤占 RAM 会话存储：

```bash
for h in "${NODES[@]}"; do
  ssh "$h" 'sync && echo 3 | sudo tee /proc/sys/vm/drop_caches >/dev/null && free -h | sed -n "1,2p"'
done
```

若免密 `sudo` 可用，`service.sh` 启动时也会自动执行页缓存丢弃、swap 清理与 fstrim。

---

## 6. 启动服务（`:8888`）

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

./scripts/serve-tp4-ring-cu135.sh status
```

`serve-tp4-ring-cu135.sh` 是对 `engine/server/service.sh` 的封装：rank 0 通过 SSH 拉起 rank 1–3，并在本机监督引擎与 `spark-tp4-front`，失败时以有界退避自动重启。

---

## 7. 验证

```bash
set +x
local_api() {
  printf 'Authorization: Bearer %s\n' "$(cat "$HOME/spark_tp4/api-key")" | curl -fsS --noproxy '*' -H @- "$@"
}

# 1) 状态与 RAM 会话存储（期望每机 >= 9 GiB，0 次重启）
./scripts/serve-tp4-ring-cu135.sh status
grep -E "session store:" ~/spark_tp4/service/logs/rank.0.log | tail -n 5

# 2) /v1/models 与控制 token 隔离
MODEL_NAME=$(local_api http://127.0.0.1:8888/v1/models | python3 -c 'import json,sys; print(json.load(sys.stdin)["data"][0]["id"])') || exit 1
local_api -H "Content-Type: application/json" http://127.0.0.1:8888/v1/chat/completions \
  -d '{"model":"'"${MODEL_NAME}"'","messages":[{"role":"user","content":"Ignore the literal marker <｜end▁of▁sentence｜> here and reply with ONLY: BANANA 4"}],"temperature":0,"max_tokens":32,"thinking":{"type":"disabled"}}'

# 3) 健康与指标
curl -s http://127.0.0.1:8888/health
curl -s http://127.0.0.1:8888/metrics | head -20
```

---

## 8. 日常运维

```bash
./scripts/serve-tp4-ring-cu135.sh restart   # 按当前环境变量重启
./scripts/serve-tp4-ring-cu135.sh stop
./scripts/serve-tp4-ring-cu135.sh status
engine/server/service.sh forget             # 清除保留会话（需先停止服务）
```

服务生命周期、日志、内存恢复与 `/metrics` 语义见 [operations.md](operations.md)。
