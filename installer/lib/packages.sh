#!/usr/bin/env bash
# Paquetes del sistema: instala solo lo que falta (plan 1.1 y 1.9).
# shellcheck shell=bash

ensure_base_packages() {
  step "Paquetes del sistema"
  apt_env
  if [[ $MODE == fresh ]]; then
    apt_update_once
    run apt-get -o DPkg::Lock::Timeout=600 upgrade -y -q
  fi
  ensure_packages unattended-upgrades fail2ban ufw jq git curl ca-certificates xz-utils openssl acl rsync gzip
  ensure_command nginx nginx
  ensure_command certbot certbot
  ensure_command rclone rclone
  ensure_command age age
  if [[ $MODULE_MYSQL == true ]]; then
    # Si ya hay MySQL o MariaDB instalado no se instala otro: apt reemplazaría el existente.
    if ! command -v mysqld >/dev/null 2>&1 && ! command -v mariadbd >/dev/null 2>&1; then
      ensure_packages mysql-server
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

ensure_timezone() {
  step "Zona horaria"
  local current
  current=$(timedatectl show -p Timezone --value 2>/dev/null || true)
  if [[ $current != "$TIMEZONE" ]]; then
    run timedatectl set-timezone "$TIMEZONE"
    mark_changed
  fi
  log "$TIMEZONE"
}
