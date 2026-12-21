#!/usr/bin/env bash
# Paquetes del sistema: instala solo lo que falta (plan 1.1 y 1.9).
# shellcheck shell=bash

ensure_base_packages() {
  step "Paquetes del sistema"
  apt_env
  # No se hace apt upgrade: actualizaría (y reiniciaría) programas que usan otras apps. Las
  # actualizaciones de seguridad las instala unattended-upgrades (si no se apagó en server.yml).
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
  # fail2ban y las actualizaciones automáticas se activan o no según server.yml (ensure_security, D-112).
  if ! systemctl is-enabled --quiet nginx 2>/dev/null; then run systemctl enable nginx; fi
  if ! systemctl is-active --quiet nginx; then run systemctl start nginx; fi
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
