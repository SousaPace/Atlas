#!/usr/bin/env bash
# ATLAS — instalar o actualizar producción desde GitHub.
#
#   scripts/prod/deploy.sh             actualizar: baja la rama, instala, migra, compila y reinicia
#   scripts/prod/deploy.sh --install   primera vez: además registra el servicio systemd "atlas"
#   scripts/prod/deploy.sh --no-pull   compilar y reiniciar lo que ya está en la carpeta
#
# Variables: ATLAS_BRANCH (main), PORT (3001).
# Mientras compila, el servidor sigue atendiendo con la versión anterior: hay dos carpetas de
# compilación (.next-a / .next-b) y .next-slot dice cuál sirve. Solo el reinicio final deja unos
# segundos sin servicio. Si la compilación falla, la versión anterior sigue arriba.
set -euo pipefail

main() {
  local install=0 pull=1
  for arg in "$@"; do
    case "$arg" in
      --install) install=1 ;;
      --no-pull) pull=0 ;;
      -h | --help)
        sed -n '2,12p' "$0"
        exit 0
        ;;
      *)
        echo "Opción desconocida: $arg" >&2
        exit 2
        ;;
    esac
  done

  cd "$(dirname "$0")/../.."
  local dir=$PWD branch=${ATLAS_BRANCH:-main} port=${PORT:-3001}
  step() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }

  [[ -f .env ]] || {
    echo "Falta .env (copia .env.example y llénalo; ver README → Producción)." >&2
    exit 1
  }

  if ((pull)); then
    step "Bajando $branch de GitHub"
    if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
      echo "Hay cambios locales en $dir: producción solo se actualiza desde GitHub." >&2
      git status --short --untracked-files=no >&2
      exit 1
    fi
    git fetch origin "$branch"
    git checkout -q "$branch"
    git merge --ff-only "origin/$branch"
  fi
  echo "Versión: $(git log -1 --format='%h %ad %s' --date=format:'%Y-%m-%d %H:%M')"

  step "Dependencias"
  pnpm install --frozen-lockfile
  # Always: pnpm skips postinstall when dependencies did not change, but the schema may have.
  pnpm exec prisma generate

  # Antes de compilar: el código nuevo nunca corre sin sus migraciones.
  step "Migraciones de la base"
  pnpm db:deploy

  local current next
  current=$(cat .next-slot 2>/dev/null || echo .next-b)
  next=$([[ "$current" == .next-a ]] && echo .next-b || echo .next-a)
  step "Compilando en $next (sigue sirviendo $current)"
  rm -rf "$next"
  NEXT_DIST_DIR=$next pnpm exec next build
  echo "$next" >.next-slot

  if ((install)); then
    step "Servicio systemd (usuario) atlas"
    mkdir -p "$HOME/.config/systemd/user" logs
    cat >"$HOME/.config/systemd/user/atlas.service" <<UNIT
[Unit]
Description=ATLAS (next start, :$port) — se reinicia solo si se cae
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
WorkingDirectory=$dir
Environment=PORT=$port
Environment=PATH=$HOME/.local/bin:$HOME/.local/share/mise/shims:/usr/local/bin:/usr/bin:/bin
ExecStart=$dir/scripts/prod/start.sh
StandardOutput=append:$dir/logs/web.log
StandardError=append:$dir/logs/web.log
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
UNIT
    systemctl --user daemon-reload
    systemctl --user enable atlas.service
    # Sin linger el servicio muere al cerrar la sesión.
    loginctl enable-linger "$USER" 2>/dev/null || echo "Ojo: no se pudo activar linger (loginctl enable-linger $USER)."
  fi

  step "Reiniciando atlas"
  systemctl --user restart atlas.service
  local code=000
  for _ in $(seq 60); do
    code=$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$port/login" || true)
    [[ "$code" == 200 ]] && break
    sleep 2
  done
  if [[ "$code" != 200 ]]; then
    echo "Atlas no responde en :$port (HTTP $code). Revisa logs/web.log." >&2
    exit 1
  fi
  rm -rf "$current"
  echo "Atlas arriba en :$port con $next."
}

# Todo dentro de main: bash lee la función completa antes de correrla, así un git pull que cambie
# este archivo no rompe la ejecución en curso.
main "$@"
