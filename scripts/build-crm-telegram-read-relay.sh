#!/usr/bin/env bash
# Build a relay-only portable directory. No production state or credentials are read.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
target="${1:?usage: build-crm-telegram-read-relay.sh NEW_OUTPUT_DIR}"
test ! -e "$target" || { echo "Output already exists; choose a new directory." >&2; exit 1; }
mkdir -p "$target"
target="$(cd "$target" && pwd)"
cd "$root"
./node_modules/.bin/esbuild scripts/serve-crm-telegram-read-relay.ts \
  --bundle --platform=node --target=node22 --format=cjs --packages=external \
  --outfile="$target/serve.cjs" --metafile="$target/build-metadata.json"
install -m 644 deploy/crm-telegram-read-relay/package.json deploy/crm-telegram-read-relay/package-lock.json "$target/"
git rev-parse HEAD > "$target/source-commit.txt"
(
  cd "$target"
  npm ci --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund
)
