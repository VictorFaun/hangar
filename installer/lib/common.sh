#!/usr/bin/env bash
# Utilidades comunes del instalador.
# shellcheck shell=bash

DRY_RUN=${DRY_RUN:-0}
CHANGED=0

# Usuarios del sistema de hangar, con prefijo para no chocar con cuentas existentes (D-101).
# shellcheck disable=SC2034  # se usan en los scripts que cargan common.sh
APPS_USER=hangar-apps
# shellcheck disable=SC2034
DEPLOY_USER=hangar-deploy
# shellcheck disable=SC2034
PANEL_USER=hangar-panel

# Anota que la ejecución cambió algo (install.sh lo informa al final).
# shellcheck disable=SC2034  # CHANGED la lee install.sh
mark_changed() { CHANGED=1; }

step() { printf '\n==> %s\n' "$*"; }
log() { printf '    %s\n' "$*"; }
warn() { printf 'aviso: %s\n' "$*" >&2; }
die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

# Ejecuta un comando que cambia algo. Con --dry-run solo lo muestra.
run() {
  if [[ $DRY_RUN == 1 ]]; then
    printf '    [dry-run] %s\n' "$(printf '%q ' "$@")"
    return 0
  fi
  "$@"
}

# Ejecuta un comando como el usuario de las apps, desde una carpeta que puede leer.
as_apps() {
  # shellcheck disable=SC2016  # $@ se expande dentro de bash -c
  run bash -c 'u=$1; shift; cd / && exec runuser -u "$u" -- "$@"' _ "$APPS_USER" "$@"
}

# write_file <ruta> <modo> <dueño:grupo>  (contenido por stdin)
# Escribe solo si cambia. Con --dry-run muestra el diff.
write_file() {
  local path=$1 mode=$2 owner=$3 tmp
  tmp=$(mktemp)
  cat >"$tmp"
  if [[ -f $path ]] && cmp -s "$tmp" "$path"; then
    rm -f "$tmp"
    if [[ $DRY_RUN != 1 ]]; then
      chmod "$mode" "$path"
      chown "$owner" "$path"
    fi
    return 0
  fi
  mark_changed
  if [[ $DRY_RUN == 1 ]]; then
    printf '    [dry-run] escribir %s\n' "$path"
    diff -u "$path" "$tmp" 2>/dev/null | sed 's/^/      /' || true
    rm -f "$tmp"
    return 0
  fi
  install -D -m "$mode" -o "${owner%%:*}" -g "${owner##*:}" "$tmp" "$path"
  rm -f "$tmp"
  log "escrito $path"
}

# ensure_dir <ruta> <modo> <dueño:grupo>
ensure_dir() {
  local path=$1 mode=$2 owner=$3
  if [[ ! -d $path ]]; then
    mark_changed
    run install -d -m "$mode" -o "${owner%%:*}" -g "${owner##*:}" "$path"
    return 0
  fi
  if [[ $DRY_RUN != 1 ]]; then
    chmod "$mode" "$path"
    chown "$owner" "$path"
  fi
}

pkg_installed() {
  dpkg-query -W -f='${Status}' "$1" 2>/dev/null | grep -q 'install ok installed'
}

# Variables de apt que evitan preguntas y que needrestart reinicie servicios por su cuenta.
apt_env() {
  export DEBIAN_FRONTEND=noninteractive
  export NEEDRESTART_MODE=l
  export NEEDRESTART_SUSPEND=1
}

APT_UPDATED=0
apt_update_once() {
  if [[ $APT_UPDATED == 0 ]]; then
    apt_env
    run apt-get -o DPkg::Lock::Timeout=600 update -q
    APT_UPDATED=1
  fi
}

# ensure_packages <paquete...>: instala solo los que faltan.
ensure_packages() {
  local missing=() p
  for p in "$@"; do
    pkg_installed "$p" || missing+=("$p")
  done
  if ((${#missing[@]} > 0)); then
    apt_update_once
    log "instalando: ${missing[*]}"
    run apt-get -o DPkg::Lock::Timeout=600 install -y -q --no-install-recommends "${missing[@]}"
    mark_changed
  fi
}

# ensure_command <comando> <paquete>: instala el paquete si el comando no existe.
# Sirve para no reemplazar una instalación existente (por ejemplo MariaDB en vez de MySQL).
ensure_command() {
  local cmd=$1 pkg=$2
  if ! command -v "$cmd" >/dev/null 2>&1; then
    ensure_packages "$pkg"
  fi
}

# Hora actual para nombres de respaldo.
timestamp() { date -u +%Y%m%d-%H%M%S; }
