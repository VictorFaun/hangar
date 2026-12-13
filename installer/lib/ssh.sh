#!/usr/bin/env bash
# Endurecimiento de SSH (plan 1.1, paso 5). Nunca deja el servidor sin acceso:
# solo se aplica si el admin tiene llaves, y se prueba con sshd -t antes de recargar.
# shellcheck shell=bash

ensure_ssh_hardening() {
  step "SSH"
  local home keys
  home=$(getent passwd "$ADMIN_USER" | cut -d: -f6 || true)
  keys=$home/.ssh/authorized_keys
  if [[ $DRY_RUN != 1 && ( -z $home || ! -s $keys ) ]]; then
    warn "el usuario $ADMIN_USER no tiene llaves SSH en $keys: no se endurece SSH para no dejarte sin acceso. Agrega tu llave pública (server.admin_keys en server.yml) y vuelve a correr el instalador."
    return 0
  fi
  local conf
  conf=$(
    printf '# Generado por hangar: no editar a mano.\n'
    [[ $SSH_PORT != 22 ]] && printf 'Port %s\n' "$SSH_PORT"
    printf 'PermitRootLogin no\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nMaxAuthTries 3\nAllowUsers %s deploy\n' "$ADMIN_USER"
  )
  local before=$CHANGED
  CHANGED=0
  write_file /etc/ssh/sshd_config.d/99-hardening.conf 644 root:root < <(printf '%s\n' "$conf")
  local ssh_changed=$CHANGED
  CHANGED=$((before | ssh_changed))
  [[ $ssh_changed == 1 && $DRY_RUN != 1 ]] || return 0
  if ! sshd -t; then
    rm -f /etc/ssh/sshd_config.d/99-hardening.conf
    die "sshd -t rechazó la configuración; se quitó 99-hardening.conf"
  fi
  if [[ $SSH_PORT != 22 ]] && systemctl is-active --quiet ssh.socket; then
    write_file /etc/systemd/system/ssh.socket.d/hangar.conf 644 root:root < <(printf '[Socket]\nListenStream=\nListenStream=%s\n' "$SSH_PORT")
    run systemctl daemon-reload
    run systemctl restart ssh.socket
  fi
  run systemctl reload ssh 2>/dev/null || run systemctl reload sshd
  log "SSH: solo llaves, sin root, usuarios $ADMIN_USER y deploy. Abre una segunda sesión para confirmar el acceso antes de cerrar esta."
}
