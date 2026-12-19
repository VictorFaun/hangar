#!/usr/bin/env bash
# Paquetes del sistema: instala solo lo que falta (plan 1.1 y 1.9).
# shellcheck shell=bash

ensure_base_packages() {
  step "Paquetes del sistema"
  apt_env
  # No se hace apt upgrade: actualizaría (y reiniciaría) programas que usan otras apps. Las
  # actualizaciones de seguridad las instala unattended-upgrades.
  ensure_packages unattended-upgrades fail2ban ufw jq git curl ca-certificates xz-utils openssl acl rsync gzip
  ensure_command nginx nginx
  ensure_command certbot certbot
  ensure_command rclone rclone
  ensure_command age age
  if [[ $MODULE_MYSQL == true ]]; then
    # Si ya hay MySQL o MariaDB instalado no se instala otro: apt reemplazaría el existente.
    if ! command -v mysqld >/dev/null 2>&1 && ! command -v mariadbd >/dev/null 2>&1; then
      ensure_packages mysql-server
      # shellcheck disable=SC2034  # lo lee ensure_mysql (lib/mysql.sh)
      MYSQL_NEW=1
    fi
  fi
  write_file /etc/apt/apt.conf.d/20auto-upgrades 644 root:root \
    < <(printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n')
  local svc
  for svc in nginx fail2ban; do
    if ! systemctl is-enabled --quiet "$svc" 2>/dev/null; then run systemctl enable "$svc"; fi
    if ! systemctl is-active --quiet "$svc"; then run systemctl start "$svc"; fi
  done
}

# La zona horaria del sistema no se cambia: la usan las otras apps del servidor (D-099). Las horas
# de hangar (backups, reset) se convierten a la zona del sistema en /etc/cron.d/hangar.
check_timezone() {
  step "Zona horaria"
  local current
  current=$(timedatectl show -p Timezone --value 2>/dev/null || true)
  if [[ -n $current && $current != "$TIMEZONE" ]]; then
    log "el sistema usa $current y hangar $TIMEZONE: el sistema no se cambia y las horas de hangar se convierten"
  else
    log "$TIMEZONE"
  fi
}
