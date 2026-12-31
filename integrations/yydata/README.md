# YYDATA 前端（spark-tp4 适配版）

本目录收录 YYDATA 的静态前端（`static/`）以及一个轻量适配器（`adapter.py`），用于把 YYDATA 的监控看板接到 spark-tp4 服务上。

- `static/`：YYDATA 浏览器端资源（HTML/CSS/JS、图标、vendor 库），已做脱敏处理。
- `adapter.py`：仅依赖 Python 3 标准库。它同时提供静态文件服务和 `/api/*` 接口：
  - 实时数据来自 spark-tp4 的 `/health`、`/metrics`（`spark_tp4:*` Prometheus 指标）：`/api/realtime/engine-status`、`/api/realtime/running-models`、`/api/realtime/engine-rate-history`。
  - 集群摘要与节点接口返回空数据占位；其余 YYDATA 平台接口（TTS、视频、存储、网关等）统一返回空占位 `{"data": [], "message": "", "code": "not_supported"}`，对应页面会显示为空/离线。

## 运行

```bash
python3 adapter.py --upstream http://127.0.0.1:8002 --port 8894
# 然后打开 http://127.0.0.1:8894/
```

可选参数：

```bash
# 可选参数
# --upstream             spark-tp4 前端地址，默认 http://127.0.0.1:8002
# --upstream-port        看板显示的引擎端口，默认 8002
# --engine-id            引擎标识，默认 spark-tp4
# --engine-name          引擎显示名，默认 "spark-tp4 v1.0.0 TP4"
# --model-name           模型显示名
# --api-key-file         可选：访问上游 /metrics 需要鉴权时使用
# --static               静态资源目录，默认 ./static
python3 adapter.py \
  --upstream http://127.0.0.1:8002 \
  --port 8894 \
  --api-key-file ~/spark_tp4/api-key
```

`ADAPTER_VERBOSE=1` 可打开访问日志。

## 脱敏说明

仓库内不包含任何真实环境数据：

- 无 API key / token / 密码 / 数据库 / 日志；上游密钥通过 `--api-key-file` 在运行时传入。
- 无真实内网 IP、Tailscale 域名或主机名；示例统一使用 `127.0.0.1` / `192.0.2.x` / `example.com`。
- 示例路径统一为 `<your-user>`、`/path/to/...` 等占位符。
- 测试夹具中的密钥为 `sk-spark-test-key` 等假值。

## 说明

YYDATA 原生后端（`smallmodels-rust`）提供了节点管理、TTS、视频、存储清理、网关等大量接口；本适配器只覆盖 spark-tp4 监控看板所需的最小集合，其余页面保留原样但无数据。
