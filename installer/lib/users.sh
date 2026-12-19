#!/usr/bin/env bash
# Usuarios admin, hangar-apps y hangar-deploy, y el grupo hangar (plan 1.1, especificación 1).
# shellcheck shell=bash

ensure_user() {
  local user=$1
  if ! id "$user" >/dev/null 2>&1; then
    run adduser --disabled-password --gecos '' "$user"
    mark_changed
  fi
}

ensure_in_group() {
  local user=$1 group=$2
  if ! id -nG "$user" 2>/dev/null | tr ' ' '\n' | grep -qx "$group"; then
    run usermod -aG "$group" "$user"
    mark_changed
  fi
}

ensure_users() {
  step "Usuarios y grupos"
  if ! getent group hangar >/dev/null; then
    run groupadd --system hangar
    mark_changed
  fi
  ensure_user "$APPS_USER"
  ensure_user "$DEPLOY_USER"
  ensure_in_group root hangar
  ensure_in_group "$APPS_USER" hangar
  ensure_in_group "$DEPLOY_USER" hangar
  ensure_admin
  log "admin: $ADMIN_USER, $APPS_USER y $DEPLOY_USER listos"
}

# El admin entra solo con llave y tiene sudo completo.
ensure_admin() {
  local home keys_file created=0
  if ! id "$ADMIN_USER" >/dev/null 2>&1; then
    run adduser --disabled-password --gecos '' "$ADMIN_USER"
    created=1
    mark_changed
  fi
  ensure_in_group "$ADMIN_USER" sudo
  [[ $DRY_RUN == 1 && $created == 1 ]] && return 0
  home=$(getent passwd "$ADMIN_USER" | cut -d: -f6)
  keys_file=$home/.ssh/authorized_keys
  ensure_dir "$home/.ssh" 700 "$ADMIN_USER:$ADMIN_USER"
  [[ -f $keys_file ]] || run install -m 600 -o "$ADMIN_USER" -g "$ADMIN_USER" /dev/null "$keys_file"
  local key
  for key in "${ADMIN_KEYS[@]}"; do
    if ! grep -qxF -- "$key" "$keys_file" 2>/dev/null; then
      if [[ $DRY_RUN == 1 ]]; then
        log "[dry-run] agregaría una llave a $keys_file"
      else
        printf '%s\n' "$key" >>"$keys_file"
      fi
      mark_changed
    fi
  done
  # Sin llaves configuradas: se copian las de quien instala (root o el usuario de sudo).
  if [[ ! -s $keys_file ]]; then
    local source_keys=""
    if [[ -n ${SUDO_USER:-} && $SUDO_USER != "$ADMIN_USER" ]]; then
      source_keys=$(getent passwd "$SUDO_USER" | cut -d: -f6)/.ssh/authorized_keys
    elif [[ -s /root/.ssh/authorized_keys ]]; then
      source_keys=/root/.ssh/authorized_keys
    fi
    if [[ -n $source_keys && -s $source_keys ]]; then
      run cp "$source_keys" "$keys_file"
      log "llaves de $source_keys copiadas a $ADMIN_USER"
      mark_changed
    fi
  fi
  if [[ $DRY_RUN != 1 ]]; then
    chown "$ADMIN_USER:$ADMIN_USER" "$keys_file"
    chmod 600 "$keys_file"
  fi
  # Un admin sin contraseña necesita sudo sin contraseña para poder administrar.
  local status
  status=$(passwd -S "$ADMIN_USER" 2>/dev/null | awk '{print $2}')
  if [[ $status == L || $status == NP ]]; then
    write_file /etc/sudoers.d/hangar-admin 440 root:root < <(printf '# Generado por hangar: el admin entra solo con llave SSH.\n%s ALL=(ALL) NOPASSWD:ALL\n' "$ADMIN_USER")
  fi
}
