#!/usr/bin/env bash
# ATLAS — development environment setup (Ubuntu / Debian / WSL2).
#
#   ./setup.sh               full setup
#   ./setup.sh --no-system   skip apt packages (already installed)
#   ./setup.sh --no-e2e      skip the Playwright browser
#   ./setup.sh --check       also run lint + typecheck + tests at the end
#
# Safe to run again: it never overwrites an existing .env and never drops a database.
# Creates simulated (MOCK) data only; the real catalog is imported separately (README).
set -euo pipefail

SYSTEM=1 E2E=1 CHECK=0
for arg in "$@"; do
  case "$arg" in
    --no-system) SYSTEM=0 ;;
    --no-e2e) E2E=0 ;;
    --check) CHECK=1 ;;
    -h | --help)
      sed -n '2,11p' "$0"
      exit 0
      ;;
    *)
      echo "Opción desconocida: $arg" >&2
      exit 2
      ;;
  esac
done

cd "$(dirname "$0")"
step() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m!! %s\033[0m\n' "$*"; }

DB_ROLE=trazabilidad
DATABASES=(trazabilidad trazabilidad_test trazabilidad_e2e)

if [[ "$PWD" == /mnt/* ]]; then
  warn "El repo está en el disco de Windows ($PWD): en WSL es lento y el servidor no recarga."
  warn "Recomendado: clonarlo dentro de Linux, p. ej. ~/works/Atlas."
fi

# ── 1. System packages ──────────────────────────────────────────────────────────
if ((SYSTEM)); then
  step "Paquetes del sistema (pide sudo)"
  sudo apt-get update -y
  sudo apt-get install -y curl git ca-certificates build-essential openssl postgresql postgresql-contrib
fi

# ── 2. Node (mise) + pnpm (corepack) ────────────────────────────────────────────
step "Node y pnpm"
if ! command -v mise >/dev/null 2>&1 && [[ ! -x "$HOME/.local/bin/mise" ]]; then
  curl -fsSL https://mise.run | sh
fi
MISE="$(command -v mise 2>/dev/null || echo "$HOME/.local/bin/mise")"
for rc in "$HOME/.bashrc" "$HOME/.zshrc"; do
  shell="$(basename "$rc" | tr -d '.' | sed 's/rc$//')"
  if [[ -f "$rc" ]] && ! grep -q "mise activate" "$rc"; then
    echo "eval \"\$($MISE activate $shell)\"" >>"$rc"
    echo "mise activado en $rc"
  fi
done
"$MISE" trust --yes . >/dev/null
"$MISE" install
eval "$("$MISE" env -s bash)"
corepack enable
corepack install # pnpm version from package.json "packageManager"
echo "node $(node -v) · pnpm $(pnpm -v)"

# ── 3. PostgreSQL ───────────────────────────────────────────────────────────────
step "PostgreSQL"
if command -v systemctl >/dev/null 2>&1 && [[ "$(systemctl is-system-running 2>/dev/null || true)" != offline ]]; then
  sudo systemctl enable --now postgresql >/dev/null 2>&1 || sudo service postgresql start
else
  sudo service postgresql start
fi
psql_admin() { (cd / && sudo -u postgres psql -v ON_ERROR_STOP=1 -tA "$@"); }

# ── 4. .env (never overwritten) ─────────────────────────────────────────────────
step ".env"
if [[ -f .env ]]; then
  echo ".env ya existe: se conserva."
else
  pw="$(openssl rand -base64 36 | tr '+/' '-_' | tr -d '=\n')"
  secret="$(openssl rand -base64 48 | tr '+/' '-_' | tr -d '=\n')"
  sed -e "s|CHANGE_ME@|${pw}@|g" -e "s|^SESSION_SECRET=.*|SESSION_SECRET=\"${secret}\"|" .env.example >.env
  chmod 600 .env
  echo ".env creado con contraseña y SESSION_SECRET aleatorios (DATA_MODE=MOCK)."
fi
DB_PASSWORD="$(grep -E '^DATABASE_URL=' .env | sed -E 's#.*://[^:]+:([^@]+)@.*#\1#')"
[[ -n "$DB_PASSWORD" && "$DB_PASSWORD" != CHANGE_ME ]] || {
  echo "No se encontró la contraseña en DATABASE_URL de .env" >&2
  exit 1
}

# ── 5. Role + databases (idempotent) ────────────────────────────────────────────
step "Rol y bases de datos"
if [[ "$(psql_admin -c "SELECT 1 FROM pg_roles WHERE rolname = '$DB_ROLE'")" != 1 ]]; then
  psql_admin -c "CREATE ROLE $DB_ROLE LOGIN CREATEDB PASSWORD '$DB_PASSWORD'" >/dev/null
  echo "rol $DB_ROLE creado"
else
  # Keep the role in sync with .env (dev machine).
  psql_admin -c "ALTER ROLE $DB_ROLE WITH LOGIN CREATEDB PASSWORD '$DB_PASSWORD'" >/dev/null
  echo "rol $DB_ROLE existente (contraseña sincronizada con .env)"
fi
for db in "${DATABASES[@]}"; do
  if [[ "$(psql_admin -c "SELECT 1 FROM pg_database WHERE datname = '$db'")" == 1 ]]; then
    echo "base $db existente"
  else
    psql_admin -c "CREATE DATABASE $db OWNER $DB_ROLE" >/dev/null
    echo "base $db creada"
  fi
done

# ── 6. Dependencies, migrations, simulated data ─────────────────────────────────
step "Dependencias"
pnpm install --frozen-lockfile

step "Migraciones"
pnpm db:deploy
pnpm db:test:deploy

step "Datos simulados (MOCK)"
if pnpm db:seed; then
  echo "seed cargado"
else
  warn "Seed omitido: la base ya tiene datos (usa 'pnpm db:reset' para recrearla; BORRA la base de desarrollo)."
fi

# ── 7. Browser for e2e tests ────────────────────────────────────────────────────
if ((E2E)); then
  step "Navegador para pruebas e2e (pide sudo para librerías)"
  pnpm exec playwright install --with-deps chromium
fi

# ── 8. Optional verification ────────────────────────────────────────────────────
if ((CHECK)); then
  step "Verificación (lint + tipos + pruebas)"
  pnpm check
fi

step "Listo"
echo "Arranca con:  pnpm dev   →  http://localhost:3000   (usuario admin / planta123)"
echo "Abre una terminal nueva (o 'source ~/.zshrc') para tener node/pnpm en el PATH."
