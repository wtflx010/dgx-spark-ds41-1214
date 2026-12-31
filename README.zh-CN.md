**简体中文** · [English](README.md)

# dgx-spark-ds41-1214

[![License: MIT](https://img.shields.io/badge/license-MIT-22c55e.svg)](LICENSE)
[![CUDA 13.5 · sm_121a](https://img.shields.io/badge/CUDA-13.5%20%C2%B7%20sm__121a-76B900.svg)](#2-硬件与拓扑)
[![4× DGX Spark · GB10](https://img.shields.io/badge/4%C3%97%20DGX%20Spark-GB10-76B900.svg)](#2-硬件与拓扑)
[![GitHub stars](https://img.shields.io/github/stars/wtflx010/dgx-spark-ds41-1214?style=flat&label=stars&color=f59e0b)](https://github.com/wtflx010/dgx-spark-ds41-1214/stargazers)

**面向 4× NVIDIA DGX Spark（`GB10`，`sm_121a`）的零损、无交换机 200G 环网推理引擎与部署方案，完整支持 DeepSeek-V4.1-Flash-1214。**

> ⭐ **如果这个项目对你有帮助，欢迎给仓库点个 [Star](https://github.com/wtflx010/dgx-spark-ds41-1214/stargazers) —— 让更多 DGX Spark 用户看到它。**

这是一套可直接落地的完整方案：CUDA 13.5 C++20 的 TP=4 引擎（`spark-tp4-rank`）、Rust HTTP/SSE 前端与会话路由器（`spark-tp4-front`）、无交换机 200G ConnectX-7 RDMA 环网（可选硬件 ASIC Hairpin）、NVMe 持久化 KV/会话存储、多模态（图像/视频）输入、P/D 共存调度，以及带监督重启、健康检查与看门狗恢复的运维脚本。

![spark-tp4 演示：4 台 DGX Spark 解码扩展、冷预填充与参考数据](assets/zh/demo.gif)

![解码吞吐](assets/zh/chart-decode-scaling.png)

---

## 1. 项目简介

本仓库打包了在四台通过 200G ConnectX-7 直连环网（无交换机）互联的 DGX Spark 上运行 **DeepSeek-V4.1-Flash-1214** 所需的全部内容：

- **严格零损精度红线**：保留原生 `MXFP4` 路由专家、`MXFP8` 稠密权重/激活、`BF16/FP32` 核心层与原生 `FP8/FP4` KV Cache——不做额外量化、不裁剪专家、不做有损跳过（默认 `ENABLE_OEA=0`、`CED_MIN_SKIP=0`、`RELAX=0`，`T=0` 逐比特一致）。
- **原生 `sm_121a` PTX 算子**（CUDA 13.5，FULL-LTO）：W73 原地 MoE 打包、无分支 PTX `FP8H-P2144` 无损分面编码、无损 `BF16X` 路由门控、`WS128` TMA 预填充、MTP 投机 + 置信度 MLP、`CopySam` 草稿续推。
- **P/D 共存调度**：长预填充期间的有界投机让出突发、短请求中途插队、取消预填充时保留前缀。
- **内存优先设计**：LiveKv 惰性分配、权重分组释放、原始专家 scale 释放、KV 裁剪、Engram 热缓存裁剪——在 128 GiB 的 GB10 节点上把 head 节点可用内存从约 1.9 GiB 提升到约 23 GiB。
- **长上下文会话存储**：16 × 1M 槽位、压缩 KV 页、环/窗口快照、`io_uring` 零拷贝 NVMe 溢写（每机 128 GiB，四机 512 GiB）。
- **运维能力**：`service.sh` 监督器自动重启、看门狗 + `hang_diag` 阶段标记、内存看门狗、硬件/IRQ/频率调优脚本。
- **安全**：常量时间 API Key 校验、CSRF/Origin 校验、控制 token 隔离、请求体大小上限、防 SSRF 的视觉编码器抓取器。

---

## 2. 硬件与拓扑

| 项目 | 规格 |
|---|---|
| 节点 | 4 × NVIDIA DGX Spark（`GB10`，每机 128 GiB 统一内存） |
| GPU 架构 | `sm_121a`（CUDA 13.5，FULL-LTO） |
| 并行方式 | TP=4 |
| 互联 | 无交换机 200G ConnectX-7 环网（每机 2 个 RoCE 口，`SPARK_TP4_RING_DIRECT` 混合直连/中继） |
| 可选 | ConnectX-7 硬件 ASIC Hairpin 转发（`cx7-hairpin`） |
| 本地存储 | NVMe PCIe 5.0 ×4，每机 128 GiB KV 溢写池 |
| 槽位 | 16 × 1M 上下文（总计 16.78M 槽位容量） |

```
clients / agents
      │  HTTP + SSE
      ▼
 spark-tp4-front (Rust, axum/tokio)        ── API Key、会话表、前缀规划、
      │  UNIX socket engine.sock       OpenAI / Anthropic / Responses / SGLang 路由
      ▼
 spark-tp4-rank rank 0..3 (CUDA 13.5) ── 200G 无交换机 RDMA 环网、TP=4、
                                        W73/WS128/FP8H/BF16X 算子、
                                        LiveKv + 会话存储 + NVMe 溢写
```

---

## 3. 核心能力

### 3.1 零损算子
- 原地 W73 `16U4_ALIGN16B` MoE 打包（不占额外显存），流水化 W73 解码。
- 无分支 PTX `FP8H-P2144` 分面熵编码（0 比特误差）与无损 `BF16X` 路由门控。
- `WS128` TMA 预填充、`short_router 16×16`、`pre2` 双权重寄存器预取、`1214` 置信度 MLP。
- 默认 `ENABLE_OEA=0`、`CED_MIN_SKIP=0`、`RELAX=0`。

### 3.2 无交换机 200G 环网
- 双域 RoCE v2 环网，按操作混合直连/中继路由。
- 硬件 ASIC Hairpin 模式（`cx7-hairpin.service`，两跳 2.30 µs，约 196 Gb/s）。
- 有界中继缓冲、CQE 完成位图、水位门控、启动一致性校验、可选 `SCHED_FIFO` 守护。

### 3.3 P/D 共存（预填充与解码并行）
- **有界投机让出突发**：长预填充运行期间，解码流以有界突发继续推进（`SPARK_TP4_PF_YIELD_CHUNK`、`SPARK_TP4_PF_YIELD_STEPS`），并保持投机解码活跃。
- **预填充中途短请求准入**：短请求可在预填充分块之间被接纳（`SPARK_TP4_PF_YIELD_ADMIT_MAX_TOK=4096`），无需等待整个预填充结束。
- **取消预填充前缀保留**：大预填充被取消时保留已算前缀（`SPARK_TP4_CANCEL_KEEP_MIN_TOK=16384`），重试可热续。
- 实时 P/D 策略切换（`mode=auto|decode|prefill|custom`）。

### 3.4 内存优化（为什么 128 GiB 节点能同时装下 4×1M 上下文权重与 16 个槽位）

| 优化 | 作用 | 效果 |
|---|---|---|
| LiveKv 惰性分配 | KV 槽位按需映射，而非预分配全部 16 × 1M | head 节省约 10 GiB |
| 权重分组释放 | bind/gather 后释放分组权重 arena（`ffn.gate`、注意力切片、head） | 节省约 1.4 GiB |
| 原始专家 scale 释放 | 原始 FP32/FP8 专家 scale 被编码 scale 取代后释放原始表 | 每机节省约 4 GiB |
| `kv_trim` | 槽位清空时释放空闲 LiveKv 页 | 把长上下文 KV 页归还分配器 |
| Engram 按需增长/裁剪 | Engram 缓冲按需增长；热缓存页通过 `madvise(MADV_DONTNEED)` 归还 | 避免一次性缺页 |
| Headroom 守卫 + memwatch | 在 OOM 前裁剪页缓存/溢写预算；最后手段退出 | 保护节点不宕机 |

在参考四节点集群上实测：head 节点 `MemAvailable` 从 **约 1.9 GiB**（基线）提升到 **约 23 GiB**；worker 节点约 **26 GiB**。

### 3.5 长上下文会话
- 16 槽位 × 1,048,576 token。
- 每会话压缩 KV 页 + 环/窗口快照；跨轮精确前缀复用。
- 会话存储溢写到本地 NVMe（`--disk-gib 128`、`--keep-gib 12`），使用 `io_uring` 零拷贝读写。
- 计划内的 stop/restart 后可保留会话（`SPARK_TP4_KEEP_GIB`）。

### 3.6 多模态与视觉
- 通过可选视觉编码器 sidecar（`tools/vision/vision_encoder.py`）支持图像/视频输入。
- 稀疏图像前缀复用：相同图像片段复用编码器输出与引擎行。
- 限制行数/帧数，URL 抓取防 SSRF。

### 3.7 运维与可观测性
- `engine/server/service.sh start|stop|restart|status|forget` 监督器运行在 rank 0，失败时以有界退避重启各 rank 与前端。
- `--step-timeout` 看门狗与 `hang_diag`（阶段、参数、CUDA 查询状态、预填充卡住标记）。
- `memwatch` 低内存告警/退出；Prometheus `/metrics`；`/health`。
- GB10 调优助手：GPU 锁频（默认 3003 MHz）、IRQ 亲和（`0-4,10-14`）、启动前丢弃页缓存。

### 3.8 安全
- 常量时间 API Key 校验（`--api-key-file`，0600 权限，热加载）。
- 状态变更端点的 CSRF / Origin / `Sec-Fetch-Site` 校验。
- 提示词控制 token 隔离（`--encoding 1214`）：用户输入中的字面标记作为普通文本处理。
- 有界请求体（分块/无长度请求体 64 MiB 上限）、有界线程池队列。
- 视觉抓取器 DNS 固定并屏蔽内网地址段。

### 3.9 YYDATA 看板（推荐）

**YYDATA** 是我们日常真正使用的监控看板。它的前端静态资源（已脱敏）收录在 [`integrations/yydata/static/`](integrations/yydata/static/)，配合一个轻量 Python 适配器（`integrations/yydata/adapter.py`），从 spark-tp4 的 `/health`、`/metrics` 和 `/v1/models` 读取实时数据。页面支持中文/英文，展示运行中模型、预填充/生成速率、实时并发、累计 token、TTFT、前缀缓存命中率、KV 占用以及速率趋势。

![YYDATA 看板](assets/yydata/overview-zh.png)

```bash
python3 integrations/yydata/adapter.py --upstream http://127.0.0.1:8002 --port 8894
# 打开 http://127.0.0.1:8894/
```

参数说明与脱敏说明见 [`integrations/yydata/README.md`](integrations/yydata/README.md)。

### 3.10 自带 Web UI（仅测试/调试用）

仓库自带纯 C++20 实时看板（`spark-tp4-webui`），由 `engine/webui/` 构建，浏览器资源全部内嵌进二进制，不需要 Node.js 或额外 Web 服务器。它仅用于本地测试和调试，不作为生产监控看板。它直接从引擎读取实时数据（`/health`、`/v1/chat/completions`、`/metrics`），包含：

- **总览**：总处理 token、前缀缓存命中率、生成/预填充速率、运行与排队请求、槽位状态。
- **硬件**：GPU 统一内存占用、负载与温度曲线，以及槽位 / 精度 / 环网 / CUDA 信息。
- **日志与请求抓包**：实时引擎/前端日志跟踪与请求抓包，便于排查问题。
- **测速**：内置 decode / prefill 基准，可选择并发与提示词类型。
- **API 与密钥**：API key 查看/轮换、管理操作、P/D 调度模式。

![spark-tp4 webui 总览](assets/webui/dashboard.png)

| 硬件页 | 请求抓包页 |
|---|---|
| ![硬件](assets/webui/hardware.png) | ![请求抓包](assets/webui/capture.png) |

```bash
# 对接已运行引擎的独立预览（默认端口 8000）
spark-tp4-webui --port 8000 --upstream http://127.0.0.1:8888 --scrape-metrics
```

---

## 4. 基准数据（参考集群）

### 4.1 解码吞吐（`16×1M`，256 tok，`T=0`）

| 负载 | 1× | 2× | 4× | 8× | 16× |
|---|---:|---:|---:|---:|---:|
| Python 函数 | 184.4 | 216.8 | 227.0 | 382.5 | 527.6 |
| JSON | 174.2 | 210.4 | 275.1 | 578.3 | 922.1 |
| 从 1 数到 200 | 199.4 | 317.4 | 340.3 | 897.6 | 1,441.7 |
| 散文 | 99.0 | 142.5 | 184.4 | 271.6 | 384.1 |

### 4.2 冷预填充（`cached=0`，`CED_MIN_SKIP=0`）

| 输入 token | 首字耗时 | 吞吐 |
|---:|---:|---:|
| 4,108 | 0.320 s | 12,846.7 tok/s |
| 32,780 | 1.721 s | 19,043.6 tok/s |
| 131,083 | 6.706 s | 19,546.0 tok/s |
| 524,299 | 28.00 s | 18,724.9 tok/s |
| 983,051 | 55.10 s | 17,842.3 tok/s |

### 4.3 硬件效率与准确率

| 指标 | 实测结果 |
|---|---|
| 单机有效 DRAM 带宽（`FP8H-P2144` / `BF16X`） | 最高 314 GB/s，0 比特误差 |
| 200G 无交换机环网 | 196.0 Gb/s（98% 线速），2.30 µs ASIC Hairpin |
| 本地 NVMe（`io_uring`） | 单盘读 14.84 GB/s、写 13.08 GB/s |
| 准确率（`T=0`） | `8/8 T=0` 逐比特一致；HumanEval 157/164；MATH-500 476/500 |

逐轮数据见 [assets/benchmarks.json](assets/benchmarks.json) 与 [assets/numbers.json](assets/numbers.json)。复测方法见 [docs/GUIDE.md](docs/GUIDE.md#benchmark-records)。

---

## 5. 快速开始

### 5.1 从源码构建（rank 0）

前置依赖（aarch64，DGX OS / Ubuntu 24.04）：
- CUDA Toolkit 13.5（`nvcc` 目标 `sm_121a`）
- CMake ≥ 3.28、GCC/G++ 13+、`libibverbs-dev`、`liburing-dev`
- Rust stable（`cargo` 1.82+）

```bash
# 1. 引擎（FULL-LTO，TP=4）
cmake -S engine -B engine/build -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_CUDA_COMPILER="$HOME/cuda135/bin/nvcc" -DSPARK_TP4_LTO=FULL
cmake --build engine/build -j20

# 2. 前端（spark-tp4-front）
(cd frontend && cargo build --release)

# 3. Web UI / API 网关（spark-tp4-webui）——第 1 步构建引擎时也会一起编译
cmake -S engine/webui -B engine/webui/build -DCMAKE_BUILD_TYPE=Release
cmake --build engine/webui/build -j8
engine/webui/build/spark_tp4_webui_test
```

`web/` 下的浏览器资源由 `python3 tools/embed_web_assets.py` 内嵌进二进制；`shared/ui_contract.json` 是 C++ 与 JS 共用的契约源（`python3 tools/sync_ui_contract.py`）。修改 `web/` 或 `shared/ui_contract.json` 后需重新运行这两个脚本。

### 5.2 准备集群

```bash
# 1. 复制 fleet 模板并修改地址/设备/路径
cp fleet/homelab.conf ~/spark_tp4/fleet.conf
$EDITOR ~/spark_tp4/fleet.conf

# 2. 配置 rank 0 到 rank 1..3 的免密 SSH，然后校验 RDMA 链路
bash engine/server/ring.sh verify

# 3. 转换权重与 Engram 分片（见 docs/layout.md 与 docs/engram.md）
#    dsw_convert / dsw_verify / engram_pack
```

### 5.3 启动与检查

```bash
export SPARK_TP4_KEY_FILE="$HOME/spark_tp4/api-key"
[ -f "$SPARK_TP4_KEY_FILE" ] || { openssl rand -hex 24 > "$SPARK_TP4_KEY_FILE"; chmod 600 "$SPARK_TP4_KEY_FILE"; }

# 启动受监督服务（rank 0 负责拉起 rank 1-3）
engine/server/service.sh start
engine/server/service.sh status

# 冒烟测试
curl -s http://127.0.0.1:8888/health
curl -s http://127.0.0.1:8888/v1/models -H "Authorization: Bearer $(cat "$SPARK_TP4_KEY_FILE")"
```

完整部署流程：**[DEPLOY_AGENT.md](DEPLOY_AGENT.md)**（英文）· 中文部署手册：**[docs/DEPLOY.zh-CN.md](docs/DEPLOY.zh-CN.md)**。

---

## 6. 仓库结构

```
engine/            CUDA/C++20 TP=4 引擎
  kernels/         sm_121a PTX 算子（W73、WS128、FP8H、BF16X、注意力、MoE）
  model/           模型、预填充、状态、LiveKv、溢写
  server/          spark-tp4-rank serve 循环、cmd 协议、service.sh、启动脚本
  comm/            200G RDMA 环网 + fleet 配置
  engram/          Engram 哈希表与行存储
  weights/         权重加载器、转换工具
  webui/           C++20 Web UI、API 网关与遥测服务（spark-tp4-webui）
web/               内嵌进 spark-tp4-webui 的浏览器资源
shared/            C++ webui 与 web/ 共用的 UI contract（ui_contract.json）
frontend/          Rust HTTP/SSE 前端与会话路由器（spark-tp4-front）
ref/               参考模型/分词器代码
assets/            基准图表与数据
bench/             基准辅助工具
micro/             RDMA / 算子微基准
networking/        ConnectX-7 hairpin 配置与安装
tools/             基准、视觉编码器、权重工具
integrations/      可选集成（yydata/：脱敏后的 YYDATA 静态前端 + spark-tp4 适配器）
fleet/             fleet.conf 模板
docs/              架构、部署、协议、环网、视觉、Engram 等文档
scripts/           测试入口与启动 shim
```

---

## 7. 文档索引

| 文档 | 内容 |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 系统架构、内存管理、P/D 调度、会话存储、看门狗 |
| [DEPLOY_AGENT.md](DEPLOY_AGENT.md) | 四节点部署手册（英文） |
| [docs/DEPLOY.zh-CN.md](docs/DEPLOY.zh-CN.md) | 中文部署手册 |
| [docs/GUIDE.md](docs/GUIDE.md) | 客户端/Agent 接入、API、基准复测、安全、测试 |
| [docs/operations.md](docs/operations.md) | 日常运维：服务生命周期、日志、内存、恢复 |
| [docs/protocol.md](docs/protocol.md) | 前端 ↔ 引擎协议 |
| [docs/ring.md](docs/ring.md) | RDMA 环网设计与测量 |
| [docs/engram.md](docs/engram.md) | Engram 行存储 |
| [docs/layout.md](docs/layout.md) | 每 rank 权重文件格式 |
| [docs/ced.md](docs/ced.md) | 压缩上下文解码/预填充 |
| [docs/copy.md](docs/copy.md) | CopySam 投机草稿 |
| [docs/vision.md](docs/vision.md) | 视觉管线 |
| [docs/HAIRPIN.md](docs/HAIRPIN.md) | ConnectX-7 ASIC hairpin |
| [CHANGES.md](CHANGES.md) | 版本说明 |

---

## 8. 测试

```bash
# 前端单元测试
(cd frontend && cargo test --release)

# 针对运行中集群的 API 冒烟测试
python3 tools/api_smoke_test.py "http://127.0.0.1:8888" --key-file "$HOME/spark_tp4/api-key"
```

`scripts/run_tests.sh` 封装了两者（在线冒烟测试为可选项）。

---

## 9. 许可与第三方声明

本项目以 [MIT 许可](LICENSE) 发布。第三方组件及其许可见 [NOTICE](NOTICE)。本仓库不包含任何模型权重。

---

⭐ **觉得有用的话，欢迎给仓库点个 [Star](https://github.com/wtflx010/dgx-spark-ds41-1214/stargazers) —— 让更多 4× DGX Spark 用户看到它。**
