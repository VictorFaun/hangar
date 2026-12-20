#!/usr/bin/env bash
# Copia la herramienta a /opt/hangar/<versión> y activa current (especificación 1).
# shellcheck shell=bash

OPT_DIR=/opt/hangar

# Arma en $1 el árbol de la versión, desde un paquete de release o desde el repo con dist/.
stage_package() {
  local dest=$1 item
  install -d -m 755 "$dest" "$dest/bin"
  if [[ -f $PKG_ROOT/bin/hangar.js ]]; then
    cp -a "$PKG_ROOT/bin/." "$dest/bin/"
  else
    cp "$PKG_ROOT/dist/hangar.js" "$PKG_ROOT/dist/ci-gate.js" "$PKG_ROOT/dist/package.json" "$dest/bin/"
    cp "$PKG_ROOT/installer/bin/hangar" "$PKG_ROOT/installer/bin/ci-gate" "$dest/bin/"
    # Desde el repo, el panel compilado está en dist/panel (en el paquete de release, en panel/).
    if [[ -d $PKG_ROOT/dist/panel ]]; then cp -a "$PKG_ROOT/dist/panel" "$dest/"; fi
  fi
  for item in templates schema installer migrations panel CHANGELOG.md SOURCE; do
    [[ -e $PKG_ROOT/$item ]] && cp -a "$PKG_ROOT/$item" "$dest/"
  done
  printf '%s\n' "$VERSION" >"$dest/VERSION"
  chmod 755 "$dest/bin/hangar" "$dest/bin/ci-gate"
  chown -R root:root "$dest"
  chmod -R go-w "$dest"
}

install_tool() {
  step "hangar $VERSION en $OPT_DIR/$VERSION"
  local dest=$OPT_DIR/$VERSION
  if [[ $(cd -P "$PKG_ROOT" && pwd) == "$(cd -P "$dest" 2>/dev/null && pwd)" ]]; then
    log "ya está en su lugar"
  elif [[ $DRY_RUN == 1 ]]; then
    log "[dry-run] copiaría el paquete a $dest"
  else
    local staging="$OPT_DIR/.staging-$VERSION-$$" old="$OPT_DIR/.old-$VERSION-$$"
    rm -rf "$staging"
    stage_package "$staging"
    if [[ -d $dest ]]; then
      if diff -rq "$staging" "$dest" >/dev/null 2>&1; then
        rm -rf "$staging"
        log "sin cambios"
      else
        mv -T "$dest" "$old"
        mv -T "$staging" "$dest"
        rm -rf "$old"
        mark_changed
        log "actualizado"
      fi
    else
      mv -T "$staging" "$dest"
      mark_changed
      log "instalado"
    fi
  fi
  if [[ $ACTIVATE == 1 ]]; then
    activate_tool
  fi
}

activate_tool() {
  local current
  current=$(readlink "$OPT_DIR/current" 2>/dev/null || true)
  if [[ $current != "$VERSION" ]]; then
    run ln -sfn "$VERSION" "$OPT_DIR/.current.tmp"
    run mv -Tf "$OPT_DIR/.current.tmp" "$OPT_DIR/current"
    mark_changed
    log "current → $VERSION"
  fi
  if [[ $(readlink /usr/local/bin/hangar 2>/dev/null || true) != "$OPT_DIR/current/bin/hangar" ]]; then
    run ln -sfn "$OPT_DIR/current/bin/hangar" /usr/local/bin/hangar
  fi
}
