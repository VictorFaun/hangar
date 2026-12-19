#!/usr/bin/env bash
# Módulo mysql: instala MySQL si falta y lo deja escuchando solo en 127.0.0.1.
# Uso: modules/mysql.sh enable|disable   (DRY_RUN=1 para no cambiar nada)
# Deshabilitarlo no desinstala ni borra datos: solo deja de administrarlo.
set -Eeuo pipefail
MODULES_DIR=$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=../lib/common.sh
source "$MODULES_DIR/../lib/common.sh"
# shellcheck source=../lib/mysql.sh
source "$MODULES_DIR/../lib/mysql.sh"

MODULE_MYSQL=true
# 1 si este script instala MySQL: solo entonces se reconfigura (D-099).
MYSQL_NEW=0

case ${1:-} in
  enable)
    if ! command -v mysqld >/dev/null 2>&1 && ! command -v mariadbd >/dev/null 2>&1; then
      step "Instalando MySQL"
      apt_env
      apt_update_once
      ensure_packages mysql-server
      MYSQL_NEW=1
    fi
    ensure_mysql
    ;;
  disable)
    step "Módulo mysql deshabilitado"
    log "MySQL sigue instalado y sus bases se conservan; hangar deja de crear bases y usuarios."
    ;;
  *) die "uso: mysql.sh enable|disable" ;;
esac
