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
  # Un MySQL que ya estaba (con bases de otras apps) no se reconfigura ni se le borran usuarios:
  # solo se avisa lo que convendría revisar (D-099). El 99-hangar.cnf de una instalación anterior se mantiene.
  if [[ ${MYSQL_NEW:-0} != 1 ]] && ! grep -qs 'Generado por hangar' "$conf_dir/99-hangar.cnf" /etc/mysql/mariadb.conf.d/99-hangar.cnf; then
    mysql_existing_report
    return 0
  fi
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
    if [[ $MYSQL_NEW == 1 ]]; then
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

# MySQL que ya estaba: solo avisos. El firewall igual bloquea el 3306 desde fuera.
mysql_existing_report() {
  log "MySQL ya estaba instalado: se usa tal como está (hangar solo crea las bases y usuarios de sus apps)"
  [[ $DRY_RUN == 1 ]] && return 0
  if ss -Hltn 2>/dev/null | awk '{print $4}' | grep -Eq '^(0\.0\.0\.0|\*|\[::\]):3306$'; then
    warn "MySQL escucha en todas las interfaces. El firewall bloquea el 3306 desde fuera; si otra app se conecta desde otro servidor, permítele su IP: ufw allow from <ip> to any port 3306 proto tcp"
  fi
  local risky
  risky=$(mysql --protocol=socket -uroot --batch --skip-column-names -e "SELECT CONCAT(QUOTE(User), '@', QUOTE(Host)) FROM mysql.user WHERE User = '' OR (User = 'root' AND Host NOT IN ('localhost', '127.0.0.1', '::1'))" 2>/dev/null || true)
  if [[ -n $risky ]]; then
    warn "MySQL tiene usuarios anónimos o root remoto ($(tr '\n' ' ' <<<"$risky")). No se tocan; si no los usas, bórralos con DROP USER"
  fi
}
