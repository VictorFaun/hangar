#!/usr/bin/env bash
# Firewall con UFW (plan 1.1, paso 6).
# shellcheck shell=bash

# Puertos que hoy escuchan fuera de loopback (para no cortar apps que ya corren): todas las
# interfaces o una IP concreta. $1: t (TCP) o u (UDP).
public_listeners() {
  ss "-Hl${1}n" 2>/dev/null | awk '{print $4}' | sed -E 's/%[^:]+:/:/' |
    grep -Ev '^(127\.[0-9.]+|\[::1\]|\[::ffff:127\.[0-9.]+\]):' | grep -E ':[0-9]+$' |
    sed -E 's/.*:([0-9]+)$/\1/' | sort -un
}

ensure_firewall() {
  step "Firewall (ufw)"
  run ufw allow "$SSH_PORT/tcp" >/dev/null
  run ufw allow 80/tcp >/dev/null
  run ufw allow 443/tcp >/dev/null
  if ! ufw status | grep -q 'Status: active'; then
    # No cortar el servicio: los puertos públicos que ya se usan quedan abiertos, salvo MySQL.
    local port
    for port in $(public_listeners t); do
      case $port in
      22 | 80 | 443 | "$SSH_PORT") ;;
      3306 | 33060)
        warn "MySQL escucha en el puerto $port de todas las interfaces y el firewall lo bloquea desde fuera. Si otra app se conecta desde otro servidor: ufw allow from <ip> to any port $port proto tcp"
        ;;
      *)
        run ufw allow "$port/tcp" >/dev/null
        warn "el puerto $port escucha en todas las interfaces y queda abierto para no cortar el servicio. Ciérralo cuando migres esa app: ufw delete allow $port/tcp"
        ;;
      esac
    done
    for port in $(public_listeners u); do
      case $port in
      68 | 546 | 5353) ;; # cliente DHCP y mDNS: respuestas a pedidos del propio servidor
      *)
        run ufw allow "$port/udp" >/dev/null
        warn "el puerto UDP $port escucha fuera de loopback y queda abierto para no cortar el servicio. Ciérralo si no lo usas: ufw delete allow $port/udp"
        ;;
      esac
    done
  fi
  run ufw default deny incoming >/dev/null
  run ufw default allow outgoing >/dev/null
  if ! ufw status | grep -q 'Status: active'; then
    run ufw --force enable >/dev/null
    mark_changed
  fi
  log "abiertos: $SSH_PORT, 80 y 443"
  log "una app nueva fuera de hangar que necesite un puerto público: sudo ufw allow <puerto>/tcp (mejor detrás de Nginx)"
}
