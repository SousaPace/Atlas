#!/usr/bin/env bash
# Lo arranca el servicio systemd "atlas" (scripts/prod/deploy.sh): sirve la última compilación.
set -euo pipefail
cd "$(dirname "$0")/../.."
export NODE_ENV=production
NEXT_DIST_DIR=$(cat .next-slot)
export NEXT_DIST_DIR
exec node_modules/.bin/next start -H 0.0.0.0 -p "${PORT:-3001}"
