#!/usr/bin/env bash
# Llaves de deploy (standard y protected), llave de push de la configuración y clave age.
# Las privadas de deploy se muestran una sola vez y no quedan en el servidor (especificación 7).
# shellcheck shell=bash

DEPLOY_HOME=/home/$DEPLOY_USER

ensure_deploy_keys() {
  step "Llaves de deploy"
  local ak=$DEPLOY_HOME/.ssh/authorized_keys scope tmp line
  ensure_dir "$DEPLOY_HOME/.ssh" 700 "$DEPLOY_USER:$DEPLOY_USER"
  if [[ ! -f $ak ]]; then
    run install -m 600 -o "$DEPLOY_USER" -g "$DEPLOY_USER" /dev/null "$ak"
  fi
  for scope in standard protected; do
    if grep -q -- "--scope=$scope\"" "$ak" 2>/dev/null; then
      log "llave $scope ya instalada"
      continue
    fi
    mark_changed
    if [[ $DRY_RUN == 1 ]]; then
      log "[dry-run] generaría la llave $scope"
      continue
    fi
    tmp=$(mktemp -d)
    ssh-keygen -q -t ed25519 -N '' -C "hangar-$scope" -f "$tmp/key"
    line=$(printf 'command="sudo -u %s /opt/hangar/current/bin/ci-gate --scope=%s",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding %s' "$APPS_USER" "$scope" "$(cat "$tmp/key.pub")")
    printf '%s\n' "$line" >>"$ak"
    printf '\nLlave privada de deploy "%s". Cópiala ahora al secret de GitHub (no se vuelve a mostrar):\n' "$scope"
    printf 'HANGAR_KEY %s\n' "$scope"
    cat "$tmp/key"
    shred -u "$tmp/key" 2>/dev/null || rm -f "$tmp/key"
    rm -rf "$tmp"
  done
  if [[ $DRY_RUN != 1 ]]; then
    chown "$DEPLOY_USER:$DEPLOY_USER" "$ak"
    chmod 600 "$ak"
  fi
}

ensure_server_secrets() {
  step "Secretos del servidor"
  local key=/etc/hangar/secrets/infra-push.key
  if [[ ! -f $key ]]; then
    mark_changed
    if [[ $DRY_RUN == 1 ]]; then
      log "[dry-run] generaría $key"
    else
      ssh-keygen -q -t ed25519 -N '' -C "hangar-infra-$SERVER_NAME" -f "$key"
      chmod 600 "$key" "$key.pub"
      printf '\nLlave pública para el repo infra-%s (agrégala como deploy key con escritura):\n' "$SERVER_NAME"
      cat "$key.pub"
    fi
  fi
  local age_key=/etc/hangar/secrets/backup.age.key
  if [[ ! -f $age_key ]]; then
    mark_changed
    if [[ $DRY_RUN == 1 ]]; then
      log "[dry-run] generaría $age_key"
    else
      (umask 077 && age-keygen -o "$age_key" 2>/dev/null)
      chmod 600 "$age_key"
      log "clave age creada en $age_key: guarda una copia en tu gestor de contraseñas (sudo cat $age_key)"
    fi
  fi
}

show_known_hosts() {
  local host_key=/etc/ssh/ssh_host_ed25519_key.pub ip
  [[ -r $host_key ]] || return 0
  ip=$(hostname -I 2>/dev/null | awk '{print $1}')
  printf '\nValor para el secret <SERVIDOR>_KNOWN_HOSTS:\n%s %s\n' "${ip:-<ip-del-servidor>}" "$(awk '{print $1" "$2}' "$host_key")"
}
