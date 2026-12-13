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
}
