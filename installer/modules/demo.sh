#!/usr/bin/env bash
# Módulo de prueba: muestra el contrato de un módulo y se usa en las pruebas de M8.
# Uso: modules/demo.sh enable|disable   (DRY_RUN=1 para no cambiar nada)
# enable deja una marca en /var/lib/hangar/modules/demo; disable no borra nada (regla de módulos).
set -Eeuo pipefail
MODULES_DIR=$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=../lib/common.sh
source "$MODULES_DIR/../lib/common.sh"

DATA_DIR=/var/lib/hangar/modules/demo

case ${1:-} in
  enable)
    step "Módulo demo"
    ensure_dir "$DATA_DIR" 750 root:root
    write_file "$DATA_DIR/enabled" 640 root:root < <(printf 'demo\n')
    log "módulo demo activo"
    ;;
  disable)
    step "Módulo demo deshabilitado"
    log "se conservan los datos en $DATA_DIR"
    ;;
  *) die "uso: demo.sh enable|disable" ;;
esac
