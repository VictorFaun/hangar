#!/usr/bin/env bash
# Ejecuta en la VM de pruebas una línea de comando que llega en base64 (dev/vm.mjs y
# test/integration/helpers.ts). En Windows, `multipass exec` pierde las comillas de los
# argumentos; en base64 no hay nada que perder. La línea ya viene con cada argumento entre
# comillas simples, armada por quien la envía a partir de una lista de argumentos.
set -euo pipefail
[[ $# -eq 1 && $1 =~ ^[A-Za-z0-9+/=]+$ ]] || { echo "uso: vm-run.sh <línea en base64>" >&2; exit 2; }
line=$(printf '%s' "$1" | base64 -d)
eval "$line"
