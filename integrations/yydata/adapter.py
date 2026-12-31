#!/usr/bin/env python3
"""Minimal YYDATA-compatible adapter for spark-tp4.

Serves the YYDATA static dashboard (integrations/yydata/static) and implements the
handful of /api/realtime/* endpoints the status page needs by reading spark-tp4's
/health, /v1/models and Prometheus /metrics. Every other YYDATA API endpoint returns
an empty placeholder so the remaining pages render empty instead of erroring.

Usage:
  python3 adapter.py --upstream http://127.0.0.1:8002 --port 8894
  python3 adapter.py --upstream http://127.0.0.1:8002 --api-key-file ~/spark_tp4/api-key
"""
from __future__ import annotations

import argparse
import json
import os
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".txt": "text/plain; charset=utf-8",
    ".map": "application/json; charset=utf-8",
    ".wasm": "application/wasm",
}

HISTORY_SECONDS = 30 * 60
SAMPLE_INTERVAL = 2.0


class Config:
    upstream = "http://127.0.0.1:8002"
    port = 8002
    engine_id = "spark-tp4"
    engine_name = "spark-tp4 v1.0.0 TP4"
    model_name = "DeepSeek-V4.1-Flash (spark-tp4 v1.0.0 TP4)"
    api_key = ""
    static_dir = Path(__file__).resolve().parent / "static"


CFG = Config()
STATE_LOCK = threading.Lock()
STATE = {
    "metrics": {},
    "healthy": False,
    "history": [],
    "last_ok": 0.0,
}


def fetch(path: str, timeout: float = 3.0) -> tuple[int, bytes]:
    req = urllib.request.Request(CFG.upstream.rstrip("/") + path)
    if CFG.api_key:
        req.add_header("Authorization", "Bearer " + CFG.api_key)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read()
    except Exception:
        return 0, b""


def parse_metrics(text: str) -> dict[str, float]:
    out: dict[str, float] = {}
    for line in text.splitlines():
        if not line or line.startswith("#"):
            continue
        name, _, rest = line.partition(" ")
        if not name.startswith("spark_tp4:"):
            continue
        try:
            out[name] = float(rest.split()[0])
        except (ValueError, IndexError):
            continue
    return out


def sample_once() -> None:
    status, health_body = fetch("/health", timeout=2.0)
    healthy = status == 200 and health_body.strip()[:2] == b"ok"
    status_m, metrics_body = fetch("/metrics", timeout=3.0)
    metrics = parse_metrics(metrics_body.decode("utf-8", "ignore")) if status_m == 200 else {}
    with STATE_LOCK:
        STATE["healthy"] = healthy
        STATE["metrics"] = metrics
        if metrics:
            STATE["last_ok"] = time.time()
            now = int(time.time())
            history = STATE["history"]
            history.append({
                "ts": now,
                "prefill": metrics.get("spark_tp4:prefill_tokens_per_second", 0.0),
                "gen": metrics.get("spark_tp4:decode_tokens_per_second", 0.0),
            })
            cutoff = now - HISTORY_SECONDS
            while history and history[0]["ts"] < cutoff:
                history.pop(0)


def sampler() -> None:
    while True:
        try:
            sample_once()
        except Exception:
            pass
        time.sleep(SAMPLE_INTERVAL)


def ratio(num: float, den: float):
    return (num / den) if den else None


def engine_status() -> dict:
    with STATE_LOCK:
        m = dict(STATE["metrics"])
        healthy = bool(STATE["healthy"])
        history = list(STATE["history"])
    reachable = bool(m) or healthy
    ttft_sum = m.get("spark_tp4:time_to_first_token_seconds_sum", 0.0)
    ttft_cnt = m.get("spark_tp4:time_to_first_token_seconds_count", 0.0)
    pf_sum = m.get("spark_tp4:request_prefill_seconds_sum", 0.0)
    pf_cnt = m.get("spark_tp4:request_prefill_seconds_count", 0.0)
    lat_cnt = m.get("spark_tp4:request_latency_seconds_count", 0.0)
    prompt = m.get("spark_tp4:prompt_tokens_total", 0.0)
    gen = m.get("spark_tp4:generation_tokens_total", 0.0)
    hits = m.get("spark_tp4:prompt_cache_hits_total", 0.0)
    queries = m.get("spark_tp4:prompt_cache_queries_total", 0.0)
    host = urlparse(CFG.upstream).hostname or "127.0.0.1"
    return {
        "config_id": CFG.engine_id,
        "engine": CFG.engine_name,
        "engine_type": CFG.engine_id,
        "framework": CFG.engine_id,
        "name": CFG.model_name,
        "id": 1,
        "port": CFG.port,
        "engine_key": f"{host}:{CFG.port}",
        "healthy": healthy,
        "reachable": reachable,
        "source": "prometheus",
        "running_requests": int(m.get("spark_tp4:requests_running", 0)),
        "waiting_requests": int(m.get("spark_tp4:requests_waiting", 0)),
        "generation_tokens_running": int(m.get("spark_tp4:generation_tokens_running", 0)),
        "prompt_tokens": prompt,
        "completion_tokens": gen,
        "total_tokens": prompt + gen,
        "request_count": lat_cnt,
        "prefill_throughput": m.get("spark_tp4:prefill_tokens_per_second"),
        "gen_throughput": m.get("spark_tp4:decode_tokens_per_second"),
        "ttft_avg": ratio(ttft_sum, ttft_cnt),
        "ttft_p95": None,
        "prefill_avg": ratio(pf_sum, pf_cnt),
        "cache_hit_rate": ratio(hits, queries),
        "kv_pool_usage": None,
        "kv_cache_usage": None,
        "kv_cache_tokens": None,
        "history": history,
    }


def running_models() -> list[dict]:
    eng = engine_status()
    return [{
        "id": 1,
        "config_id": CFG.engine_id,
        "engine_id": 1,
        "engine": CFG.engine_name,
        "engine_type": CFG.engine_id,
        "framework": CFG.engine_id,
        "model": "llm",
        "model_id": CFG.model_name,
        "name": CFG.model_name,
        "status": "running" if eng["healthy"] else "stopped",
        "port": CFG.port,
        "mode": "cluster",
        "started_at": None,
        "cluster_access_url": CFG.upstream.rstrip("/") + "/",
        "vram_nodes": None,
        "vram_percent": None,
        "vram_total_mb": None,
        "vram_used_mb": None,
    }]


def rate_history() -> dict:
    eng = engine_status()
    return {"data": {"engines": [{
        "config_id": CFG.engine_id,
        "engine_key": eng["engine_key"],
        "history": eng["history"],
    }]}}


def cluster_summary() -> dict:
    return {"data": {
        "available": False,
        "online": 0,
        "total": 0,
        "online_rate": 0,
        "node_count": 0,
        "disabled": 0,
    }}


class Handler(BaseHTTPRequestHandler):
    server_version = "spark-tp4-yydata-adapter/1.0"

    def log_message(self, fmt, *args):
        if os.environ.get("ADAPTER_VERBOSE"):
            super().log_message(fmt, *args)

    def _json(self, obj, status: int = 200) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _static(self, path: str) -> None:
        rel = unquote(path.lstrip("/")) or "index.html"
        root = CFG.static_dir.resolve()
        target = (root / rel).resolve()
        if not str(target).startswith(str(root)) or not target.is_file():
            self.send_error(404)
            return
        data = target.read_bytes()
        ctype = MIME.get(target.suffix.lower(), "application/octet-stream")
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def _api(self, path: str) -> None:
        if path == "/api/realtime/engine-status":
            self._json({"data": {"count": 1, "engines": [engine_status()]}, "message": ""})
        elif path == "/api/realtime/running-models":
            self._json({"data": running_models(), "message": ""})
        elif path == "/api/realtime/engine-rate-history":
            self._json({**rate_history(), "message": ""})
        elif path == "/api/cluster/summary":
            self._json({**cluster_summary(), "message": ""})
        elif path == "/api/realtime/nodes":
            self._json({"data": [], "message": ""})
        elif path.startswith("/api/realtime/nodes/history"):
            self._json({"data": [], "message": ""})
        elif path == "/api/engine/status":
            self._json({"data": engine_status(), "message": ""})
        elif path == "/api/summary":
            self._json({"data": {}, "message": ""})
        elif path == "/api/services":
            self._json({"data": [], "message": ""})
        elif path == "/api/inference/models":
            self._json({"data": [], "message": ""})
        else:
            self._json({"data": [], "message": "", "code": "not_supported"})

    def do_GET(self):
        path = urlparse(self.path).path
        if path.startswith("/api/"):
            self._api(path)
        else:
            self._static(path)

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length:
            self.rfile.read(min(length, 1 << 20))
        self._json({"data": {}, "message": "", "code": "not_supported"})

    do_PUT = do_POST
    do_DELETE = do_POST
    do_PATCH = do_POST


def main() -> None:
    ap = argparse.ArgumentParser(description="YYDATA static adapter for spark-tp4")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8894)
    ap.add_argument("--upstream", default=CFG.upstream, help="spark-tp4 front base URL")
    ap.add_argument("--upstream-port", type=int, default=8002, help="spark-tp4 serving port (display)")
    ap.add_argument("--api-key-file", default="", help="file containing the spark-tp4 API key (optional)")
    ap.add_argument("--engine-id", default=CFG.engine_id)
    ap.add_argument("--engine-name", default=CFG.engine_name)
    ap.add_argument("--model-name", default=CFG.model_name)
    ap.add_argument("--static", default=str(CFG.static_dir))
    args = ap.parse_args()

    CFG.upstream = args.upstream
    CFG.port = args.upstream_port
    CFG.engine_id = args.engine_id
    CFG.engine_name = args.engine_name
    CFG.model_name = args.model_name
    CFG.static_dir = Path(args.static).expanduser()
    if args.api_key_file:
        try:
            CFG.api_key = Path(args.api_key_file).expanduser().read_text().strip()
        except OSError:
            CFG.api_key = ""

    sample_once()
    threading.Thread(target=sampler, daemon=True).start()
    httpd = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"[yydata-adapter] serving {CFG.static_dir} on http://{args.host}:{args.port} -> {CFG.upstream}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
