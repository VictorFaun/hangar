#!/usr/bin/env bash
# Carpetas y permisos (especificación, sección 1) y /etc/hangar como repo git.
# shellcheck shell=bash

ensure_dirs() {
  step "Carpetas de hangar"
  ensure_dir /opt/hangar 755 root:root
  ensure_dir /etc/hangar 755 root:root
  ensure_dir /etc/hangar/apps 755 root:root
  ensure_dir /etc/hangar/nginx 755 root:root
  ensure_dir /etc/hangar/templates 755 root:root
  ensure_dir /etc/hangar/snippets 755 root:root
  # 711: Nginx (www-data) necesita leer los htpasswd por su ruta exacta; nadie más puede listar.
  ensure_dir /etc/hangar/secrets 711 root:root
  ensure_dir /etc/hangar/secrets/htpasswd 750 root:www-data
  # setgid: lo que escribe hangar-apps (state.json, audit.log) hereda el grupo hangar
  ensure_dir /var/lib/hangar 2770 root:hangar
  ensure_dir /var/lib/hangar/locks 2770 root:hangar
  ensure_dir /var/lib/hangar/tmp 2770 root:hangar
  ensure_dir /var/lib/hangar/legacy 700 root:root
  ensure_dir /srv/hangar 755 root:root
  ensure_dir /srv/hangar/apps 755 "$APPS_USER:$APPS_USER"
  ensure_dir /var/backups/hangar 750 root:hangar
  ensure_dir /var/www/hangar 755 root:root
  ensure_dir /var/www/hangar/acme 755 root:root
  ensure_dir /var/log/hangar 750 root:hangar
  local f
  for f in /var/lib/hangar/state.json /var/lib/hangar/audit.log; do
    if [[ ! -e $f ]]; then
      run install -m 660 -o root -g hangar /dev/null "$f"
      mark_changed
    elif [[ $DRY_RUN != 1 ]]; then
      chown root:hangar "$f"
      chmod 660 "$f"
    fi
  done
  if [[ $DRY_RUN != 1 && ! -s /var/lib/hangar/state.json ]]; then
    printf '{\n  "schema_version": 1,\n  "units": {}\n}\n' >/var/lib/hangar/state.json
  fi
}

ensure_etc_git() {
  step "Repo git de /etc/hangar"
  write_file /etc/hangar/.gitignore 644 root:root < <(printf '# Generado por hangar\nsecrets/\nsnippets/\n*.tmp\n')
  if [[ ! -d /etc/hangar/.git ]]; then
    run git -C /etc/hangar init -q -b main
    mark_changed
  fi
  if [[ $DRY_RUN != 1 ]]; then
    git -C /etc/hangar config user.name "hangar"
    git -C /etc/hangar config user.email "hangar@${SERVER_NAME}.local"
  fi
}

commit_etc() {
  local message=$1
  [[ $DRY_RUN == 1 ]] && return 0
  git -C /etc/hangar add -A
  if ! git -C /etc/hangar diff --cached --quiet; then
    git -C /etc/hangar commit -q -m "$message"
    log "commit en /etc/hangar: $message"
  fi
}
