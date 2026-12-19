#!/usr/bin/env bash
# Módulo panel (plan 2.1 y 2.4): usuario hangar-panel, su regla de sudoers, el servicio panel-api y el
# vhost de Nginx. Dos modos de acceso (panel: en server.yml, D-098):
#   tailscale (por defecto): instala Tailscale y el vhost escucha solo en su IP.
#   ip: el vhost escucha en un dominio propio y solo acepta las IP permitidas.
# hangar module enable panel lo llama con PANEL_ACCESS, PANEL_NETWORKS y, en modo ip,
# PANEL_DOMAIN, PANEL_CERT y PANEL_KEY (el certificado ya emitido).
# Uso: modules/panel.sh enable|disable   (DRY_RUN=1 para no cambiar nada)
# Deshabilitarlo detiene el panel y quita su vhost y su regla de sudoers; conserva panel.db.
set -Eeuo pipefail
MODULES_DIR=$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=../lib/common.sh
source "$MODULES_DIR/../lib/common.sh"
TEMPLATES=$(cd -P "$MODULES_DIR/../../templates/panel" && pwd)

DATA_DIR=/var/lib/hangar/panel
TLS_DIR=/etc/hangar/secrets/panel
SUDOERS=/etc/sudoers.d/hangar-panel
UNIT=/etc/systemd/system/hangar-panel.service
VHOST=/etc/nginx/sites-available/hangar-panel.conf
VHOST_LINK=/etc/nginx/sites-enabled/hangar-panel.conf
CRON=/etc/cron.d/hangar-panel

ACCESS=${PANEL_ACCESS:-tailscale}
NETWORKS=${PANEL_NETWORKS:-100.64.0.0/10,fd7a:115c:a1e0::/48}
DOMAIN=${PANEL_DOMAIN:-}
CERT=${PANEL_CERT:-}
KEY=${PANEL_KEY:-}

# hangar ya validó estos valores; se revisan otra vez porque van a archivos de configuración.
check_inputs() {
  [[ $ACCESS == tailscale || $ACCESS == ip ]] || die "modo de acceso inválido: $ACCESS"
  [[ $NETWORKS =~ ^[0-9a-fA-F:./]+(,[0-9a-fA-F:./]+)*$ ]] || die "redes del panel inválidas: $NETWORKS"
  if [[ $ACCESS == ip ]]; then
    [[ $DOMAIN =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] || die "dominio del panel inválido: $DOMAIN"
    [[ $CERT =~ ^/etc/[A-Za-z0-9_./-]+$ && $KEY =~ ^/etc/[A-Za-z0-9_./-]+$ ]] || die "rutas del certificado del panel inválidas"
  fi
}

ensure_tailscale() {
  if command -v tailscale >/dev/null 2>&1; then
    return 0
  fi
  step "Instalando Tailscale"
  local codename
  codename=$(. /etc/os-release && printf '%s' "$VERSION_CODENAME")
  [[ $codename =~ ^[a-z]+$ ]] || die "no pude leer la versión de Ubuntu"
  run install -d -m 755 /usr/share/keyrings
  run curl -fsSL -o /usr/share/keyrings/tailscale-archive-keyring.gpg "https://pkgs.tailscale.com/stable/ubuntu/${codename}.noarmor.gpg"
  write_file /etc/apt/sources.list.d/tailscale.list 644 root:root \
    < <(printf 'deb [signed-by=/usr/share/keyrings/tailscale-archive-keyring.gpg] https://pkgs.tailscale.com/stable/ubuntu %s main\n' "$codename")
  apt_env
  run apt-get -o DPkg::Lock::Timeout=600 update -q
  ensure_packages tailscale
  run systemctl enable --now tailscaled
}

# Imprime "<ip> <nombre>" si Tailscale está conectado; nada si no.
tailscale_identity() {
  local json ip name
  json=$(tailscale status --json 2>/dev/null) || return 0
  [[ $(jq -r '.BackendState' <<<"$json") == Running ]] || return 0
  ip=$(jq -r '.Self.TailscaleIPs[0] // empty' <<<"$json")
  name=$(jq -r '.Self.DNSName // empty' <<<"$json")
  name=${name%.}
  [[ $ip =~ ^100\.([0-9]{1,3}\.){2}[0-9]{1,3}$ ]] || return 0
  [[ $name =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] || return 0
  printf '%s %s\n' "$ip" "$name"
}

ensure_panel_user() {
  # Un usuario hangar-panel que ya existía y no es de hangar no recibe la regla de sudoers (D-099).
  if id "$PANEL_USER" >/dev/null 2>&1 && [[ ! -d $DATA_DIR ]]; then
    die "ya existe un usuario del sistema llamado $PANEL_USER y no es de hangar: no se le da acceso a hangar. Renómbralo o bórralo si no se usa, y vuelve a activar el módulo"
  fi
  if ! id "$PANEL_USER" >/dev/null 2>&1; then
    run useradd --system --user-group --home-dir /nonexistent --no-create-home --shell /usr/sbin/nologin "$PANEL_USER"
    mark_changed
  fi
  ensure_dir "$DATA_DIR" 700 "$PANEL_USER:$PANEL_USER"
  # hangar-panel solo atraviesa /var/lib/hangar (root:hangar 770): no puede leer ni tocar state.json.
  run setfacl -m "u:$PANEL_USER:--x" /var/lib/hangar
}

ensure_sudoers() {
  local tmp
  tmp=$(mktemp)
  cp "$TEMPLATES/sudoers" "$tmp"
  visudo -cqf "$tmp" || die "la regla de sudoers del panel no es válida"
  rm -f "$tmp"
  write_file "$SUDOERS" 440 root:root <"$TEMPLATES/sudoers"
}

ensure_service() {
  write_file "$UNIT" 644 root:root < <(sed -e "s|{{ACCESS}}|$ACCESS|g" -e "s|{{NETWORKS}}|$NETWORKS|g" "$TEMPLATES/hangar-panel.service")
  run systemctl daemon-reload
  run systemctl enable hangar-panel.service
  run systemctl restart hangar-panel.service
}

ensure_vhost() {
  local ip=$1 name=$2
  step "Certificado de Tailscale para $name"
  ensure_dir "$TLS_DIR" 700 root:root
  run tailscale cert --cert-file "$TLS_DIR/tls.crt" --key-file "$TLS_DIR/tls.key" "$name"
  # Nginx puede arrancar antes que tailscaled: permite escuchar en una IP que aún no existe.
  write_file /etc/sysctl.d/60-hangar-panel.conf 644 root:root < <(printf 'net.ipv4.ip_nonlocal_bind = 1\n')
  run sysctl -q -p /etc/sysctl.d/60-hangar-panel.conf
  write_file "$VHOST" 644 root:root < <(sed -e "s/{{TS_IP}}/$ip/g" -e "s/{{TS_NAME}}/$name/g" "$TEMPLATES/nginx.conf")
  # Renovación mensual del certificado (Tailscale lo emite por 90 días).
  write_file "$CRON" 644 root:root < <(printf '# Generado por hangar\n17 4 1 * * root tailscale cert --cert-file %s/tls.crt --key-file %s/tls.key %s && systemctl reload nginx\n' "$TLS_DIR" "$TLS_DIR" "$name")
  activate_vhost
}

# Activa un vhost nuevo; si nginx -t falla, se quita y Nginx sigue como estaba.
activate_vhost() {
  [[ -L $VHOST_LINK ]] || run ln -sfn "$VHOST" "$VHOST_LINK"
  if [[ $DRY_RUN != 1 ]]; then
    if ! nginx -t -q; then
      rm -f "$VHOST_LINK"
      die "nginx -t falló con el vhost del panel: se quitó y Nginx sigue como estaba"
    fi
    systemctl reload nginx
  fi
}

# Modo ip: dominio propio con su certificado y solo las IP permitidas.
ensure_vhost_ip() {
  local allow='' net
  local -a nets
  IFS=, read -ra nets <<<"$NETWORKS"
  for net in "${nets[@]}"; do allow+="  allow $net;"$'\n'; done
  allow=${allow%$'\n'}
  # El certificado de Tailscale ya no se renueva: el panel no escucha ahí.
  [[ -f $CRON ]] && run rm -f "$CRON"
  write_file "$VHOST" 644 root:root < <(
    while IFS= read -r line; do
      if [[ $line == '{{ALLOW}}' ]]; then printf '%s\n' "$allow"; else
        line=${line//'{{DOMAIN}}'/$DOMAIN}
        line=${line//'{{CERT}}'/$CERT}
        line=${line//'{{KEY}}'/$KEY}
        printf '%s\n' "$line"
      fi
    done <"$TEMPLATES/nginx-ip.conf"
  )
  activate_vhost
}

case ${1:-} in
  enable)
    step "Módulo panel"
    [[ -f /opt/hangar/current/panel/api.js ]] || die "esta versión de hangar no trae el panel (falta /opt/hangar/current/panel)"
    check_inputs
    if [[ $ACCESS == ip ]]; then
      ensure_panel_user
      ensure_sudoers
      ensure_service
      ensure_vhost_ip
      log "panel listo en https://$DOMAIN (solo desde: ${NETWORKS//,/, })"
      log "crea tu usuario: sudo hangar panel user add <usuario> --role admin"
      exit 0
    fi
    ensure_tailscale
    ensure_panel_user
    ensure_sudoers
    ensure_service
    identity=$(tailscale_identity)
    if [[ -z $identity ]]; then
      # Si antes estaba en modo ip, su vhost público se quita.
      if [[ -L $VHOST_LINK ]] && grep -q 'panel.access: ip' "$VHOST" 2>/dev/null; then
        run rm -f "$VHOST_LINK"
        [[ $DRY_RUN == 1 ]] || { nginx -t -q && systemctl reload nginx; }
      fi
      warn "Tailscale no está conectado: el panel corre, pero todavía no tiene vhost."
      log "1. sudo tailscale up   (abre el enlace para unir el servidor a tu red)"
      log "2. En la consola de Tailscale activa MagicDNS y HTTPS"
      log "3. sudo hangar module enable panel   (de nuevo: crea el vhost y el certificado)"
      exit 0
    fi
    read -r ts_ip ts_name <<<"$identity"
    ensure_vhost "$ts_ip" "$ts_name"
    log "panel listo en https://$ts_name (solo desde tu red de Tailscale)"
    log "crea tu usuario: sudo hangar panel user add <usuario> --role admin"
    ;;
  disable)
    step "Módulo panel deshabilitado"
    if [[ -L $VHOST_LINK ]]; then
      run rm -f "$VHOST_LINK"
      [[ $DRY_RUN == 1 ]] || { nginx -t -q && systemctl reload nginx; }
    fi
    if systemctl is-enabled --quiet hangar-panel.service 2>/dev/null; then
      run systemctl disable --now hangar-panel.service
    fi
    [[ -f $SUDOERS ]] && run rm -f "$SUDOERS"
    [[ -f $CRON ]] && run rm -f "$CRON"
    log "se conservan los usuarios del panel en $DATA_DIR/panel.db y Tailscale sigue instalado"
    ;;
  *) die "uso: panel.sh enable|disable" ;;
esac
