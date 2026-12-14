#!/usr/bin/env bash
# Prepara un repo de proyecto para desplegar con Hangar (plan 1.6, especificación 6):
# crea los environments `production` (con revisor obligatorio) y `auto`, y carga los secrets.
# Se ejecuta en tu PC con la CLI `gh` autenticada. `hangar ci setup <app>` muestra los valores.
#
# Uso:
#   scripts/setup-github-repo.sh <owner/repo> <servidor> [opciones]
#
# Opciones (cada secret se carga solo si se indica su valor):
#   --host <ip-o-dominio>          <SERVIDOR>_HOST
#   --port <puerto>                <SERVIDOR>_PORT
#   --known-hosts-file <archivo>   <SERVIDOR>_KNOWN_HOSTS
#   --key-file <archivo>           <SERVIDOR>_DEPLOY_KEY (llave standard)
#   --protected-key-file <archivo> <SERVIDOR>_DEPLOY_KEY_PROTECTED (environment production)
#   --reviewer <usuario>           Revisor de production (por defecto, tu usuario de gh)
#   --dry-run                      Muestra lo que haría sin cambiar nada
#
# Si HOST, PORT, KNOWN_HOSTS y DEPLOY_KEY ya son secrets de la organización, no los indiques:
# solo hace falta la llave protegida, que GitHub no permite a nivel de organización.
set -euo pipefail

die() {
  printf 'Error: %s\n' "$*" >&2
  exit 2
}

usage() {
  sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'
  exit "${1:-0}"
}

[[ $# -ge 1 && ($1 == -h || $1 == --help) ]] && usage 0
[[ $# -ge 2 ]] || usage 2

REPO=$1
SERVER=$2
shift 2
HOST=''
PORT=''
KNOWN_HOSTS_FILE=''
KEY_FILE=''
PROTECTED_KEY_FILE=''
REVIEWER=''
DRY_RUN=0

while [[ $# -gt 0 ]]; do
  case $1 in
    --host) HOST=${2:?falta el valor de --host}; shift 2 ;;
    --port) PORT=${2:?falta el valor de --port}; shift 2 ;;
    --known-hosts-file) KNOWN_HOSTS_FILE=${2:?falta el archivo}; shift 2 ;;
    --key-file) KEY_FILE=${2:?falta el archivo}; shift 2 ;;
    --protected-key-file) PROTECTED_KEY_FILE=${2:?falta el archivo}; shift 2 ;;
    --reviewer) REVIEWER=${2:?falta el usuario}; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h | --help) usage 0 ;;
    *) die "opción desconocida: $1" ;;
  esac
done

[[ $REPO =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || die "repo inválido: $REPO (formato owner/repo)"
[[ $SERVER =~ ^[A-Za-z0-9_]{1,40}$ ]] || die "servidor inválido: $SERVER (usa el valor de 'server:' que muestra hangar ci setup)"
[[ -z $HOST || $HOST =~ ^[A-Za-z0-9.:-]{1,253}$ ]] || die "host inválido: $HOST"
[[ -z $PORT || $PORT =~ ^[0-9]{1,5}$ ]] || die "puerto inválido: $PORT"
[[ -z $REVIEWER || $REVIEWER =~ ^[A-Za-z0-9-]{1,39}$ ]] || die "usuario inválido: $REVIEWER"
for f in "$KNOWN_HOSTS_FILE" "$KEY_FILE" "$PROTECTED_KEY_FILE"; do
  [[ -z $f || -r $f ]] || die "no se puede leer $f"
done

PREFIX=${SERVER^^}

command -v gh >/dev/null 2>&1 || die "falta la CLI gh: https://cli.github.com"
gh auth status >/dev/null 2>&1 || die "gh no está autenticado: corre 'gh auth login'"

run() {
  if [[ $DRY_RUN == 1 ]]; then
    printf '[dry-run] %s\n' "$*"
  else
    "$@"
  fi
}

# Secret desde un archivo o un valor, siempre por la entrada estándar (nunca en los argumentos).
set_secret() {
  local name=$1 source=$2 value=$3
  shift 3
  if [[ $DRY_RUN == 1 ]]; then
    printf '[dry-run] gh secret set %s --repo %s %s\n' "$name" "$REPO" "$*"
    return
  fi
  if [[ $source == file ]]; then
    gh secret set "$name" --repo "$REPO" "$@" <"$value"
  else
    printf '%s' "$value" | gh secret set "$name" --repo "$REPO" "$@"
  fi
  printf '✓ secret %s\n' "$name"
}

printf 'Repo %s, servidor %s (secrets %s_*)\n' "$REPO" "$SERVER" "$PREFIX"

# 1. Environments
if [[ -z $REVIEWER ]]; then
  REVIEWER=$(gh api user --jq .login)
fi
REVIEWER_ID=$(gh api "users/$REVIEWER" --jq .id)
[[ $REVIEWER_ID =~ ^[0-9]+$ ]] || die "no se encontró el usuario $REVIEWER"

if [[ $DRY_RUN == 1 ]]; then
  printf '[dry-run] environment production con revisor %s\n' "$REVIEWER"
elif printf '{"reviewers":[{"type":"User","id":%s}]}' "$REVIEWER_ID" |
  gh api -X PUT "repos/$REPO/environments/production" --input - --silent 2>/dev/null; then
  printf '✓ environment production (revisor: %s)\n' "$REVIEWER"
else
  # Los revisores obligatorios en repos privados requieren un plan pagado de GitHub.
  gh api -X PUT "repos/$REPO/environments/production" --silent
  printf '! environment production creado SIN revisor obligatorio: tu plan de GitHub no lo permite en este repo.\n'
  printf '  Sin revisor, un push a la rama de prod despliega sin esperar aprobación.\n'
fi
run gh api -X PUT "repos/$REPO/environments/auto" --silent
[[ $DRY_RUN == 1 ]] || printf '✓ environment auto\n'

# 2. Secrets
missing=()
if [[ -n $HOST ]]; then set_secret "${PREFIX}_HOST" value "$HOST"; else missing+=("${PREFIX}_HOST"); fi
if [[ -n $PORT ]]; then set_secret "${PREFIX}_PORT" value "$PORT"; else missing+=("${PREFIX}_PORT"); fi
if [[ -n $KNOWN_HOSTS_FILE ]]; then set_secret "${PREFIX}_KNOWN_HOSTS" file "$KNOWN_HOSTS_FILE"; else missing+=("${PREFIX}_KNOWN_HOSTS"); fi
if [[ -n $KEY_FILE ]]; then set_secret "${PREFIX}_DEPLOY_KEY" file "$KEY_FILE"; else missing+=("${PREFIX}_DEPLOY_KEY"); fi
if [[ -n $PROTECTED_KEY_FILE ]]; then
  set_secret "${PREFIX}_DEPLOY_KEY_PROTECTED" file "$PROTECTED_KEY_FILE" --env production
else
  missing+=("${PREFIX}_DEPLOY_KEY_PROTECTED (environment production)")
fi

if [[ ${#missing[@]} -gt 0 ]]; then
  printf '\nNo se cargaron (si no son secrets de la organización, agrégalos):\n'
  printf '  - %s\n' "${missing[@]}"
fi
printf '\nListo. Agrega el workflow que muestra hangar ci setup y haz push.\n'
