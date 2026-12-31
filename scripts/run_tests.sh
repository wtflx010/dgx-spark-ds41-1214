#!/usr/bin/env bash
set -euo pipefail

# Unit tests for the frontend plus an optional live API smoke test against a running cluster.
# Usage:
#   ./scripts/run_tests.sh [http://127.0.0.1:8888]

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LIVE_URL="${1:-${SPARK_TP4_URL:-}}"
KEY_FILE="${SPARK_TP4_KEY_FILE:-$HOME/spark_tp4/api-key}"

echo "=== [1/2] Running Rust frontend unit tests ==="
if command -v cargo >/dev/null 2>&1; then
  (cd "$ROOT/frontend" && cargo test --release)
elif [ -x "$HOME/.cargo/bin/cargo" ]; then
  (cd "$ROOT/frontend" && "$HOME/.cargo/bin/cargo" test --release)
else
  echo "  [SKIP] cargo not installed on this host"
fi

if [ -n "$LIVE_URL" ]; then
  echo "=== [2/2] Running live API smoke test against $LIVE_URL ==="
  python3 "$ROOT/tools/api_smoke_test.py" "$LIVE_URL" --key-file "$KEY_FILE"
else
  echo "=== [2/2] Live smoke test skipped (pass a URL or set SPARK_TP4_URL) ==="
fi

echo "=== ALL REQUESTED TEST SUITES PASSED ==="
