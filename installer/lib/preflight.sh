#!/usr/bin/env bash
# Verificaciones previas: root y Ubuntu soportado.
# shellcheck shell=bash

preflight() {
  step "Verificando el sistema"
  [[ $EUID -eq 0 ]] || die "install.sh debe correr como root (usa sudo)"
  [[ -r /etc/os-release ]] || die "no se encontró /etc/os-release"
  local id version
  # shellcheck disable=SC1091
  id=$(. /etc/os-release && printf '%s' "$ID")
  # shellcheck disable=SC1091
  version=$(. /etc/os-release && printf '%s' "$VERSION_ID")
  [[ $id == ubuntu ]] || die "sistema no soportado: $id (solo Ubuntu 22.04 y 24.04)"
  case $version in
  22.04 | 24.04) log "Ubuntu $version" ;;
  *) die "Ubuntu $version no está soportado (solo 22.04 y 24.04)" ;;
  esac
  command -v systemctl >/dev/null || die "se necesita systemd"
  check_foreign_users
}

# Los usuarios hangar-apps y hangar-deploy son de hangar (D-099, D-101). Si ya existen y no son de
# hangar (no están en el grupo hangar), se detiene antes de cambiar nada: tomarlos cortaría lo que
# corre con ellos o les daría acceso a hangar.
check_foreign_users() {
  local user found=()
  for user in "$APPS_USER" "$DEPLOY_USER"; do
    if id "$user" >/dev/null 2>&1 && ! id -nG "$user" 2>/dev/null | tr ' ' '\n' | grep -qx hangar; then
      found+=("$user")
    fi
  done
  ((${#found[@]} == 0)) && return 0
  die "ya existen los usuarios ${found[*]} y no son de hangar. hangar los necesita para sus apps ($APPS_USER) y para los deploys ($DEPLOY_USER), y no los toma para no cortar lo que corre con ellos. Renómbralos (usermod -l <nuevo> <usuario>) o bórralos si no se usan, y vuelve a correr el instalador"
}
