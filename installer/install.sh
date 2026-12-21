#!/usr/bin/env bash
# Instalador de hangar (plan 1.9, especificación 1 y 13).
#
#   sudo ./install.sh [--config server.yml]   instala o revisa hangar; no toca lo que ya hay en el servidor
#   sudo ./install.sh --upgrade [--no-activate]   nueva versión de hangar: solo agrega lo que falta
#
# Opciones: --dry-run (muestra qué haría), --config <archivo> (sin preguntas), -h/--help.
# Sirve igual en un servidor vacío o con otras apps (Nginx, MySQL, PM2): solo crea lo suyo (D-099).
# Es idempotente: correrlo dos veces no cambia nada la segunda vez. --fresh y --adopt se aceptan
# por compatibilidad y hacen lo mismo que sin opción.
set -Eeuo pipefail
umask 022

INSTALLER_DIR=$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)
PKG_ROOT=$(cd -P "$INSTALLER_DIR/.." && pwd)

# shellcheck source=lib/common.sh
source "$INSTALLER_DIR/lib/common.sh"
# shellcheck source=lib/preflight.sh
source "$INSTALLER_DIR/lib/preflight.sh"
# shellcheck source=lib/node.sh
source "$INSTALLER_DIR/lib/node.sh"
# shellcheck source=lib/packages.sh
source "$INSTALLER_DIR/lib/packages.sh"
# shellcheck source=lib/users.sh
source "$INSTALLER_DIR/lib/users.sh"
# shellcheck source=lib/dirs.sh
source "$INSTALLER_DIR/lib/dirs.sh"
# shellcheck source=lib/mysql.sh
source "$INSTALLER_DIR/lib/mysql.sh"
# shellcheck source=lib/pm2.sh
source "$INSTALLER_DIR/lib/pm2.sh"
# shellcheck source=lib/tool.sh
source "$INSTALLER_DIR/lib/tool.sh"
# shellcheck source=lib/keys.sh
source "$INSTALLER_DIR/lib/keys.sh"

MODE=""
CONFIG=""
ACTIVATE=1
SERVER_NAME=""
ADMIN_USER=""
SSH_PORT=22
TIMEZONE=""
MODULE_MYSQL=true
MYSQL_NEW=0
ADMIN_KEYS=()

usage() {
  sed -n '2,10p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

parse_args() {
  while (($# > 0)); do
    case $1 in
    --fresh | --adopt | --install)
      [[ $MODE != upgrade ]] || die "--upgrade no se combina con $1"
      MODE=install
      ;;
    --upgrade)
      [[ $MODE != install ]] || die "--upgrade no se combina con --fresh, --adopt o --install"
      MODE=upgrade
      ;;
    --config)
      [[ $# -ge 2 ]] || die "--config necesita un archivo"
      CONFIG=$2
      shift
      ;;
    --dry-run) DRY_RUN=1 ;;
    --no-activate) ACTIVATE=0 ;;
    -h | --help)
      usage
      exit 0
      ;;
    *) die "opción desconocida: $1 (usa --help)" ;;
    esac
    shift
  done
  [[ -n $MODE ]] || MODE=install
  if [[ -n $CONFIG ]]; then
    [[ -f $CONFIG ]] || die "no existe $CONFIG"
    CONFIG=$(cd -P "$(dirname "$CONFIG")" && pwd)/$(basename "$CONFIG")
  fi
}

package_version() {
  local f
  for f in "$PKG_ROOT/VERSION" "$PKG_ROOT/dist/VERSION"; do
    if [[ -f $f ]]; then
      tr -d '[:space:]' <"$f"
      return 0
    fi
  done
  die "no se encontró VERSION: compila con npm run build o usa un paquete de release"
}

package_js() {
  if [[ -f $PKG_ROOT/bin/hangar.js ]]; then printf '%s' "$PKG_ROOT/bin/hangar.js"; else printf '%s' "$PKG_ROOT/dist/hangar.js"; fi
}

# Ejecuta el hangar de este paquete con el runtime propio.
# Origen del paquete (github:owner/repo) según su archivo SOURCE; vacío si no lo trae.
package_source() {
  local line=""
  [[ -f $PKG_ROOT/SOURCE ]] && line=$(head -n 1 "$PKG_ROOT/SOURCE")
  [[ $line =~ ^github:[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] && printf '%s' "$line"
  return 0
}

pkg_hangar() {
  local js
  js=$(package_js)
  [[ -f $js ]] || die "no existe $js: compila con npm run build"
  if [[ -x $NODE_BIN ]] && "$NODE_BIN" -v >/dev/null 2>&1; then
    "$NODE_BIN" "$js" "$@"
  else
    die "no hay runtime de Node para ejecutar hangar"
  fi
}

ask() {
  local prompt=$1 default=${2:-} answer
  read -r -p "$prompt${default:+ [$default]}: " answer
  printf '%s' "${answer:-$default}"
}

interactive_config() {
  [[ -t 0 ]] || die "sin terminal: indica --config <server.yml>"
  local file name admin email tz repo
  file=$(mktemp)
  # Todo lo que se muestra va a stderr: la salida de esta función es solo la ruta del archivo.
  step "Datos del servidor" >&2
  name=$(ask "Nombre corto del servidor (por ejemplo hostinger1)")
  admin=$(ask "Usuario administrador" "admin")
  email=$(ask "Email para Let's Encrypt y alertas")
  # Let's Encrypt lo exige: se vuelve a preguntar en vez de fallar más adelante.
  while [[ ! $email =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]]; do
    warn "el email es obligatorio (lo usa Let's Encrypt para los certificados)"
    email=$(ask "Email para Let's Encrypt y alertas")
  done
  tz=$(ask "Zona horaria" "America/Santiago")
  # El origen de las actualizaciones viene en el paquete (SOURCE, D-106); solo se pregunta si falta.
  repo=$(package_source)
  repo=${repo#github:}
  if [[ -z $repo ]]; then
    repo=$(ask "Repo de hangar en GitHub, para actualizar hangar (owner/nombre, vacío si no)")
  fi
  [[ -z $repo || $repo =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || die "repo inválido: $repo (usa owner/nombre)"
  cat >"$file" <<YAML
schema_version: 1
server:
  name: $name
  admin_user: $admin
  ssh_port: 22
  email: $email
  timezone: $tz
ports:
  range: [3001, 3999]
certs:
  mode: letsencrypt
alerts:
  channel: none
backups:
  hour: "03:00"
  keep_daily: 7
  keep_weekly: 4
nginx:
  max_body_size: 10m
  proxy_timeout: 60s
modules:
  mysql: true
  panel: false
YAML
  if [[ -n $repo ]]; then printf 'updates:\n  source: github:%s\n' "$repo" >>"$file"; fi
  printf '%s' "$file"
}

load_config() {
  step "Configuración del servidor"
  local existing=/etc/hangar/server.yml src
  if [[ -f $existing ]]; then
    src=$existing
    if [[ -n $CONFIG ]] && ! cmp -s "$CONFIG" "$existing"; then
      warn "ya existe $existing: se conserva y se ignora --config"
    fi
  elif [[ -n $CONFIG ]]; then
    src=$CONFIG
  elif [[ $MODE == upgrade ]]; then
    die "no existe $existing: --upgrade necesita un servidor ya instalado"
  else
    src=$(interactive_config)
  fi
  SEED_CONFIG=$src
  local output line key value
  output=$(pkg_hangar internal installer-config --config "$src") || die "server.yml inválido"
  while IFS= read -r line; do
    key=${line%%=*}
    value=${line#*=}
    case $key in
    SERVER_NAME) SERVER_NAME=$value ;;
    ADMIN_USER) ADMIN_USER=$value ;;
    SSH_PORT) SSH_PORT=$value ;;
    TIMEZONE) TIMEZONE=$value ;;
    MODULE_MYSQL) MODULE_MYSQL=$value ;;
    ADMIN_KEY) ADMIN_KEYS+=("$value") ;;
    *) ;;
    esac
  done <<<"$output"
  [[ -n $SERVER_NAME && -n $ADMIN_USER && -n $TIMEZONE ]] || die "server.yml incompleto"
  log "servidor $SERVER_NAME, admin $ADMIN_USER, ssh $SSH_PORT, $TIMEZONE"
}

seed_server_yml() {
  if [[ ! -f /etc/hangar/server.yml ]]; then
    run install -m 644 -o root -g root "$SEED_CONFIG" /etc/hangar/server.yml
    mark_changed
  fi
}

system_files() {
  step "Archivos del sistema (Nginx, sudoers, cron, fail2ban, logrotate)"
  local args=(internal system-files)
  # El servidor por defecto de hangar solo se instala si Nginx no tiene otro (lo decide hangar).
  args+=(--default-site)
  [[ $DRY_RUN == 1 ]] && args+=(--dry-run)
  # En dry-run el server.yml todavía no está en /etc/hangar: se usa el que se instalaría.
  [[ $DRY_RUN == 1 && ! -f /etc/hangar/server.yml ]] && args+=(--server-yml "$SEED_CONFIG")
  local out
  out=$(pkg_hangar "${args[@]}") || {
    printf '%s\n' "$out"
    die "no se pudieron escribir los archivos del sistema"
  }
  printf '%s\n' "$out" | sed 's/^/    /'
  if grep -q 'actualizados' <<<"$out"; then mark_changed; fi
}

# SSH, firewall, fail2ban y actualizaciones automáticas (plan 1.1, pasos 5 a 7; D-112, D-113): se
# aplica solo lo elegido en server.yml (security). Lo que no se eligió no se toca y hangar recomienda
# activarlo. Nunca deja al admin sin poder entrar por SSH.
ensure_security() {
  step "Seguridad (SSH, firewall, fail2ban, actualizaciones)"
  local args=(internal security)
  [[ $DRY_RUN == 1 ]] && args+=(--dry-run)
  [[ $DRY_RUN == 1 && ! -f /etc/hangar/server.yml ]] && args+=(--server-yml "$SEED_CONFIG")
  local out
  out=$(pkg_hangar "${args[@]}" 2>&1) || {
    printf '%s\n' "$out"
    die "no se pudieron aplicar las medidas de seguridad"
  }
  printf '%s\n' "$out" | sed 's/^/    /'
  if grep -q 'Seguridad: actualizada' <<<"$out"; then mark_changed; fi
}

# Al actualizar, el panel (si está activo) se renueva con la versión nueva: regla de sudoers con los
# comandos nuevos, servicio y reinicio de panel-api, que si no seguiría con el código anterior (D-122).
# Las apps no se tocan. Si falla, la actualización sigue: queda el aviso para correrlo a mano.
refresh_panel() {
  [[ $MODE == upgrade && -f /etc/systemd/system/hangar-panel.service ]] || return 0
  step "Panel"
  if [[ $ACTIVATE != 1 ]]; then
    log "--no-activate: al activar la versión, corre sudo hangar module enable panel"
    return 0
  fi
  if [[ $DRY_RUN == 1 ]]; then
    log "[dry-run] renovaría la regla de sudoers y el servicio del panel (hangar module enable panel)"
    return 0
  fi
  if /usr/local/bin/hangar module enable panel >/dev/null; then
    log "regla de sudoers y servicio renovados; panel-api reiniciado"
    mark_changed
  else
    warn "no se pudo renovar el panel: corre sudo hangar module enable panel"
  fi
}

final_doctor() {
  [[ $DRY_RUN == 1 ]] && return 0
  [[ $ACTIVATE == 1 ]] || return 0
  step "hangar doctor"
  /usr/local/bin/hangar doctor
}

main() {
  parse_args "$@"
  preflight
  VERSION=$(package_version)
  exec 9>/run/hangar-install.lock
  flock -n 9 || die "otro install.sh está corriendo"
  local what=instalación
  if [[ $MODE == upgrade ]]; then
    what=actualización
  elif [[ -f /etc/hangar/server.yml ]]; then
    what='revisión (hangar ya está instalado: se conserva su configuración)'
  fi
  printf 'hangar %s: %s%s\n' "$VERSION" "$what" "$([[ $DRY_RUN == 1 ]] && printf ' (dry-run)')"

  install_runtime
  load_config
  ensure_base_packages
  [[ $MODE == upgrade ]] || check_timezone
  ensure_users
  ensure_dirs
  ensure_etc_git
  seed_server_yml
  [[ $MODE == upgrade ]] || ensure_mysql
  ensure_apps_node
  install_tool
  system_files
  ensure_deploy_keys
  ensure_server_secrets
  if [[ $MODE != upgrade ]]; then
    ensure_security
  fi
  refresh_panel
  commit_etc "hangar: $([[ $MODE == upgrade ]] && printf actualización || printf instalación) $VERSION"

  if [[ $DRY_RUN == 1 ]]; then
    printf '\nFin del dry-run: no se cambió nada. Sin --dry-run, hace lo de arriba.\n'
  elif [[ $CHANGED == 0 ]]; then
    printf '\nSin cambios: el servidor ya estaba al día.\n'
  else
    printf '\nInstalación terminada.\n'
  fi
  [[ $MODE == upgrade ]] || show_known_hosts
  final_doctor
}

main "$@"
