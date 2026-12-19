#!/usr/bin/env bash
# Node propio de la herramienta en /opt/hangar/runtime (independiente del Node de las apps).
# shellcheck shell=bash

RUNTIME_DIR=/opt/hangar/runtime
RUNTIME_MAJOR=26
NODE_BIN=$RUNTIME_DIR/current/bin/node

# Descarga y verifica Node $RUNTIME_MAJOR en $1. Escribe en stdout la carpeta de la versión.
download_runtime() {
  local dest=$1 arch base tmp file version
  case $(uname -m) in
  x86_64) arch=x64 ;;
  aarch64) arch=arm64 ;;
  *) die "arquitectura no soportada: $(uname -m)" ;;
  esac
  base="https://nodejs.org/dist/latest-v$RUNTIME_MAJOR.x"
  tmp=$(mktemp -d)
  curl -fsSL --retry 3 -o "$tmp/SHASUMS256.txt" "$base/SHASUMS256.txt"
  file=$(awk -v suffix="-linux-$arch.tar.xz" 'index($2, suffix) && $2 ~ /^node-v/ {print $2; exit}' "$tmp/SHASUMS256.txt")
  [[ -n $file ]] || die "no se encontró Node $RUNTIME_MAJOR para linux-$arch"
  curl -fsSL --retry 3 -o "$tmp/$file" "$base/$file"
  (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c --quiet -) || die "el checksum de $file no coincide"
  version=${file%-linux-*}
  tar -xJf "$tmp/$file" -C "$dest"
  mv -T "$dest/${file%.tar.xz}" "$dest/$version" 2>/dev/null || true
  rm -rf "$tmp"
  printf '%s' "$version"
}

# Dry-run sin runtime: Node en una carpeta temporal que se borra al terminar, para poder mostrar
# lo que haría hangar sin instalar nada. Si falta libatomic, se extrae del paquete sin instalarlo.
dry_run_runtime() {
  DRY_RUN_TMP=$(mktemp -d /tmp/hangar-dry-run.XXXXXX)
  # shellcheck disable=SC2064  # la ruta se fija ahora
  trap "rm -rf '$DRY_RUN_TMP'" EXIT
  local version lib
  version=$(download_runtime "$DRY_RUN_TMP")
  NODE_BIN=$DRY_RUN_TMP/$version/bin/node
  if ! ldconfig -p 2>/dev/null | grep -q 'libatomic\.so\.1'; then
    (cd "$DRY_RUN_TMP" && apt-get download -q libatomic1 >/dev/null 2>&1 && dpkg-deb -x libatomic1_*.deb libatomic) ||
      die "no se pudo preparar libatomic1 para el dry-run"
    lib=$(find "$DRY_RUN_TMP/libatomic" -name 'libatomic.so.1' -printf '%h\n' | head -1)
    export LD_LIBRARY_PATH=$lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}
  fi
  "$NODE_BIN" -v >/dev/null 2>&1 || die "el Node temporal del dry-run no arranca ($NODE_BIN -v)"
  log "[dry-run] Node $version en una carpeta temporal, solo para esta prueba (se borra al terminar)"
}

install_runtime() {
  step "Runtime de Node $RUNTIME_MAJOR para hangar"
  if [[ -x $NODE_BIN ]] && "$NODE_BIN" -v 2>/dev/null | grep -q "^v$RUNTIME_MAJOR\."; then
    log "ya instalado: $("$NODE_BIN" -v)"
    return 0
  fi
  if [[ $DRY_RUN == 1 ]]; then
    log "[dry-run] instalaría libatomic1 (si falta) y Node $RUNTIME_MAJOR en $RUNTIME_DIR"
    dry_run_runtime
    return 0
  fi
  # Los binarios oficiales de Node necesitan libatomic, que no viene en las imágenes mínimas de Ubuntu.
  ensure_packages curl ca-certificates xz-utils libatomic1
  local version
  install -d -m 755 "$RUNTIME_DIR"
  version=$(download_runtime "$RUNTIME_DIR")
  ln -sfn "$version" "$RUNTIME_DIR/.current.tmp"
  mv -Tf "$RUNTIME_DIR/.current.tmp" "$RUNTIME_DIR/current"
  chown -R root:root "$RUNTIME_DIR"
  mark_changed
  "$NODE_BIN" -v >/dev/null 2>&1 || die "el runtime $version no arranca: revisa las bibliotecas del sistema ($NODE_BIN -v)"
  log "instalado $version"
}
