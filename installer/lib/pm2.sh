#!/usr/bin/env bash
# nvm, Node de las apps y PM2 bajo el usuario hangar-apps (plan 1.1, pasos 9 y 10).
# shellcheck shell=bash

NVM_VERSION=v0.40.3
APPS_NODE_DEFAULT=24
APPS_HOME=/home/$APPS_USER
PM2_SERVICE=pm2-$APPS_USER

apps_node_bin() {
  local alias version
  alias=$(cat "$APPS_HOME/.nvm/alias/default" 2>/dev/null || true)
  version=$(find "$APPS_HOME/.nvm/versions/node" -maxdepth 1 -name "v${alias:-$APPS_NODE_DEFAULT}*" -printf '%f\n' 2>/dev/null | sort -V | tail -1)
  if [[ -n $version ]]; then printf '%s' "$APPS_HOME/.nvm/versions/node/$version/bin"; fi
  return 0
}

ensure_apps_node() {
  step "Node de las apps (nvm) y PM2"
  if [[ ! -s $APPS_HOME/.nvm/nvm.sh ]]; then
    as_apps git clone -q --depth 1 --branch "$NVM_VERSION" https://github.com/nvm-sh/nvm.git "$APPS_HOME/.nvm"
    mark_changed
  fi
  if [[ -z $(apps_node_bin) ]]; then
    # shellcheck disable=SC2016  # el script se evalúa en la shell de apps
    as_apps bash -c 'source "$HOME/.nvm/nvm.sh" && nvm install "$1" >/dev/null && nvm alias default "$1" >/dev/null' _ "$APPS_NODE_DEFAULT"
    mark_changed
  fi
  [[ $DRY_RUN == 1 && -z $(apps_node_bin) ]] && return 0
  local bin
  bin=$(apps_node_bin)
  [[ -n $bin ]] || die "no se encontró el Node de las apps"
  if [[ ! -x $bin/pm2 ]]; then
    as_apps env PATH="$bin:/usr/bin:/bin" npm install -g --no-fund --no-audit pm2
    mark_changed
  fi
  if [[ ! -d $APPS_HOME/.pm2/modules/pm2-logrotate ]]; then
    as_apps env PATH="$bin:/usr/bin:/bin" pm2 install pm2-logrotate
    as_apps env PATH="$bin:/usr/bin:/bin" pm2 set pm2-logrotate:max_size 10M
    as_apps env PATH="$bin:/usr/bin:/bin" pm2 set pm2-logrotate:retain 7
    mark_changed
  fi
  if [[ ! -f /etc/systemd/system/$PM2_SERVICE.service ]]; then
    run env PATH="$bin:$PATH" "$bin/pm2" startup systemd -u "$APPS_USER" --hp "$APPS_HOME"
    as_apps env PATH="$bin:/usr/bin:/bin" pm2 save --force
    # `pm2 install` dejó un daemon fuera de systemd. Si sigue vivo, el servicio no puede escribir su
    # PID y systemd lo da por fallido. Recién instalado no tiene apps: se cierra y lo levanta systemd.
    as_apps env PATH="$bin:/usr/bin:/bin" pm2 kill >/dev/null
    mark_changed
  fi
  if ! systemctl is-active --quiet "$PM2_SERVICE"; then
    run systemctl reset-failed "$PM2_SERVICE" 2>/dev/null || true
    run systemctl enable --now "$PM2_SERVICE"
  fi
  log "Node $("$bin/node" -v 2>/dev/null || echo '?') y PM2 para apps"
}
