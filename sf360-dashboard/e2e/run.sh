#!/usr/bin/env bash
# Local end-to-end test. Nothing here touches a real Firebase project, Cloudflare account or Shadowfax:
# Firebase Auth emulator ("demo-sf360"), the Worker on wrangler dev with a local D1, and e2e/mock-shadowfax.mjs.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
STATE="$ROOT/e2e/.state"
cleanup() {
  # wrangler starts workerd as a child process; stop the whole lot so the ports are free next time.
  pkill -f "mock-shadowfax.mjs" 2>/dev/null || true
  pkill -f "wrangler dev --local --port 8787" 2>/dev/null || true
  pkill -f "workerd serve" 2>/dev/null || true
  pkill -f "vite preview --outDir dist-e2e" 2>/dev/null || true
}
cleanup
rm -rf "$STATE" && mkdir -p "$STATE"

# Worker settings for local runs only (git-ignored). LOCAL_DEV accepts Auth-emulator tokens and the fake Shadowfax.
cat > worker/.dev.vars <<VARS
SHADOWFAX_API_TOKEN=test-token
SF_WEBHOOK_KEY=test-webhook-key
ALLOWED_EMAILS=owner@example.com
FIREBASE_PROJECT_ID=demo-sf360
ALLOWED_ORIGINS=http://127.0.0.1:4173
LOCAL_DEV=true
MOCK_SHADOWFAX_URL=http://127.0.0.1:4010
VARS
(cd worker && CI=1 npx wrangler d1 migrations apply sf360 --local --persist-to "$STATE" >/dev/null)

VITE_USE_EMULATORS=true VITE_API_BASE=http://127.0.0.1:8787 VITE_FIREBASE_API_KEY=fake-api-key VITE_FIREBASE_PROJECT_ID=demo-sf360 \
  VITE_FIREBASE_AUTH_DOMAIN=demo-sf360.firebaseapp.com VITE_FIREBASE_APP_ID=1:1:web:1 \
  npx --prefix web vite build web --outDir dist-e2e --emptyOutDir >/dev/null

node e2e/mock-shadowfax.mjs > "$STATE/mock.log" 2>&1 &
MOCK_PID=$!
(cd worker && npx wrangler dev --local --port 8787 --ip 127.0.0.1 --persist-to "$STATE" --test-scheduled) > "$STATE/worker.log" 2>&1 &
WORKER_PID=$!
(cd web && npx vite preview --outDir dist-e2e --port 4173 --strictPort --host 127.0.0.1) > "$STATE/preview.log" 2>&1 &
PREVIEW_PID=$!
trap 'kill $MOCK_PID $WORKER_PID $PREVIEW_PID 2>/dev/null || true; cleanup' EXIT

for i in $(seq 1 60); do curl -sf http://127.0.0.1:8787/healthz >/dev/null && break; sleep 1; done
curl -sf http://127.0.0.1:8787/healthz >/dev/null || { echo "Worker did not start:"; tail -30 "$STATE/worker.log"; exit 1; }

npx --prefix e2e firebase emulators:exec --project demo-sf360 --only auth "node e2e/flow.mjs"
