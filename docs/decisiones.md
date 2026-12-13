# Registro de decisiones

Decisiones tomadas durante la construcción que no estaban definidas en `docs/plan.md` ni en `docs/especificacion.md`. Formato en `CLAUDE.md`, sección "Registro de decisiones". La más reciente va al final.

## D-000 – Nombre del sistema
- Fecha: 2026-12-13
- Hito: antes de M0
- Contexto: el sistema necesitaba un nombre para el repo y para el comando.
- Decisión: **Hangar** (by The Difference). Repo `hangar`, comando `hangar` y rutas `/opt/hangar`, `/etc/hangar`, `/var/lib/hangar`.
- Alternativas descartadas: `delta` (choca con la herramienta git-delta), `tdf`, `diff` y `shift` (ya son comandos del sistema), `vps-kit` (nombre de trabajo, genérico).

## D-001 – Documentos dentro de `docs/`
- Fecha: 2026-12-13
- Hito: M0
- Contexto: los documentos estaban en la raíz del repo, pero `CLAUDE.md` y la guía (estructura del repo) los ubican en `docs/`.
- Decisión: se movieron a `docs/` con `git mv`, conservando su historial.
- Alternativas descartadas: dejarlos en la raíz y corregir las referencias (contradice la estructura definida en la guía).

## D-002 – TypeScript 6.0 en lugar de 7
- Fecha: 2026-12-13
- Hito: M0
- Contexto: la última versión de TypeScript es la 7, pero `typescript-eslint` solo admite TypeScript `<6.1`.
- Decisión: se fija `typescript@6.0.x`. Se sube cuando `typescript-eslint` admita la 7.
- Alternativas descartadas: TypeScript 7 sin reglas de ESLint para TypeScript (perdería el lint de tipos).

## D-003 – ShellCheck del sistema, no del paquete npm
- Fecha: 2026-12-13
- Hito: M0
- Contexto: el paquete npm `shellcheck` descarga el binario con dependencias que tienen vulnerabilidades críticas de extracción de archivos.
- Decisión: `npm run lint` usa `shellcheck` del PATH. Si no está, lo omite con un aviso; en `ci.yml` se instala con apt y `HANGAR_LINT_STRICT=1` hace que su ausencia sea un error. En la VM se instala con apt.
- Alternativas descartadas: el paquete npm (vulnerable) o exigir ShellCheck en el PC (la guía lo marca como opcional).

## D-004 – actionlint como WASM desde npm
- Fecha: 2026-12-13
- Hito: M0
- Contexto: `actionlint` es un binario de Go; hacía falta que corriera igual en Windows, macOS y Linux sin instalar nada.
- Decisión: se usa el paquete npm `actionlint` (compilado a WASM) desde `dev/lint.mjs`. Su lista de etiquetas de runners es antigua, así que los workflows usan `ubuntu-latest`.
- Alternativas descartadas: descargar el binario según el sistema (más código y otra descarga sin verificar).

## D-005 – Administrador de la VM de desarrollo
- Fecha: 2026-12-13
- Hito: M0
- Contexto: el hardening de SSH deja `AllowUsers <admin_user> deploy`. Multipass entra a la VM por SSH con el usuario `ubuntu`, así que un admin distinto la dejaría inaccesible.
- Decisión: `dev/server.dev.yml` usa `admin_user: ubuntu`. Las llaves privadas de deploy que el instalador muestra una vez se capturan en `dev/keys/` con `npm run vm -- install` (marcador `HANGAR_KEY <alcance>` antes de cada llave).
- Alternativas descartadas: crear un usuario `admin` aparte en la VM (habría que copiarle la llave de Multipass y el acceso se rompería al recrear la VM).

## D-006 – `updates.source` local para desarrollo
- Fecha: 2026-12-13
- Hito: M0
- Contexto: M8 exige probar `self-update` entre dos versiones locales, sin GitHub.
- Decisión: además de `github:<owner>/<repo>`, `updates.source` acepta `dir:<ruta>` con los paquetes `hangar-<versión>.tar.gz` y `SHA256SUMS`. La VM usa `dir:/home/ubuntu/hangar/dist/releases`.
- Alternativas descartadas: un servidor HTTP falso en la VM (más piezas sin aportar a la prueba).
