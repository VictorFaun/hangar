# Especificación técnica de Hangar

Este documento fija los detalles exactos que el plan (`docs/plan.md`) describe a alto nivel: rutas, nombres, protocolos, formatos, códigos de salida y valores por defecto. Si el plan y esta especificación difieren en un detalle de implementación, manda esta especificación. Si algo no está en ninguno de los dos, se decide siguiendo las reglas de `CLAUDE.md` y se anota en `docs/decisiones.md`.

## 1. Rutas en el servidor

| Ruta | Dueño y permisos | Contenido |
| --- | --- | --- |
| `/opt/hangar/<versión>/` | root, 755 | Una versión instalada: `bin/`, `templates/`, `schema/`, `installer/`, `migrations/`, `panel/` |
| `/opt/hangar/<versión>/bin/hangar`, `ci-gate` | root, 755 | Scripts que ejecutan `hangar.js` y `ci-gate.js` (empaquetados con esbuild) con el runtime propio |
| `/opt/hangar/current` | symlink | Versión activa |
| `/opt/hangar/runtime/node-v26.<x>/` y `runtime/current` | root, 755 | Node propio de la herramienta |
| `/usr/local/bin/hangar` | symlink | Apunta a `/opt/hangar/current/bin/hangar` |
| `/etc/hangar/` | root, 755, repo git | `server.yml`, `apps/*.yml`, `nginx/*.conf` (snippets propios), `templates/` (plantillas propias), `.gitignore` |
| `/etc/hangar/snippets/` | root, 755 | Snippets activos generados por hangar. En `.gitignore` |
| `/etc/hangar/secrets/` | root, 700, **fuera de git** | Secretos del servidor (ver sección 7) |
| `/var/lib/hangar/` | root:hangar, 770 | `state.json`, `audit.log`, `locks/`, `legacy/`, `tmp/`, `panel/panel.db` (hangar-panel, 700) |
| `/srv/hangar/apps/<app>/<entorno>/` | hangar-apps, 750; grupo `www-data` con lectura en webs | Entorno de una app sola |
| `/srv/hangar/apps/<proyecto>/<entorno>/<componente>/` | igual | Entorno de un componente de proyecto |
| `…/releases/<release>/` | hangar-apps | Una release |
| `…/current` | symlink | Release activa |
| `…/shared/.env` | hangar-apps, 600 | Variables secretas del entorno |
| `…/shared/.env.migrate` | hangar-apps, 600 | Credenciales del usuario de migraciones. Nunca se enlaza en la release |
| `…/shared/ecosystem.config.cjs` | hangar-apps, 600 | Generado por hangar para PM2 (incluye variables) |
| `…/shared/logs/` | hangar-apps | Logs de PM2 |
| `…/shared/<carpeta>/` | hangar-apps, 750 | Carpetas de `shared_dirs` (archivos que sube la app). Cada release las enlaza en `<release>/<carpeta>` (D-117) |
| `/var/backups/hangar/<unidad>/<entorno>/` | root, 700 | `daily/`, `weekly/`, `snapshots/`, `env/`. Con `shared_dirs`, `daily/` y `weekly/` guardan también `<fecha>.files.tar.gz` |
| `/var/www/hangar/acme/` | root, 755 | Webroot de Certbot, común a todos los dominios |
| `/var/www/hangar/maintenance.html` | root, 644 | Página que se muestra al pausar |
| `/etc/nginx/sites-available/hangar-<vhost>.conf` | root | Vhost generado, enlazado en `sites-enabled` |
| `/etc/nginx/conf.d/hangar.conf` | root | Zonas `limit_req`, `map $http_upgrade $connection_upgrade`, `server_tokens off` |
| `/etc/sudoers.d/hangar`, `/etc/cron.d/hangar`, `/etc/fail2ban/jail.d/hangar.conf`, `/etc/logrotate.d/hangar` | root | Generados desde `templates/` |
| `/etc/letsencrypt/live/hangar-<vhost>/`, `/etc/ssl/hangar/hangar-<vhost>/` | root | Certificado de un entorno (Let's Encrypt o autofirmado) |
| `/var/log/nginx/hangar-<vhost>.access.log`, `.error.log` | root | Logs de Nginx de un entorno |
| `/home/hangar-apps/` | hangar-apps | nvm, Node de las apps y PM2 (servicio `pm2-hangar-apps`) |
| `/home/hangar-deploy/.ssh/authorized_keys` | hangar-deploy, 600 | Llaves de deploy con comando forzado |

Todo lo de hangar lleva `hangar` en la ruta o en el nombre, para distinguirlo de lo que ya hay en el servidor (D-101). Usuarios del sistema: `hangar-apps` (corre las apps y los deploys), `hangar-deploy` (recibe los deploys por SSH) y `hangar-panel` (panel-api, solo con el módulo del panel).

El grupo `hangar` lo forman `root`, `hangar-apps` y `hangar-deploy`. Permite que `hangar` corriendo como `hangar-apps` (deploys) escriba en `state.json`, `audit.log` y `locks/`.

## 2. Nombres

**Unidad**: lo que se despliega. En una app sola es `<app>`; en un proyecto es `<proyecto>-<componente>`. Las rutas usan `<proyecto>/<entorno>/<componente>`, pero todos los demás nombres usan la unidad.

| Elemento | Formato | Ejemplo |
| --- | --- | --- |
| Nombre de app, proyecto o entorno | `^[a-z][a-z0-9-]{0,30}$` | `api-tienda`, `qa` |
| Nombre de componente | `^[a-z][a-z0-9]{0,15}$` | `api`, `web` |
| Referencia en comandos | `<app>@<entorno>` o `<proyecto>/<componente>@<entorno>` | `clinica/api@qa` |
| Vhost y proceso PM2 | `<unidad>-<entorno>` | `api-tienda-prod`, `clinica-api-qa` |
| Archivo del vhost, logs de Nginx, `--cert-name` | `hangar-<unidad>-<entorno>` | `hangar-api-tienda-prod` |
| Zona `limit_req` | `hangar_<unidad>_<entorno>` con `-` cambiado por `_` | `hangar_api_tienda_prod` |
| Release | `YYYYMMDD-HHMMSS-<sha7>` en UTC | `20261213-183005-a1b2c3d` |
| Base de datos | El valor de `database`, `^[a-z][a-z0-9_]{0,63}$` | `tienda_qa` |
| Usuario MySQL de la app | `<base>_app` | `tienda_qa_app` |
| Usuario MySQL de migraciones | `<base>_mig` | `tienda_qa_mig` |
| Snapshot antes de migrar | `pre-<release>.sql.gz` | `pre-20261213-183005-a1b2c3d.sql.gz` |
| Backup diario | `YYYYMMDD.sql.gz` | `20261213.sql.gz` |

Los usuarios MySQL tienen un máximo de 32 caracteres. Si `<base>_app` lo supera, la base se recorta a 23 caracteres y se agrega `_` más 4 caracteres de un hash de la base completa, antes del sufijo.

Los ejemplos del plan con otros formatos de release (`20261213-1830-a1b2c3`) o de usuario (`api-tienda`) son ilustrativos; mandan los de esta tabla.

## 3. Resolución de la configuración

Orden de herencia para cada campo de un entorno, de menor a mayor prioridad:

1. Valor por defecto de hangar (tablas del plan, sección 1.2).
2. `server.yml` (bloques `nginx`, `backups`).
3. `defaults` de la app o proyecto.
4. Campos del componente (en proyectos).
5. El bloque del entorno.
6. El bloque del componente dentro del entorno (`environments.prod.api: {...}`).

Los mapas (`vars`, `nginx`, `public_config`, `backups`) se fusionan clave por clave. Las listas (`aliases`, `cors_origins`, `allow_ips`) se reemplazan completas.

**Dominios con `base_domain`** (proyectos):

- En `prod`: el componente llamado `web` recibe `<base>`; cualquier otro, `<componente>.<base>`.
- En otro entorno: `web` recibe `<entorno>.<base>`; cualquier otro, `<entorno>-<componente>.<base>`.
- Si el proyecto no tiene componente `web`, todos usan la forma `<componente>.<base>` o `<entorno>-<componente>.<base>`.
- `domains.<componente>` en el entorno reemplaza el valor generado.

**`routing: same-domain`**: los componentes de tipo `api` no reciben dominio propio (salvo que se fije en `domains`). Se sirven bajo el dominio del componente `web` en la ruta `api_path` (por defecto `/api`). Si hay más de un componente `api`, cada uno necesita su propio `path` en su bloque de componente; si no, es un error de validación.

**`api_paths`** (D-118), en un proyecto same-domain con una sola API: lista de rutas (`[/api/v1, /uploads, /socket.io]`) que van a la API **sin quitarles el prefijo**: la API recibe `/api/v1/x` tal cual. No se combina con `api_path` ni con `path` en la API. Cada ruta lleva `location = <ruta>` y `location ^~ <ruta>/`; las `nginx.locations` de la API son rutas del dominio y tienen que caer dentro de alguna de `api_paths`. `${api.url}` es `https://<dominio web>`.

**`shared_dirs`** (D-117), solo en APIs (app o componente): carpetas relativas a la release que se conservan entre deploys (`[uploads, storage/private]`). Viven en `shared/<carpeta>`; `apply` las crea y cada release las enlaza antes de instalar dependencias y migrar. Si el paquete trae esa carpeta, se reemplaza por el enlace (con aviso si tenía archivos). No pueden ser `logs`, `node_modules`, `.env`, `.env.migrate` ni `.hangar-node`, ni una dentro de otra. Los backups diarios (si `backups.daily`) guardan un `tar.gz` con ellas. `db clone`, `env add --copy-data` y `db restore` no copian ni devuelven archivos, y lo avisan (`files_note` en `--json`).

**`redirect_except`** (D-119), campo de entorno (en un proyecto, mapa por componente como `aliases`): rutas que los alias que redirigen siguen sirviendo igual que el dominio principal, para clientes que todavía usan el dominio viejo (una app móvil, un service worker). El server de los alias copia las locations del principal que corresponden a esas rutas (o la que las contiene) y redirige lo demás con 301. Sin alias que redirigen, avisa y no hace nada.

**Valores por defecto de una web estática** (D-120): `Cache-Control: no-cache` en `/index.html`, el archivo de `public_config`, `/sw.js`, `/ngsw-worker.js`, `/ngsw.json` y `/manifest.webmanifest`; `.mjs` como `application/javascript` y `.webmanifest` como `application/manifest+json`; los archivos ocultos (`/.git`, `/.env`…) responden 404, salvo `/.well-known/`.

**Referencias**, válidas solo dentro de `public_config` y `vars`:

| Referencia | Valor |
| --- | --- |
| `${<componente>.url}` | `https://<dominio del componente en ese entorno>`, o `https://<dominio web><path>` con same-domain |
| `${<componente>.domain}` | El dominio del componente en ese entorno |
| `${env.name}` | Nombre del entorno |

Una referencia a un componente inexistente es un error de validación.

**`cors_origins: auto`**: los orígenes `https://` de todos los componentes `static` del mismo entorno, incluidos sus `aliases`.

**Entorno `prod`**: `protected: true` por defecto. Cualquier otro entorno: `protected: false`, `noindex` activo y `backups.daily: false`, salvo que se indique otra cosa.

## 4. Puertos

- Rango por defecto 3001–3999, configurable en `server.yml`.
- `port: auto` asigna el primer puerto libre del rango en el primer `apply` y lo guarda en `state.json`. No cambia en applies posteriores.
- Un `port` fijo puede estar fuera del rango (entre 1024 y 65535), pero no puede repetirse.
- Al quitar un entorno, su puerto se libera.
- Antes de asignar se verifica también que ningún proceso escucha en ese puerto (por las apps adoptadas que aún no se migran).

## 5. Protocolo de `ci-gate`

`authorized_keys` del usuario `hangar-deploy`:

```
command="sudo -u hangar-apps /opt/hangar/current/bin/ci-gate --scope=standard",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding ssh-ed25519 AAAA... hangar-standard
command="sudo -u hangar-apps /opt/hangar/current/bin/ci-gate --scope=protected",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding ssh-ed25519 BBBB... hangar-protected
```

Además, cada app puede tener sus propias llaves (`hangar ci keys <app>`, D-110), con `--app=<app>` en el comando forzado:

```
command="sudo -u hangar-apps /opt/hangar/current/bin/ci-gate --scope=standard --app=api-tienda",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding ssh-ed25519 CCCC... hangar-standard-api-tienda
```

`/etc/sudoers.d/hangar` permite a `hangar-deploy` ejecutar como `hangar-apps` exactamente esas líneas de comando: `--scope` fijo y, en las llaves de una app, `--app=<app>`. `ci-gate` rechaza con código 2 cualquier otro argumento y `--app` fuera de `^[a-z][a-z0-9-]{0,30}$`. El deploy completo corre como `hangar-apps`: no necesita root.

`ci-gate` lee el pedido desde `SSH_ORIGINAL_COMMAND`. Comandos:

| Comando | Entrada estándar | Respuesta |
| --- | --- | --- |
| `ping` | — | Versión de hangar |
| `resolve <unidad-ref> <rama> [entorno]` | — | JSON: entornos destino, si alguno es protegido y qué *environment* de GitHub usar (`production` o `auto`) |
| `deploy <unidad-ref> <commit> <rama> <repo> [entorno]` | Paquete `.tar.gz` | Salida del deploy y una línea final `HANGAR_RESULT <json>` |

`<unidad-ref>` es `<app>` o `<proyecto>/<componente>`.

Validación de argumentos (cualquier otro valor se rechaza con código 2):

- `commit`: `^[0-9a-f]{7,40}$`
- `rama`: `^[A-Za-z0-9._/-]{1,100}$`
- `repo`: `^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`, comparado sin distinguir mayúsculas con el `repo` del registro
- `entorno`: nombre válido y existente en la unidad

Reglas:

- Sin `entorno`: destinos = entornos de la unidad con `branch` igual a la rama y `deploy` distinto de `manual`.
- Con `entorno`: ese entorno, aunque sea `manual`. Su `branch`, si la tiene, debe coincidir con la rama.
- Un destino protegido con `--scope=standard` se rechaza con código 4.
- Con `--app=<app>`, `resolve` y `deploy` de otra app se rechazan con código 4 ("esta llave es de <app>"). `ping` responde igual.
- El paquete se guarda primero en `/var/lib/hangar/tmp/` con un máximo de 500 MB. Se extrae rechazando rutas absolutas, `..`, enlaces simbólicos o duros que apunten fuera de la release, y archivos de dispositivo.

Códigos de salida:

| Código | Significado |
| --- | --- |
| 0 | Éxito |
| 1 | Error inesperado |
| 2 | Pedido inválido |
| 3 | Ningún entorno destino |
| 4 | Prohibido: repo distinto o llave sin alcance |
| 5 | Deploy fallido y revertido |
| 6 | Migración fallida; la versión activa sigue |
| 7 | Entorno bloqueado por otro deploy más de 10 minutos |

## 6. Workflows de deploy y GitHub

Cada repo de app tiene un workflow **completo**, que `hangar ci setup <unidad>` arma desde `templates/ci/deploy-api.yml` o `templates/ci/deploy-static.yml` (o desde una copia en `/etc/hangar/templates/ci/`). No usa nada del repo de hangar: ese repo sirve solo para instalar y actualizar hangar (D-107).

**Estructura** (tres jobs):

1. `build`: checkout, instalación, pruebas (API) o build (web), empaquetado y subida como artefacto de GitHub.
2. `resolve`: con la llave `standard`, llama a `ci-gate resolve` y expone sus salidas, entre ellas `github_environment`.
3. `deploy`: corre con `environment: ${{ needs.resolve.outputs.github_environment }}`. Descarga el artefacto y lo envía con la llave protegida si el destino es protegido, o con la `standard` si no.

**Disparadores**: `push` a las ramas de los entornos automáticos (con `paths: [<componente>/**]` en un repo compartido) y `workflow_dispatch` con el input `environment` (destino manual).

**Ajustes** (bloque `env:` al principio del archivo). Salen de la sección `ci:` del registro de la unidad (D-116), que se cambia con `hangar ci config` o con el asistente de Conectar repo en el panel; así regenerar el archivo no los pierde. Editarlos en el repo también funciona, hasta la próxima vez que se regenere:

| Variable | Workflow | Por defecto | Uso |
| --- | --- | --- | --- |
| `HANGAR_WORKFLOW` | ambos | revisión actual | Revisión del workflow; no se edita |
| `HANGAR_WORKING_DIRECTORY` | ambos | `.` (o el componente en un repo compartido) | Carpeta del proyecto dentro del repo |
| `HANGAR_NODE` | ambos | `node` del registro | Node para build y pruebas |
| `HANGAR_TEST_COMMAND` | api | `npm test --if-present` | Pruebas antes de desplegar |
| `HANGAR_BUILD` | static | `true` | `false` si el repo trae la carpeta compilada |
| `HANGAR_BUILD_COMMAND` | static | `npm run build` | — |
| `HANGAR_OUTPUT` | static | `www` | Carpeta compilada (Angular moderno suele ser `dist/<proyecto>/browser`) |

El servidor, la app y el componente quedan escritos en el archivo.

**Sección `ci:` del registro** (D-116, opcional, en la app o en cada componente de un proyecto):

| Campo | Tipo | Variable |
| --- | --- | --- |
| `build` | web | `HANGAR_BUILD` |
| `build_command` | web | `HANGAR_BUILD_COMMAND` |
| `output` | web | `HANGAR_OUTPUT` |
| `working_directory` | ambos | `HANGAR_WORKING_DIRECTORY` |
| `test_command` | api | `HANGAR_TEST_COMMAND` |

Las carpetas son relativas al repo, sin `..` (`^(\.|(?!.*\.\.)[A-Za-z0-9_@-][A-Za-z0-9._@/-]{0,199})$`); los comandos son de una línea, de hasta 500 caracteres y sin `${{`, para que GitHub no los lea como expresiones. Los valores van en el workflow entre comillas dobles de JSON.

`hangar ci config <app>|<proyecto>/<componente> [--build true|false] [--build-command <c>] [--output <carpeta>] [--working-directory <carpeta>] [--test-command <c>] [--node <versión>] [--branch <entorno>=<rama>]… [--reset <campo>]… [--stdin] [--dry-run] [--json]`: sin opciones muestra los valores y la rama de cada entorno. `--branch` escribe la rama en la capa más específica de la unidad (el entorno de la app, o el bloque del componente en ese entorno); con la rama vacía la quita. `--node` solo en webs: en una API la versión de Node es también la del servidor y se cambia con `hangar edit`. Con `--stdin` lee `{"ci":{…},"node":"…","branches":{…}}`; es lo que usa el panel (`null` vuelve un campo al valor por defecto). No necesita `apply`. Desde el panel: admin, y código TOTP si cambia una rama.

**Revisión del workflow**: el paso que envía a `ci-gate` agrega `--workflow=<revisión>` al pedido `deploy`. `ci-gate` guarda por entorno la revisión y el repo en `/var/lib/hangar/workflows.json` (sin `--workflow`, revisión 1: el workflow corto que llamaba a los reutilizables). `hangar doctor` avisa las apps cuya revisión es menor que la actual, para regenerar el archivo con `ci setup`.

**Secrets** (por servidor; pueden ser de organización o de repo):

- `<SERVIDOR>_HOST`, `<SERVIDOR>_PORT`, `<SERVIDOR>_KNOWN_HOSTS`, `<SERVIDOR>_DEPLOY_KEY`.
- `<SERVIDOR>_DEPLOY_KEY_PROTECTED`: **secreto del environment `production` de cada repo de proyecto**. GitHub no permite secretos de environment a nivel de organización, así que va en cada repo.

`<SERVIDOR>` es el nombre del servidor en mayúsculas, con `_` en lugar de `-`, y va escrito en el workflow.

**Llaves**: `<SERVIDOR>_DEPLOY_KEY` y `<SERVIDOR>_DEPLOY_KEY_PROTECTED` llevan las llaves propias de la app (`hangar ci keys <app>`), que solo sirven para desplegar esa app. Las del servidor (las que mostró el instalador) siguen sirviendo para cualquier app. `ci setup` dice si la app ya tiene llaves propias y cuándo llegó su último deploy desde GitHub.

**Environments de cada repo de proyecto**: `production` (con revisores obligatorios y el secreto protegido) y `auto` (sin reglas). `scripts/setup-github-repo.sh <owner/repo> <servidor>` los crea con la CLI `gh`, y `hangar ci setup <unidad>` muestra exactamente qué ejecutar.

**Tags**: los workflows no dependen de tags del repo de hangar. `release.yml` publica la versión y su paquete; ya no mueve `v1`.

## 7. Secretos del servidor

Todos en `/etc/hangar/secrets/` (root, 700; archivos 600), fuera de git:

| Archivo | Contenido |
| --- | --- |
| `telegram.token` | Token del bot de alertas |
| `smtp.password` | Contraseña SMTP para alertas por email |
| `rclone.conf` | Configuración de rclone, incluida la contraseña del remoto `crypt` |
| `backup.age.key` | Clave `age` para cifrar copias locales de `.env` |
| `infra-push.key` | Llave SSH con escritura solo sobre el repo `infra-<servidor>` |
| `github.token` | Opcional: token de solo lectura si el repo `hangar` es privado (para `self-update`) |
| `htpasswd/<vhost>` | Usuarios de `basic_auth` |

`hangar secret list | set <nombre> [--stdin] | unset <nombre>` maneja solo `github.token`, `smtp.password` y `telegram.token` (D-108): `set` lee el valor de la entrada estándar (o lo pide sin mostrarlo), escribe el archivo con 600 y deja una línea en `audit.log` sin el valor; `list` dice cuáles están cargados, nunca los valores. Cambiar `github.token` hace que el próximo `doctor` vuelva a consultar la última versión. El panel usa estos mismos comandos (admin y código TOTP). Los demás secretos de la tabla siguen fuera del panel.

Las llaves privadas de deploy (`standard` y `protected`) **no** se guardan en el servidor: el instalador las genera, muestra la privada una sola vez para copiarla a GitHub y deja solo la pública en `authorized_keys`. `hangar ci rotate-keys` genera un par nuevo de las llaves del servidor, sin tocar las de cada app.

`hangar ci keys <app> [--yes]` (D-110) crea las dos llaves propias de una app y devuelve las privadas una sola vez. Si la app ya tenía, las reemplaza (con `--yes`, o confirmando en la terminal): las anteriores dejan de servir y los otros repos no cambian. `hangar remove <app>` borra sus llaves. Desde el panel: admin, código TOTP y, para reemplazar, el nombre de la app escrito.

`basic_auth` se maneja con `hangar basic-auth set|remove <ref>@<entorno> <usuario>`.

## 8. Variables de entorno de las apps

- `shared/.env` tiene un bloque generado y uno del usuario, con estos marcadores exactos:
  ```
  # --- hangar: generado, no editar ---
  NODE_ENV=production
  APP_ENV=<entorno>
  PORT=<puerto>
  APP_URL=https://<dominio>
  DB_HOST=127.0.0.1
  DB_PORT=3306
  DB_NAME=<base>
  DB_USER=<base>_app
  DB_PASSWORD=<32 caracteres aleatorios>
  # --- tus variables ---
  ```
- `hangar` arma el `ecosystem.config.cjs` con: el `.env` completo + `vars` del registro (con referencias resueltas). Si una clave aparece en ambos, gana `vars`, y `hangar validate` lo advierte.
- El ecosystem lleva `exp_backoff_restart_delay: 100`: si la app se cae al arrancar, PM2 espera 0,1 s, ×1,5 en cada caída, con tope de 15 s (D-123).
- PM2 recibe las variables desde el ecosystem; las apps no necesitan `dotenv`, aunque pueden usarlo sin conflicto.
- `.env.migrate` tiene `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER=<base>_mig` y `DB_PASSWORD`. El comando de migración recibe el `.env` del entorno con esas claves reemplazadas.
- Webs: `public_config` se escribe en `public_config_path` dentro de la release (por defecto `assets/config.json`; configurable para Angular 17+ con carpeta `public/`).

## 9. MySQL

- Administración como `root` por socket (`auth_socket`, el valor por defecto en Ubuntu). No se guarda contraseña de root.
- Usuario de la app: `SELECT, INSERT, UPDATE, DELETE, EXECUTE, CREATE TEMPORARY TABLES, LOCK TABLES` sobre `<base>.*`, creado para `localhost` y `127.0.0.1`.
- Usuario de migraciones: `ALL PRIVILEGES` sobre `<base>.*`, sin `GRANT OPTION`.
- Si la base ya existe y no es de hangar (no figura en `state.json`), `apply` se detiene. Con `--takeover` (apps que se pasan a hangar) se usa: nunca se borra ni se altera, solo se crean los usuarios y permisos, y queda `db_adopted: true` (D-099).
- Si los usuarios `<base>_app` o `<base>_mig` ya existen y la base no es de hangar, `apply` se detiene siempre (con o sin `--takeover`): cambiarles la contraseña cortaría a quien los usa.
- `hangar new` no usa una base que ya existe fuera de hangar ni la de otra app del registro: se detiene y pide otro nombre (`--database <entorno>=<base>`, o el asistente lo pregunta), con una sugerencia libre (`<base>_2`…). Nunca lo cambia por su cuenta.
- `mysqldump --single-transaction --routines --triggers --set-gtid-purged=OFF`, comprimido con gzip.
- Ejecutor SQL incluido (`tool: sql`): aplica `migrations/*.sql` en orden alfabético; registra nombre, checksum y fecha en `_hangar_migrations`. Si cambia el checksum de una migración ya aplicada, falla con un mensaje claro.

## 10. Tareas programadas

Todas en `/etc/cron.d/hangar`, como root, llamando a `hangar`:

| Tarea | Cuándo |
| --- | --- |
| Backups diarios | `backups.hour` de `server.yml` (por defecto 03:00) |
| Reset de entornos con `reset` | `schedules.reset` (por defecto 04:00; `weekly` = domingo) |
| Push de configuración a `infra-<servidor>` | 04:30 |
| `hangar doctor` | Cada hora, minuto 17 |
| Limpieza de `tmp/` y releases sobrantes | 05:00 |

Las horas usan `server.timezone`. Los registros de `audit.log` y los nombres de release usan UTC.

## 11. Comportamiento de `hangar`

- Todas las salidas para personas en español. `--json` da una salida estable para el panel y los scripts.
- Códigos de salida: 0 éxito, 1 error inesperado, 2 uso o configuración inválida, 3 recurso inexistente, 4 operación prohibida, 5 operación fallida y revertida.
- Confirmaciones: los comandos destructivos piden confirmación interactiva. `--yes` la omite, salvo en entornos protegidos, que exigen `--confirm <nombre-de-la-app>`.
- `hangar backup delete <ref> <daily|weekly|snapshot|env> <archivo>` y `hangar release delete <ref> <release>` borran un respaldo local o una release guardada (D-124). La release activa se rechaza con código 4.
- Cada acción que cambia algo escribe una línea JSON en `audit.log`: fecha UTC, origen (`cli`, `ci`, `panel`, `cron`), usuario, comando, argumentos (sin secretos) y resultado.
- `hangar` se ejecuta como root, salvo `deploy`, `promote`, `migrate` y `rollback`, que pueden correr como `hangar-apps`.

## 12. Alertas

```yaml
alerts:
  channel: telegram        # telegram | email | both | none
  telegram:
    chat_id: "123456"
  email:
    to: tu@correo.cl
    from: vps@tudominio.cl
    smtp_host: smtp.tudominio.cl
    smtp_port: 587
    smtp_user: vps@tudominio.cl
```

`hangar alert test` envía un mensaje de prueba. Se implementan los dos canales.

### Estado del servidor: `doctor` y `report`

- `hangar doctor`: las revisiones, una por línea (`✓` bien, `!` aviso, `✗` problema). Sale con 1 si hay algún problema. Solo `doctor --alert` (cron) guarda los reinicios vistos de cada proceso: una consulta a mano o desde el panel no mueve esa base, así la alerta sigue viendo los reinicios desde su última revisión.
- `hangar report` (D-111): informe completo en texto plano para revisar o compartir. Trae versiones, recursos, módulos, la revisión de doctor (problemas primero), los avisos de configuración, cada app con su repo, si tiene llaves propias, su último deploy desde GitHub y el estado de cada entorno, el último backup y los errores y reversiones de `audit.log` de los últimos 7 días (hasta 15). Nunca incluye secretos, llaves ni valores de `.env`. Sale con 0. Con `--json` trae los mismos datos, más `summary` (el texto de doctor) y `text` (el informe).
- El panel muestra los dos en la página **Estado**, para todos los roles, con botones para copiar el resumen y el informe.

### Medidas de seguridad (D-112, D-113)

Seis medidas, cada una opcional, en `server.yml`. hangar no activa ninguna si no se elige:

```yaml
security:                  # sin la sección, hangar no toca ninguna
  ssh_keys_only: true      # PasswordAuthentication no
  ssh_root_key_only: true  # PermitRootLogin prohibit-password
  ssh_max_tries: true      # MaxAuthTries 3
  firewall: true           # ufw activo
  fail2ban: true           # servicio fail2ban activo
  auto_updates: true       # unattended-upgrades (20auto-upgrades con Unattended-Upgrade "1")
```

- Valores: `true` (activada), `false` (apagada) o sin la clave (sin elegir). Sin elegir, hangar no la toca: queda como la tenga el servidor (Ubuntu, por ejemplo, suele traer las actualizaciones automáticas activas) y, si no está activa, hangar la recomienda. Si `01-hangar.conf` de una versión anterior ya tenía la línea de una medida sin elegir, se conserva.
- El instalador no instala fail2ban ni unattended-upgrades; `ufw` sí (instalarlo no lo enciende). Activar `fail2ban` o `auto_updates` instala el paquete si falta (`apt-get install`); activar fail2ban escribe además `/etc/fail2ban/jail.d/hangar.conf`.
- `true` escribe en `01-hangar.conf` `PasswordAuthentication no` y `KbdInteractiveAuthentication no`, `PermitRootLogin prohibit-password` o `MaxAuthTries 3`. `false` escribe el valor contrario (`PasswordAuthentication yes`, `PermitRootLogin yes`) o quita la línea (`MaxAuthTries`). `Port` se escribe siempre que `server.ssh_port` no sea 22. Si no queda ninguna línea, se borra el archivo.
- Nunca se aplica un cambio que deje al admin sin poder entrar por SSH: `security set` lo rechaza con código 4 y `security apply` (y el instalador) lo salta con un aviso. Antes de recargar SSH se corre `sshd -t`; si falla, `01-hangar.conf` y `server.yml` vuelven a como estaban.
- `hangar security list`: cada medida con qué hace, por qué se recomienda, lo que conviene saber, si está activa (según `sshd -T`, `ufw status`, `systemctl` y `20auto-upgrades`), lo elegido (`setting`: `default`, `on` u `off`), si se recomienda activarla (`recommended`: inactiva y sin elegir) y el comando que la cambia (`command`).
- `hangar security set <medida> on|off [--check] [--yes]`: con `--check` muestra lo que haría (`actions`), lo que puede afectar (`warnings`) y si está bloqueado (`blocked`), sin cambiar nada. Con avisos y sin `--yes`, pregunta en una terminal o sale con 4. Escribe `server.yml`, aplica solo esa medida (las tres de SSH se aplican juntas), queda en `audit.log` como `security set` y hace commit en `/etc/hangar`.
- `hangar security apply [--dry-run]`: aplica las elegidas en `server.yml` y no toca las demás; al final nombra las recomendadas sin activar. El instalador lo hace con `hangar internal security` (no en `--upgrade`).
- `doctor`: una medida activada (`true`) que no funciona es un error; las recomendadas sin activar son un aviso (`seguridad: se recomienda activar …`); las apagadas a propósito (`false`) no son un aviso. `report` trae una sección `== Seguridad ==`.
- Panel: página **Seguridad**, que ven todos los roles. Cambiar una medida es de admin y pide TOTP reciente; si hay avisos, además el nombre del servidor escrito. Sudoers del panel: `security list --json`, `security set * * --check --json` y `security set * * --yes --json`.

### Usuarios del panel desde la web (D-114)

- Página **Usuarios**, solo admin: cada usuario con su rol, si ya estrenó su 2FA, último ingreso y si está bloqueado.
- API (admin; todo lo que cambia pide TOTP reciente): `GET /api/users`, `POST /api/users` (`username`, `role`, `password`), `PUT /api/users/:usuario/role`, `PUT /api/users/:usuario/password`, `POST /api/users/:usuario/totp` y `DELETE /api/users/:usuario`.
- Crear un usuario o darle un 2FA nuevo devuelve una sola vez `secret`, `uri` y `qr` (PNG como data URL) a quien lo pidió. El login nunca entrega el secreto.
- Reglas: nadie cambia su propio rol ni su 2FA ni se quita a sí mismo desde la web; siempre queda al menos un admin. Para eso, y para recuperar el acceso, está `sudo hangar panel user …` en el servidor. Las mismas validaciones de usuario, rol y contraseña (mínimo 12) que en la CLI.
- Cambiar la contraseña o el 2FA cierra las sesiones de ese usuario y le quita el bloqueo. Cambiar el rol vale desde su siguiente petición.
- Cada cambio queda en los eventos de acceso (página **Accesos**): `usuario-creado`, `usuario-rol`, `usuario-contrasena`, `usuario-2fa` y `usuario-quitado`, con quién lo hizo y su IP, sin contraseñas.

## 13. Versiones y actualizaciones

**Versionado semántico**

- Parche (`1.2.1`): correcciones, sin cambios de configuración.
- Menor (`1.3.0`): funciones nuevas opcionales. Toda configuración válida en la versión anterior sigue funcionando igual.
- Mayor (`2.0.0`): cambios que requieren intervención; incluye guía de migración en `docs/`.

**Paquete de release**: `hangar-<versión>.tar.gz` más `SHA256SUMS`, publicados por `release.yml` en GitHub Releases. El paquete trae `SOURCE` (`github:<owner>/<repo>` del repo que lo publicó, D-106), que el instalador guarda como `updates.source` y que se copia a `/opt/hangar/<versión>/SOURCE`. Si `server.yml` no tiene `updates.source`, `self-update` y `doctor` usan el `SOURCE` de la versión activa:

```yaml
updates:
  source: github:mi-org/hangar     # token opcional en secrets/github.token
```

**`hangar self-update <versión> [--check]`**

1. Descarga el paquete y verifica su checksum.
2. Con `--check`: muestra el CHANGELOG entre versiones, las migraciones de configuración y el diff de vhosts, y termina sin cambiar nada.
3. Respalda `/etc/hangar` (commit) y `state.json`.
4. Extrae en `/opt/hangar/<versión>`.
5. Aplica las migraciones de configuración pendientes (`migrations/NNN-descripcion.ts`, cada una con `from` y `to` de `schema_version`) y hace commit.
6. Ejecuta `installer/install.sh --upgrade`: idempotente y sin interrupciones, solo agrega lo que la versión nueva necesita.
7. Regenera vhosts y archivos del sistema, prueba con `nginx -t` y recarga.
8. Cambia `current` y corre `hangar doctor`.
9. Si algo falla: vuelve `current`, revierte el commit de configuración y recarga.

`hangar self-update --rollback` vuelve a la versión anterior. `hangar version` muestra la versión activa y la última disponible; con `--refresh` guarda el resultado para el aviso del panel (D-125). `doctor` avisa si hay una versión nueva; consulta el origen a lo más una vez al día y guarda el resultado en `doctor.json` (`version_check`).

**Desde el panel** (D-109): `hangar system --json` trae `update` (`latest`, `checked_at` y `blocked` si el panel no puede instalarla) a partir de esa consulta diaria, sin ir a la red. El panel solo instala versiones finales, más nuevas y de la misma mayor; una candidata o una mayor se instala con la CLI. `hangar self-update <versión> --check` muestra los cambios. `hangar self-update <versión> --background` revisa esas reglas, no deja dos a la vez y lanza `systemd-run --unit=hangar-self-update-<AAAAMMDDhhmmss> --collect` con `HANGAR_ORIGIN=panel` y el usuario del panel, para que `audit.log` registre quién la pidió. Vuelve enseguida, porque la actualización reinicia el panel al terminar. El resultado queda en `audit.log` (`self-update start` y `self-update`, también si la descarga falla). Desde el panel, `self-update` solo acepta `--check` o `--background`, nunca `--rollback`.

`server.yml`, cada registro de app y `state.json` llevan `schema_version`. `hangar` rechaza archivos con un `schema_version` mayor al que conoce.

**Módulos**: `modules` en `server.yml` (`mysql`, `panel`, y los que se agreguen). `hangar module enable|disable <módulo>` cambia el valor y ejecuta la parte del instalador de ese módulo (`installer/modules/<módulo>.sh`). Deshabilitar nunca borra datos.

**Acceso al panel** (D-098): bloque opcional `panel` en `server.yml`.

| Campo | Valores | Por defecto |
| --- | --- | --- |
| `access` | `tailscale` o `ip` | `tailscale` |
| `domain` | Nombre de host; obligatorio con `ip`; no puede ser el dominio ni un alias de una app | — |
| `allow_ips` | Lista de 1 a 20 IP o rangos CIDR (IPv4 hasta /16, IPv6 hasta /32); obligatoria con `ip` | — |

Con `ip`, el certificado se emite con el modo de `certs` y el `--cert-name` `hangar_panel`. El vhost `hangar-panel.conf` escucha en 80 (solo ACME y redirección) y 443 con `allow` por cada red y `deny all`. La unidad `hangar-panel.service` recibe `HANGAR_PANEL_ACCESS` y `HANGAR_PANEL_NETWORKS`, y panel-api acepta solo esas redes más loopback. Con `tailscale`, acepta las redes de Tailscale (100.64.0.0/10 y fd7a:115c:a1e0::/48) más loopback. Un cambio se aplica con `hangar module enable panel`.

**Reglas de compatibilidad**

- Una actualización nunca exige redesplegar ni reiniciar apps.
- Todo cambio de formato de configuración o de estado incluye su migración, con pruebas.
- `install.sh --upgrade` nunca hace nada que corte el servicio.
- Las plantillas nuevas se aplican solo después de pasar `nginx -t`.

## 14. Decisiones por defecto

Para que la construcción no se detenga, estas decisiones tienen un valor por defecto. Se pueden cambiar sin rehacer código.

| Tema | Valor por defecto |
| --- | --- |
| Sistema operativo del PC de desarrollo | Cualquiera: las herramientas de desarrollo se escriben en Node (no Bash) para que corran en Windows, macOS y Linux |
| Dueño en GitHub | No se escribe en el código. Los ejemplos usan `mi-org` |
| Visibilidad de `hangar` | Se soportan repo público y privado (con `github.token`) |
| Alertas | Se implementan Telegram y email |
| Destino de backups | Cualquier remoto de rclone. En desarrollo, un remoto local en la VM |
| Ubuntu soportado | 22.04 y 24.04. La VM de desarrollo usa 24.04 |
| Certificados en desarrollo | `certs.mode: self-signed` y dominios `*.sslip.io` |
| Cifrado local de copias de `.env` | `age` |
| Lenguaje | Código e identificadores en inglés; mensajes y documentación en español |

## 15. Fuera de alcance de la versión 1

Docker, bases distintas de MySQL, certificados comodín por DNS, procesos de fondo sin puerto (workers), orquestar varios servidores desde un solo lugar y servidores que no sean Ubuntu. Si hace falta alguno, se planifica como versión menor o mayor posterior.
