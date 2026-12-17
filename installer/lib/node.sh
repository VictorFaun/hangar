#!/usr/bin/env bash
# Node propio de la herramienta en /opt/hangar/runtime (independiente del Node de las apps).
# shellcheck shell=bash

RUNTIME_DIR=/opt/hangar/runtime
RUNTIME_MAJOR=26
NODE_BIN=$RUNTIME_DIR/current/bin/node

install_runtime() {
  step "Runtime de Node $RUNTIME_MAJOR para hangar"
  # Los binarios oficiales de Node necesitan libatomic, que no viene en las imágenes mínimas de Ubuntu.
  ensure_packages curl ca-certificates xz-utils libatomic1
  if [[ -x $NODE_BIN ]] && "$NODE_BIN" -v 2>/dev/null | grep -q "^v$RUNTIME_MAJOR\."; then
    log "ya instalado: $("$NODE_BIN" -v)"
    return 0
  fi
  local arch
  case $(uname -m) in
  x86_64) arch=x64 ;;
  aarch64) arch=arm64 ;;
  *) die "arquitectura no soportada: $(uname -m)" ;;
  esac
  if [[ $DRY_RUN == 1 ]]; then
    log "[dry-run] descargaría Node $RUNTIME_MAJOR (linux-$arch) en $RUNTIME_DIR"
    return 0
  fi
  local base="https://nodejs.org/dist/latest-v$RUNTIME_MAJOR.x" tmp file version
  tmp=$(mktemp -d)
  curl -fsSL --retry 3 -o "$tmp/SHASUMS256.txt" "$base/SHASUMS256.txt"
  file=$(awk -v suffix="-linux-$arch.tar.xz" 'index($2, suffix) && $2 ~ /^node-v/ {print $2; exit}' "$tmp/SHASUMS256.txt")
  [[ -n $file ]] || die "no se encontró Node $RUNTIME_MAJOR para linux-$arch"
  curl -fsSL --retry 3 -o "$tmp/$file" "$base/$file"
  (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c --quiet -) || die "el checksum de $file no coincide"
  version=${file%-linux-*}
  install -d -m 755 "$RUNTIME_DIR"
  tar -xJf "$tmp/$file" -C "$RUNTIME_DIR"
  mv -T "$RUNTIME_DIR/${file%.tar.xz}" "$RUNTIME_DIR/$version" 2>/dev/null || true
  ln -sfn "$version" "$RUNTIME_DIR/.current.tmp"
  mv -Tf "$RUNTIME_DIR/.current.tmp" "$RUNTIME_DIR/current"
  chown -R root:root "$RUNTIME_DIR"
  rm -rf "$tmp"
  mark_changed
  "$NODE_BIN" -v >/dev/null 2>&1 || die "el runtime $version no arranca: revisa las bibliotecas del sistema ($NODE_BIN -v)"
  log "instalado $version"
}
