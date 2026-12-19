#!/usr/bin/env bash
# Endurecimiento de SSH (plan 1.1, paso 5). Nunca deja a nadie sin acceso (D-099):
# - solo se aplica si el admin tiene llaves, y se prueba con sshd -t antes de recargar;
# - no limita qué usuarios entran (sin AllowUsers): otras cuentas del servidor siguen igual;
# - root con llaves sigue entrando con llave (prohibit-password) para no cortar scripts o deploys
#   de otras apps; sin llaves, root no entra;
# - el acceso con contraseña se apaga solo si ninguna otra cuenta depende de él;
# - root que hoy entra con contraseña y sin llaves sigue entrando igual (D-105), con aviso.
# En dry-run muestra la configuración que escribiría y las decisiones.
# shellcheck shell=bash

SSH_DROPIN=/etc/ssh/sshd_config.d/01-hangar.conf
# Nombre anterior: se ordenaba después de 50-cloud-init.conf, que ganaba (sshd usa el primer valor).
SSH_DROPIN_OLD=/etc/ssh/sshd_config.d/99-hardening.conf

# Cuentas con shell de login y contraseña usable que no tienen llaves SSH (perderían el acceso).
password_only_users() {
  local user uid home shell hash
  while IFS=: read -r user _ uid _ _ home shell; do
    [[ $uid -ge 1000 && $uid -lt 65534 ]] || continue
    [[ $user == "$ADMIN_USER" || $user == "$DEPLOY_USER" || $user == "$APPS_USER" ]] && continue
    case $shell in */nologin | */false | */git-shell | "") continue ;; esac
    [[ -s $home/.ssh/authorized_keys ]] && continue
    hash=$(getent shadow "$user" | cut -d: -f2)
    [[ -n $hash && $hash != '!'* && $hash != '*'* ]] || continue
    printf '%s\n' "$user"
  done < <(getent passwd)
}

# Las llaves que ensure_admin le daría al admin: las de server.yml o las de quien instala.
admin_will_have_keys() {
  [[ ${#ADMIN_KEYS[@]} -gt 0 ]] && return 0
  if [[ -n ${SUDO_USER:-} && $SUDO_USER != "$ADMIN_USER" ]]; then
    [[ -s $(getent passwd "$SUDO_USER" | cut -d: -f6)/.ssh/authorized_keys ]] && return 0
  fi
  [[ -s /root/.ssh/authorized_keys ]]
}

# root tiene contraseña usable y hoy sshd lo deja entrar con ella.
root_uses_password() {
  local hash current
  hash=$(getent shadow root | cut -d: -f2)
  [[ -n $hash && $hash != '!'* && $hash != '*'* ]] || return 1
  current=$(sshd -T 2>/dev/null | awk '$1 == "permitrootlogin" {print $2}')
  [[ $current == yes ]] || return 1
  current=$(sshd -T 2>/dev/null | awk '$1 == "passwordauthentication" {print $2}')
  [[ $current == yes ]]
}

ensure_ssh_hardening() {
  step "SSH"
  local home keys
  home=$(getent passwd "$ADMIN_USER" | cut -d: -f6 || true)
  keys=$home/.ssh/authorized_keys
  # En dry-run, ensure_admin todavía no copió las llaves: cuenta si las va a tener.
  if [[ -z $home || ! -s $keys ]] && ! { [[ $DRY_RUN == 1 ]] && admin_will_have_keys; }; then
    warn "el usuario $ADMIN_USER no tiene llaves SSH en $keys: no se endurece SSH para no dejarte sin acceso. Agrega tu llave pública (server.admin_keys en server.yml) y vuelve a correr el instalador."
    return 0
  fi
  local root_login=no password=no pw_users
  if [[ $ADMIN_USER == root ]]; then
    root_login=prohibit-password
  elif [[ -s /root/.ssh/authorized_keys ]]; then
    root_login=prohibit-password
    warn "root tiene llaves SSH: puede seguir entrando con llave (no con contraseña). Si nada lo usa, borra /root/.ssh/authorized_keys y vuelve a correr el instalador para cerrarlo."
  elif root_uses_password; then
    # Cortarlo dejaría fuera a quien hoy entra como root (o a scripts y deploys de otras apps).
    root_login=yes
    password=yes
    warn "root entra hoy por SSH con contraseña y no tiene llaves: se mantiene así para no dejarlo fuera. Para cerrarlo, entra con $ADMIN_USER y usa sudo, o agrega una llave a root, y vuelve a correr el instalador."
  fi
  pw_users=$(password_only_users | tr '\n' ' ')
  if [[ -n ${pw_users// /} ]]; then
    password=yes
    warn "estas cuentas entran con contraseña y no tienen llave SSH: ${pw_users% }. Se mantiene el acceso con contraseña para no dejarlas fuera; cuando tengan llave, vuelve a correr el instalador para apagarlo."
  fi
  local conf
  conf=$(
    printf '# Generado por hangar: no editar a mano.\n'
    [[ $SSH_PORT != 22 ]] && printf 'Port %s\n' "$SSH_PORT"
    printf 'PermitRootLogin %s\n' "$root_login"
    if [[ $password == no ]]; then printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\n'; fi
    printf 'MaxAuthTries 3\n'
  )
  local before=$CHANGED
  CHANGED=0
  write_file "$SSH_DROPIN" 644 root:root < <(printf '%s\n' "$conf")
  if [[ -f $SSH_DROPIN_OLD ]] && grep -q 'Generado por hangar' "$SSH_DROPIN_OLD"; then
    run rm -f "$SSH_DROPIN_OLD"
    mark_changed
  fi
  local ssh_changed=$CHANGED
  CHANGED=$((before | ssh_changed))
  if [[ $DRY_RUN == 1 ]]; then
    printf '%s\n' "$conf" | sed 's/^/      /'
    log "SSH: root $root_login, contraseña $([[ $password == no ]] && printf 'apagada' || printf 'encendida')"
    return 0
  fi
  [[ $ssh_changed == 1 && $DRY_RUN != 1 ]] || return 0
  if ! sshd -t; then
    rm -f "$SSH_DROPIN"
    die "sshd -t rechazó la configuración; se quitó $SSH_DROPIN"
  fi
  if [[ $SSH_PORT != 22 ]] && systemctl is-active --quiet ssh.socket; then
    write_file /etc/systemd/system/ssh.socket.d/hangar.conf 644 root:root < <(printf '[Socket]\nListenStream=\nListenStream=%s\n' "$SSH_PORT")
    run systemctl daemon-reload
    run systemctl restart ssh.socket
  fi
  run systemctl reload ssh 2>/dev/null || run systemctl reload sshd
  local allow
  allow=$(sshd -T 2>/dev/null | awk '$1 == "allowusers" {print $2}' | tr '\n' ' ')
  if [[ -n $allow && " $allow " != *" $DEPLOY_USER "* ]]; then
    warn "la configuración de SSH del servidor tiene AllowUsers ($allow) sin $DEPLOY_USER: agrégalo, o GitHub Actions no podrá desplegar"
  fi
  log "SSH: root $root_login, contraseña $([[ $password == no ]] && printf 'apagada' || printf 'encendida'). Abre una segunda sesión para confirmar el acceso antes de cerrar esta."
}
