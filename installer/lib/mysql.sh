#!/usr/bin/env bash
# MySQL: escucha solo en 127.0.0.1, sin usuarios anónimos ni root remoto (plan 1.1, paso 8).
# shellcheck shell=bash

ensure_mysql() {
  [[ $MODULE_MYSQL == true ]] || return 0
  step "MySQL"
  if ! command -v mysqld >/dev/null 2>&1 && ! command -v mariadbd >/dev/null 2>&1; then
    [[ $DRY_RUN == 1 ]] && return 0
    die "MySQL no quedó instalado"
  fi
  local service=mysql conf_dir=/etc/mysql/mysql.conf.d content
  if command -v mariadbd >/dev/null 2>&1 || mysqld --version 2>/dev/null | grep -qi mariadb; then
    service=mariadb
    conf_dir=/etc/mysql/mariadb.conf.d
    content=$'# Generado por hangar\n[mysqld]\nbind-address = 127.0.0.1\n'
  else
    content=$'# Generado por hangar\n[mysqld]\nbind-address = 127.0.0.1\nmysqlx-bind-address = 127.0.0.1\n'
  fi
  local before=$CHANGED
  CHANGED=0
  write_file "$conf_dir/99-hangar.cnf" 644 root:root < <(printf '%s' "$content")
  local conf_changed=$CHANGED
  CHANGED=$((before | conf_changed))
  if ! systemctl is-active --quiet "$service"; then
    run systemctl enable --now "$service"
  elif [[ $conf_changed == 1 ]]; then
    if [[ $MODE == fresh ]]; then
      run systemctl restart "$service"
    else
      warn "MySQL quedará escuchando solo en 127.0.0.1 en su próximo reinicio. Reinícialo en una ventana de mantenimiento: systemctl restart $service. Mientras tanto el firewall ya bloquea el puerto 3306."
    fi
  fi
  [[ $DRY_RUN == 1 ]] && return 0
  mysql --protocol=socket -uroot <<'SQL' || warn "no se pudo endurecer MySQL (revisa que root use auth_socket)"
DELETE FROM mysql.user WHERE User = '';
DELETE FROM mysql.user WHERE User = 'root' AND Host NOT IN ('localhost', '127.0.0.1', '::1');
DROP DATABASE IF EXISTS test;
DELETE FROM mysql.db WHERE Db = 'test' OR Db = 'test\\_%';
FLUSH PRIVILEGES;
SQL
  log "MySQL endurecido"
}
