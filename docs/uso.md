# Guía de uso de Hangar

Esta guía es para quien administra el servidor: instalar Hangar, agregar apps, desplegar, operar el día a día y actualizar la herramienta. Los detalles exactos (rutas, formatos, códigos) están en `docs/especificacion.md`, y el porqué de cada cosa en `docs/plan.md`.

En los ejemplos, `mi-org` es tu cuenta u organización de GitHub y `hostinger1` es el nombre de tu servidor.

## Conceptos

- **App:** algo que se despliega por sí solo. Es de tipo `api` (Node con puerto, PM2 y, si quieres, MySQL) o `static` (una web compilada que sirve Nginx).
- **Proyecto:** varias apps que van juntas, llamadas componentes, por ejemplo `web` y `api`. Se despliegan por separado, pero se promueven juntas y comparten entornos.
- **Entorno:** una copia de la app con su dominio, su base, su `.env` y sus releases: `prod`, `qa`, `demo`, `dev` o el nombre que quieras.
- **Registro:** el YAML de cada app o proyecto en `/etc/hangar/apps/<nombre>.yml`. Dice cómo se sirve cada entorno. Cómo se compila va en el workflow del repo.
- **Release:** una versión desplegada, con nombre `AAAAMMDD-HHMMSS-<commit>`. Se guardan las últimas 5 (`keep_releases`) para volver atrás.

Para nombrar un entorno se escribe `<app>@<entorno>`, por ejemplo `api-tienda@qa`. En un proyecto, `<proyecto>/<componente>@<entorno>` (`clinica/api@qa`); sin componente (`clinica@qa`), el comando actúa sobre todos, primero las APIs y después las webs. Los comandos de lectura asumen `prod` si no indicas el entorno; los que cambian o borran datos siempre lo exigen.

## Instalar en un servidor

### Lo que necesitas

- Ubuntu 22.04 o 24.04 con acceso root.
- Un usuario administrador, mejor con tu llave SSH. El instalador no cambia cómo se entra por SSH: las medidas de seguridad las activas tú después (ver "Seguridad").
- Los DNS de tus dominios apuntando al servidor (para los certificados de Let's Encrypt).

### `server.yml`

Lo propio de cada servidor. Un ejemplo mínimo:

```yaml
schema_version: 1
server:
  name: hostinger1           # minúsculas y guiones; da nombre a los secrets de GitHub
  admin_user: admin          # tu usuario administrador
  ssh_port: 22
  email: tu@correo.cl        # Let's Encrypt y alertas
  timezone: America/Santiago
alerts:
  channel: telegram          # telegram, email, both o none
  telegram:
    chat_id: "123456"
backups:
  hour: "03:00"
  keep_daily: 7
  keep_weekly: 4
  remote: b2-cifrado:backups/hostinger1   # remoto de rclone para la copia externa
infra:
  repo: git@github.com:mi-org/infra-hostinger1.git
updates:
  source: github:mi-org/hangar
modules:
  mysql: true
```

Sin `--config`, el instalador pregunta lo necesario.

### Instalar

```bash
V=1.0.0
curl -fLO https://github.com/mi-org/hangar/releases/download/v$V/hangar-$V.tar.gz
curl -fLO https://github.com/mi-org/hangar/releases/download/v$V/SHA256SUMS
sha256sum -c SHA256SUMS --ignore-missing      # tiene que decir OK
tar -xzf hangar-$V.tar.gz
sudo ./hangar-$V/installer/install.sh --dry-run --config server.yml   # primero: qué haría
sudo ./hangar-$V/installer/install.sh --config server.yml
```

El mismo comando sirve en un servidor vacío y en uno que ya tiene otras apps: no hay que elegir un modo. `--dry-run` muestra qué haría sin cambiar nada. (`--fresh` y `--adopt`, de versiones anteriores, se aceptan y hacen lo mismo).

#### Convivir con lo que ya hay en el servidor

Hangar revisa qué hay instalado, instala solo lo que falta y crea solo lo suyo. No toca lo demás, ni al instalar ni después:

| Si ya existe… | Hangar |
| --- | --- |
| Sitios de Nginx | No los cambia. Sus vhosts se llaman `hangar-*.conf`. Instala su servidor por defecto (el que cierra dominios desconocidos) solo si no tienes otro `default_server`; el de Ubuntu sin modificar sí lo reemplaza. |
| MySQL o MariaDB, con otras bases | Lo usa tal como está: no lo reconfigura, no lo reinicia y no borra usuarios. Solo avisa si escucha en todas las interfaces o tiene usuarios anónimos o root remoto. |
| Una base con el nombre que usaría una app | `hangar new` avisa y pide otro nombre: el asistente lo pregunta (sugiere uno libre, como `tienda_2`), en el panel se escribe en la columna "Base de datos" del paso de entornos, y sin asistente se indica con `--database <entorno>=<base>`. La app no lo nota: lee el nombre de `DB_NAME` en su `.env`. Si el registro tiene una base que ya existe, `apply` se detiene. |
| Usuarios de MySQL con el nombre que usaría hangar (`<base>_app`, `<base>_mig`) | Nunca los toca: `apply` se detiene y pide otra base. |
| Un sitio de Nginx que ya sirve el dominio de una app | `apply` se detiene. Si es la misma app y quieres pasarla a hangar: `--takeover` (ver "Migrar una app que ya corría en el servidor"). |
| La carpeta `/srv/hangar/apps/<app>` de otra app | `apply` y `hangar new` se detienen y sugieren otro nombre. |
| Apps con PM2 propio | No se mezclan: las apps de hangar corren en el PM2 del usuario `hangar-apps`, aparte del tuyo. |
| Puertos en uso | Hangar asigna a sus APIs puertos libres del rango `ports.range` (por defecto 3001–3999). Para tus apps fuera de hangar usa puertos fuera de ese rango. |
| Usuarios del sistema `hangar-apps`, `hangar-deploy` o `hangar-panel` que no son de hangar | El instalador (o el módulo del panel) se detiene antes de cambiar nada: tomarlos cortaría lo que corre con ellos. Renómbralos o bórralos si no se usan. |
| La zona horaria del sistema | No se cambia: la usan tus otras apps. Las horas de hangar (backups, reset) se convierten a la zona del sistema. |
| Firewall, SSH, fail2ban y actualizaciones automáticas | El instalador no los toca: quedan como estaban. Al final te recomienda las medidas que faltan, y las activas tú cuando quieras (ver "Seguridad"). |
| Hangar ya instalado | Volver a correr el instalador revisa la instalación y agrega lo que falte; conserva `/etc/hangar/server.yml` (un `--config` distinto se ignora con un aviso). Un servidor tiene un solo hangar, que maneja todas las apps y entornos. |

El instalador es idempotente: si se corta o lo corres dos veces, no rompe nada. Al final muestra **una sola vez** las dos llaves privadas de deploy (`standard` y `protected`): cópialas a GitHub (ver "Conectar el repo") y no las guardes en otro lado. Si se pierden, `hangar ci rotate-keys` genera otras.

Termina con `hangar doctor`. Si todo está en verde, el servidor está listo.

### Los secretos del servidor

Van en `/etc/hangar/secrets/` (solo root), nunca en git. Los tres primeros se cargan con `sudo hangar secret set <nombre>` (te pide el valor sin mostrarlo) o desde el panel, en **Servidor**; `sudo hangar secret list` muestra cuáles están cargados. Los demás los creas tú, con permisos 600:

| Archivo | Para qué |
| --- | --- |
| `telegram.token` | Token del bot de alertas |
| `smtp.password` | Contraseña SMTP, si las alertas van por email |
| `rclone.conf` | Remoto de la copia externa, idealmente de tipo `crypt` |
| `backup.age.key` | Clave `age` que cifra las copias de los `.env` y los certificados |
| `infra-push.key` | Llave SSH con escritura solo en el repo `infra-<servidor>` |
| `github.token` | Solo si el repo `hangar` es privado: token de lectura para `self-update` |

**Guarda una copia de `backup.age.key` y de `rclone.conf` fuera del servidor**, en tu gestor de contraseñas. Sin ellas no se puede recuperar el servidor desde la copia externa.

## Agregar una app

1. Apunta el DNS de cada dominio al servidor.
2. Crea el registro:

   ```bash
   hangar new api-tienda
   ```

   Pregunta el tipo, el repo, los entornos con su dominio y su rama (sin rama, el entorno es de deploy manual) y cómo se migra la base. Sin terminal, o en un script:

   ```bash
   hangar new api-tienda --type api --repo mi-org/api-tienda \
     --env prod=api.tienda.cl:main --env qa=qa-api.tienda.cl:qa --env demo=demo-api.tienda.cl \
     --migrations command --migrations-command "npm run migrate"
   ```

3. Aplica: crea carpetas, base y usuarios de MySQL, `.env`, vhost, certificado y el proceso en PM2. Primero muestra los cambios y pide confirmación.

   ```bash
   hangar apply api-tienda
   ```

4. Completa las variables secretas (ver "Variables").
5. Conecta el repo de GitHub (ver la sección siguiente) y haz push.

Para cambiar el registro después: `hangar edit api-tienda`. Abre el YAML en tu editor (`$EDITOR`, por defecto `nano`). Al guardar, lo valida junto con el resto de las apps (dominios, puertos y bases repetidas): si hay un error te lo muestra y puedes volver a abrirlo sin que se guarde nada. Si es válido, lo guarda y aplica los cambios con la misma vista previa de `apply`.

`hangar validate` revisa todo el registro sin cambiar nada, y `hangar show api-tienda@qa` muestra la configuración final de un entorno, con las herencias y los dominios ya resueltos.

## El registro de una app

```yaml
schema_version: 1
name: api-tienda
type: api                     # api o static
repo: mi-org/api-tienda       # solo este repo puede desplegarla
node: 24
healthcheck: /health          # se consulta después de cada deploy
migrations:
  tool: command               # sql (archivos en migrations/) o command
  command: npm run migrate
data:
  sanitize: npm run db:sanitize   # anonimiza al copiar datos de prod
  seed: npm run db:seed           # datos de ejemplo para demo

defaults:                     # lo heredan todos los entornos
  memory_limit: 300M
  vars:
    LOG_LEVEL: info
  nginx:
    max_body_size: 20m

environments:
  prod:
    domain: api.tienda.cl
    branch: main
    database: tienda
    instances: 2              # cluster de PM2: reload sin cortes
  qa:
    domain: qa-api.tienda.cl
    branch: qa
    database: tienda_qa
    nginx:
      basic_auth: true
  demo:
    domain: demo-api.tienda.cl
    deploy: manual            # llega con promote o con el workflow manual
    database: tienda_demo
    reset: daily              # vuelve cada noche a los datos de ejemplo
```

Campos más usados por entorno: `domain`, `aliases` (otros dominios, redirigidos al principal salvo `redirect_aliases: false`), `branch`, `deploy: manual`, `protected` (por defecto solo `prod`), `enabled: false` (pausa sin borrar), `port` (por defecto `auto`), `instances`, `memory_limit`, `database`, `vars`, `public_config` (webs), `nginx`, `backups`, `reset` y `keep_releases`. La lista completa con sus valores por defecto está en `docs/plan.md`, sección 1.2.

Fuera de `prod`, los entornos son por defecto no protegidos, con `noindex` y sin backup diario.

**Archivos que sube la app** (fotos, comprobantes): cada deploy es una carpeta nueva, así que lo que la API guarda dentro de su release se perdería. Decláralos en `shared_dirs` y hangar los guarda en `shared/` y los enlaza en cada release:

```yaml
shared_dirs: [uploads, private_uploads]   # rutas relativas a la raíz de la API
```

Entran en el backup diario (`daily/<fecha>.files.tar.gz`). Copiar la base a otro entorno o restaurarla no mueve los archivos; hangar lo avisa.

### Webs

```yaml
name: web-tienda
type: static
repo: mi-org/web-tienda
environments:
  prod:
    domain: tienda.cl
    aliases: [www.tienda.cl]
    branch: main
    public_config:              # se escribe como assets/config.json en cada release
      apiUrl: https://api.tienda.cl
```

`spa: true` (por defecto) devuelve `index.html` en las rutas desconocidas, como necesitan Angular e Ionic.

Una web no guarda en caché `index.html`, su `config.json` ni los archivos de una PWA (`sw.js`, `ngsw-worker.js`, `ngsw.json`, `manifest.webmanifest`): así una versión nueva llega sin que el usuario borre nada. Los archivos ocultos (`.git`, `.env`) nunca se sirven.

**Cambiar de dominio sin cortar a nadie**: el dominio viejo va en `aliases` y redirige al nuevo. Si hay clientes que no siguen redirecciones (una app móvil, un service worker instalado), `redirect_except` deja algunas rutas funcionando en el dominio viejo:

```yaml
environments:
  prod:
    domain: nuevo.tienda.cl
    aliases: [viejo.tienda.cl]
    redirect_except: [/api, /sw.js]       # en un proyecto: redirect_except: { web: [...] }
```

### Proyectos

```yaml
name: clinica
base_domain: clinica.cl
components:
  api:
    type: api
    repo: mi-org/clinica
    migrations: { tool: sql }
    nginx:
      cors_origins: auto        # acepta los dominios de las webs del mismo entorno
  web:
    type: static
    repo: mi-org/clinica
    public_config:
      apiUrl: ${api.url}        # la URL de la API de ese mismo entorno
environments:
  prod: { branch: main, database: clinica }
  qa: { branch: qa, database: clinica_qa }
```

Con `base_domain`, los dominios se generan solos: en prod `clinica.cl` y `api.clinica.cl`; en qa `qa.clinica.cl` y `qa-api.clinica.cl`. Con `routing: same-domain` la API se sirve bajo `/api` del dominio de la web.

Con `routing: same-domain`, la API recibe las rutas sin el prefijo (`/api/clientes` llega como `/clientes`). Si tu API ya espera sus rutas completas, o usa varias (`/api/v1`, `/uploads`, `/socket.io`), usa `api_paths`: cada ruta va a la API tal cual.

```yaml
routing: same-domain
api_paths: [/api/v1, /uploads, /socket.io]
```

Para crear un proyecto nuevo con su web y su API de una vez: `hangar new tienda --type project` (pregunta los dos repos, si la API va en su propio dominio o bajo `/api`, y los dominios de cada entorno). Sin terminal:

```bash
hangar new tienda --type project --repo mi-org/tienda-api --web-repo mi-org/tienda-web \
  --env prod=tienda.cl:main --env qa=qa.tienda.cl,qa-api.tienda.cl:qa --migrations sql
```

En `--env`, después del dominio de la web va, separado por coma, el de la API; si falta, se usa `api.tienda.cl` en prod y `qa-api.tienda.cl` para `qa.tienda.cl`. Con `--routing same-domain` cada entorno lleva un solo dominio. En el panel es la opción "Proyecto web + API" de Nueva app.

Un componente no puede llamarse como un campo de entorno (`vars`, `migrations`, `database`, `branch`…) ni `deploys` o `logs`.

Para convertir apps que ya existen en un proyecto, sin perder releases ni datos: `hangar project merge web-clinica api-clinica --as clinica`. `hangar project split clinica` hace lo contrario.

## Conectar el repo de GitHub

Lo más simple es el panel: en la app, **Conectar repo**. Muestra los cuatro pasos con todo listo para copiar: genera las llaves de la app, dice qué environments y secrets crear en GitHub, arma el workflow con tus respuestas y, después del primer push, confirma que llegó el deploy. El paso del workflow pregunta primero la rama de cada entorno y cómo se compila (Vite, Angular, Ionic, Create React App u otro; la carpeta resultante, el comando de build, la carpeta del package.json y la versión de Node; en una API, el comando de pruebas) y guarda las respuestas en el registro de la app. Al crear una app desde el panel, termina en esa página.

Desde la terminal es lo mismo en dos comandos:

```bash
sudo hangar ci keys api-tienda     # llaves de deploy propias de la app (se muestran una sola vez)
sudo hangar ci setup api-tienda    # qué crear en GitHub y el workflow
```

Las respuestas del asistente se dan también por comando, antes de `ci setup`:

```bash
sudo hangar ci config web-tienda                                   # muestra los valores y la rama de cada entorno
sudo hangar ci config web-tienda --output dist --branch qa=develop # web con Vite; qa despliega desde develop
sudo hangar ci config api-tienda --test-command "npm run test:ci"
sudo hangar ci config web-tienda --reset output                    # vuelve al valor por defecto (www)
```

Cada app tiene su propio par de llaves (`standard` y `protected`). Solo sirven para desplegar esa app: si una se filtra, no da acceso a las demás, y cambiarla (`hangar ci keys api-tienda --yes`) no toca los otros repos. Las llaves del servidor que mostró el instalador siguen funcionando para cualquier app; `hangar ci rotate-keys` las cambia.

Lo que va en GitHub:

- **Secrets** del repo: `HOSTINGER1_HOST`, `HOSTINGER1_PORT`, `HOSTINGER1_KNOWN_HOSTS` y `HOSTINGER1_DEPLOY_KEY` (la llave `standard` de la app).
- **Environment `production`** en el repo, con revisores obligatorios y el secret `HOSTINGER1_DEPLOY_KEY_PROTECTED` (la llave `protected` de la app). GitHub no permite secrets de environment a nivel de organización, así que va en cada repo.
- **Environment `auto`**, sin reglas.

`scripts/setup-github-repo.sh mi-org/api-tienda hostinger1` crea los environments con la CLI `gh`.

El workflow es un archivo completo: cópialo tal cual en `.github/workflows/deploy.yml` del repo de la app. No depende del repo de hangar, así que funciona aunque tu app esté en otra cuenta u organización. Lo que se ajusta está al principio, en el bloque `env:`, y sale de las respuestas guardadas con `hangar ci config` (si lo cambias a mano en el repo, se pierde al regenerar el archivo):

```yaml
env:
  HANGAR_WORKFLOW: "2"                         # revisión; no la cambies
  HANGAR_WORKING_DIRECTORY: "."                # carpeta del proyecto dentro del repo
  HANGAR_NODE: "24"
  HANGAR_TEST_COMMAND: "npm test --if-present" # solo APIs
```

En webs, en lugar de `HANGAR_TEST_COMMAND` están `HANGAR_BUILD` (`"false"` si el repo trae la carpeta compilada), `HANGAR_BUILD_COMMAND` y `HANGAR_OUTPUT` (Angular moderno usa `dist/<proyecto>/browser`).

Cuando una versión de hangar cambia el workflow, `hangar doctor` avisa qué apps usan uno antiguo. Los antiguos siguen funcionando: corre `hangar ci setup <app>` y reemplaza el archivo cuando puedas.

## Desplegar

- **Con push:** cada push a la rama de un entorno despliega en él. A `prod` llega después de que un revisor lo apruebe en GitHub.
- **Manual:** GitHub → Actions → Deploy → *Run workflow*, escribiendo el entorno. Sirve para los entornos con `deploy: manual`.
- **Promover:** pasa a otro entorno exactamente la release que ya corre en uno, sin recompilar. En un proyecto, primero la API y después la web.

  ```bash
  hangar promote api-tienda --from qa --to prod
  ```

Cada deploy de una API instala dependencias, aplica las migraciones (con un backup previo de la base), recarga el proceso y consulta el healthcheck. Si el healthcheck falla, vuelve sola a la release anterior y el workflow termina en rojo.

```bash
hangar releases api-tienda@prod          # releases guardadas, con fecha y commit
hangar rollback api-tienda@prod          # vuelve a la anterior
hangar rollback api-tienda@prod 20261210-153000-a1b2c3d
hangar release delete api-tienda@prod 20261210-153000-a1b2c3d   # nunca la activa
```

Los entornos protegidos (`prod`) piden confirmación; en scripts se usa `--confirm <app>`.

## Variables

Las variables secretas de una API van en su `.env`, que solo ve el usuario `hangar-apps`. Hangar agrega las de la base y el puerto; las tuyas se manejan así:

```bash
hangar vars list api-tienda@prod                     # nombres, con los valores ocultos
hangar vars set api-tienda@prod STRIPE_KEY=sk_live_… # recarga la API
hangar vars unset api-tienda@prod VIEJA
hangar vars edit api-tienda@prod                     # en el editor
```

Antes de cada cambio se guarda una copia cifrada del `.env`. Las variables no secretas (`LOG_LEVEL`) van en `vars` del registro.

## Base de datos

```bash
hangar migrate api-tienda@qa --status      # migraciones pendientes
hangar migrate api-tienda@qa               # aplica, con backup previo
hangar db backup api-tienda@prod           # dump inmediato (queda en snapshots/)
hangar db restore api-tienda@qa --snapshot <nombre>
hangar backup delete api-tienda@qa snapshot <nombre>   # tipos: daily, weekly, snapshot, env
hangar db clone api-tienda --from prod --to qa   # copia y anonimiza con data.sanitize
hangar db reset api-tienda@demo            # vacía, migra y carga los datos de ejemplo
```

Si una migración falla durante un deploy, la release anterior sigue activa y el mensaje incluye el comando exacto para restaurar el backup previo.

La app se conecta con las variables `DB_HOST` (siempre `127.0.0.1`), `DB_PORT`, `DB_NAME`, `DB_USER` y `DB_PASSWORD` del `.env`. MySQL 8 usa `caching_sha2_password`. Después de cada reinicio de MySQL, el primer login de cada usuario lo obliga a una autenticación completa, que las versiones recientes de `mysql2` rechazan por TCP sin TLS. La app falla con "needs the server's RSA public key" y el healthcheck responde 500. Con `mysql2`, agrega `allowPublicKeyRetrieval: true` a la conexión. Es seguro, porque la conexión no sale del servidor:

```js
mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  allowPublicKeyRetrieval: true,
});
```

Otros clientes (Prisma, TypeORM, Sequelize) tienen una opción equivalente o aceptan `ssl`.

Hangar lo detecta en tres momentos:

- **En cada deploy**, si la app depende de `mysql2` y su código no menciona `allowPublicKeyRetrieval`, `serverPublicKey` ni `ssl`, muestra un aviso. No bloquea el deploy.
- **Si el healthcheck del deploy falla** por este error, el mensaje explica la causa y el arreglo.
- **`hangar doctor`** consulta el healthcheck de cada API. Si la API no responde 200, o si su log de errores de las últimas 24 horas muestra el error, lo informa con la misma ayuda. Como `doctor --alert` corre cada hora, te enteras cuando MySQL se reinicia y la app empieza a fallar.

## Nginx

Se ajusta en el bloque `nginx` del registro (para la app, un entorno o una ruta), y se aplica con `hangar apply`:

```yaml
nginx:
  max_body_size: 20m
  proxy_timeout: 60s
  rate_limit: 20r/s
  cors_origins: [https://tienda.cl]    # o auto en proyectos
  basic_auth: true                     # usuarios con hangar basic-auth
  allow_ips: [203.0.113.0/24]
  websockets: true
  headers: { X-Frame-Options: DENY }
  locations:
    /api/archivos:
      max_body_size: 200m              # solo esta ruta acepta archivos grandes
  extra: tienda-extra.conf             # snippet propio en /etc/hangar/nginx/
```

Cada cambio se prueba con `nginx -t` antes de recargar: un snippet con error no se activa y el sitio sigue funcionando.

```bash
hangar basic-auth set api-tienda@qa cliente       # pide la contraseña sin mostrarla
hangar basic-auth remove api-tienda@qa cliente
```

## Entornos

```bash
hangar env list api-tienda
hangar env add api-tienda staging --from qa --branch staging --domain staging-api.tienda.cl
hangar env add api-tienda staging --from prod --copy-data     # con los datos anonimizados
hangar env remove api-tienda@staging                         # deja un backup final
hangar pause api-tienda@demo        # detiene y muestra la página de mantenimiento
hangar resume api-tienda@demo
hangar restart api-tienda@prod      # recarga con las variables actuales
hangar remove api-tienda            # respalda todo y borra la app (pide escribir el nombre)
```

## Operación diaria

```bash
hangar status                         # apps y entornos: estado, dominio, puerto, release, CPU, RAM
hangar logs api-tienda@prod --follow  # PM2 y Nginx; --app o --nginx para filtrar, -n líneas
hangar doctor                         # servicios, configuración, certificados, disco, RAM, procesos, healthcheck de las APIs y backups
hangar report                         # informe completo: doctor, apps, deploys, backups y errores de la semana
hangar alert test                     # prueba el canal de alertas
```

`hangar doctor` es la revisión corta. `hangar report` es para cuando algo falla o quieres una foto completa: copia su salida y compártela (no trae contraseñas, llaves ni valores de `.env`). En el panel, la página **Estado** muestra los dos y tiene botones para copiarlos.

### Seguridad

Hangar ofrece seis medidas de seguridad. Todas son opcionales y hangar no activa ninguna si no se lo pides: te recomienda las que faltan, y tú las activas en la página **Seguridad** del panel o con `hangar security`.

| Medida | Qué hace |
| --- | --- |
| `ssh_keys_only` | SSH no acepta contraseñas: solo entra quien tiene su llave en el servidor |
| `ssh_root_key_only` | root no entra por SSH con contraseña; se administra con tu usuario y `sudo` |
| `ssh_max_tries` | corta la conexión SSH después de 3 intentos fallidos |
| `firewall` | ufw: desde internet solo llegan SSH, 80, 443 y los puertos que ya estaban en uso |
| `fail2ban` | bloquea por un rato las IPs que fallan muchas veces |
| `auto_updates` | Ubuntu instala solo las actualizaciones de seguridad |

```bash
sudo hangar security                              # cada medida, si está activa y por qué
sudo hangar security set ssh_keys_only on --check # qué haría y a quién afecta, sin cambiar nada
sudo hangar security set ssh_keys_only on         # la activa (pregunta si hay avisos)
sudo hangar security set firewall on              # activa el firewall
sudo hangar security set firewall off             # lo apaga
```

Lo que nadie eligió y no está activo, `doctor` lo muestra como recomendación (`seguridad: se recomienda activar …`). Lo que apagas a propósito deja de recomendarse. Activar fail2ban o las actualizaciones automáticas instala el paquete si falta.

"Entrar por SSH solo con llave" necesita que tu usuario tenga una llave SSH. Para agregarla y activarla:

1. En tu PC, crea una llave: `ssh-keygen -t ed25519` (Enter en todas las preguntas).
2. Cópiala al servidor. En Windows (PowerShell): `type $env:USERPROFILE\.ssh\id_ed25519.pub | ssh <usuario>@<ip> "mkdir -p ~/.ssh && cat >> ~/.ssh/authorized_keys"`. En Mac o Linux: `ssh-copy-id <usuario>@<ip>`.
3. Prueba en otra ventana que entras sin contraseña.
4. Activa "Entrar por SSH solo con llave" en el panel o con `sudo hangar security set ssh_keys_only on`.

Ten en cuenta que los programas que entraban con contraseña (WinSCP, por ejemplo) necesitan la misma llave, y que si entras como root con contraseña, también por una terminal web del proveedor que use SSH, dejas de poder hacerlo. Hangar nunca aplica un cambio que te deje sin poder entrar: si tu usuario no tiene llave, no deja apagar la contraseña. Lo que elijas queda en `server.yml` (sección `security`) y el instalador lo respeta si lo vuelves a correr.

### Tareas programadas

El instalador las deja en `/etc/cron.d/hangar`, con la hora de `server.timezone`:

| Tarea | Cuándo |
| --- | --- |
| Backups del día y copia externa (`hangar backup run`) | `backups.hour` (03:00) |
| Reset de entornos con `reset: daily` o `weekly` | 04:00 (`weekly`: domingo) |
| Subida de `/etc/hangar` al repo infra (`hangar config push`) | 04:30 |
| `hangar doctor --alert` | Cada hora, al minuto 17 |
| Limpieza de temporales y releases sobrantes (`hangar cleanup`) | 05:00 |

### Alertas

`doctor --alert` avisa por el canal de `alerts` cuando aparece un problema: disco sobre 80 %, RAM sobre 90 %, un certificado a menos de 7 días de vencer, un proceso que se reinicia en bucle, una API que no responde su healthcheck, o un backup de más de 26 horas. Los avisos menores (disco sobre 70 %, certificado a menos de 21 días, versión nueva de Hangar) solo aparecen en `hangar doctor`. No repite el mismo aviso cada hora: manda un recordatorio cada 24 horas mientras siga y un aviso cuando se resuelve.

### Backups

- **Bases:** un dump diario de cada entorno con `backups.daily` (por defecto solo `prod`), copia semanal los domingos y retención por cantidad (`keep_daily`, `keep_weekly`).
- **`.env`:** copia diaria cifrada con `age`.
- **Certificados:** copia semanal cifrada.
- **Archivos de `shared_dirs`:** un `tar.gz` diario junto al dump de la base, con la misma retención.
- **Copia externa:** todo lo anterior se sube al remoto de `rclone`. Una carpeta local vacía nunca vacía el remoto.

`hangar backup run` hace los backups en el momento.

## Actualizar Hangar

```bash
hangar version                      # versión activa y última disponible
hangar self-update 1.1.0 --check    # changelog, migraciones de configuración y cambios en vhosts, sin aplicar
hangar self-update 1.1.0
```

Una actualización cambia la herramienta, nunca las apps: no las redespliega, no las reinicia y no toca sus bases ni sus `.env`. Instala la versión nueva junto a la actual, migra la configuración si cambió de formato, regenera los vhosts (probados con `nginx -t`) y corre `doctor`. **Si algo falla o `doctor` encuentra un problema nuevo, vuelve sola a la versión anterior.**

Si el panel está activo, la actualización también renueva su regla de sudoers y lo reinicia con la versión nueva (`install.sh --upgrade` renueva además su servicio).

Desde el panel: cuando hay una versión nueva (se busca una vez al día, o al momento con **Servidor** → **Buscar ahora**), Inicio lo avisa y **Servidor** muestra los cambios y el botón **Actualizar**. Pide escribir la versión y tu código TOTP, y solo instala versiones finales de la misma mayor; una candidata o un cambio de versión mayor se hacen con la CLI. hangar busca versiones nuevas una vez al día (con `github.token` si el repo es privado). El panel se reinicia al terminar y la página se actualiza sola; si algo falla, hangar vuelve a la versión anterior y el panel lo muestra.

Para volver atrás a mano: `hangar self-update --rollback`. Si la actualización había migrado la configuración, el rollback la deja como estaba antes de actualizar. Eso deshace también los cambios de configuración que hiciste después, así que te los muestra y pide `--yes`.

Qué significa cada número de versión:

- Parche (`1.0.1`): correcciones, sin cambios de configuración.
- Menor (`1.1.0`): funciones nuevas opcionales; toda configuración válida sigue funcionando igual.
- Mayor (`2.0.0`): requiere intervención; trae su guía de migración.

## Módulos

Piezas opcionales que vienen con la herramienta, apagadas hasta que las actives:

```bash
hangar module list
hangar module enable panel
hangar module disable panel     # nunca borra datos
```

## Panel web (vista previa)

El panel muestra el estado del servidor y de las apps, los releases, el historial de deploys, las migraciones, los logs en vivo, los backups y la auditoría. Desde el detalle de un entorno también puedes reiniciar, pausar y reanudar, volver a una release anterior, promover a otro entorno, aplicar migraciones, sacar un backup y reiniciar la base de un entorno no protegido. Cada acción pide confirmación, muestra el comando de `hangar` que va a correr y queda en la auditoría con tu usuario y tu IP.

Con el rol `admin` también puedes administrar sin terminal:

- **Nueva app** (botón en la barra lateral): un asistente en tres pasos (la app, los entornos y una revisión). La revisión comprueba el DNS de cada dominio y muestra el registro y todo lo que se va a crear. Si un dominio todavía no apunta al servidor, te dice qué registro A agregar y no deja crear la app hasta que lo vuelvas a comprobar.
- **Configuración**: editas el registro de la app (Nginx incluido), ves el diff con **Ver cambios** y lo aplicas con **Guardar y aplicar**.
- **Variables**: los valores nunca se muestran; solo se reemplazan. El valor viaja por la entrada estándar de `hangar` y nunca queda en los argumentos ni en los logs de sudo.
- **Base de datos**: restaurar un respaldo y copiar datos desde otro entorno, siempre anonimizados. En Backups, el botón Restaurar de cada respaldo abre la base de datos de ese entorno con el respaldo marcado.
- **Entornos**: crear uno nuevo (con revisión previa) o quitar uno, y eliminar la app. Antes de borrar, hangar respalda las bases.

Todas estas acciones piden tu código TOTP, que vale 5 minutos. Quitar un entorno o la app pide además escribir su nombre. Editar el registro pide el código solo si el cambio toca dominios.

**En el celular** (pantallas de hasta 760 px) el panel cambia a una barra de navegación abajo (Inicio, Apps, Backups y Más), las tablas se ven como tarjetas y las confirmaciones suben desde abajo. Puedes ver todo y hacer las acciones de operación: reiniciar, pausar, volver a una release, promover, migrar y sacar un backup. Crear apps o entornos, editar el registro, cambiar variables y restaurar o copiar bases se hace desde un computador: en el celular esas opciones muestran un aviso. Es una decisión de uso: los permisos los sigue revisando el servidor, igual que en el computador.

En **Usuarios** (solo admin) ves quién entra al panel, con su rol, si ya estrenó su 2FA y su último ingreso. Con **Agregar usuario** se abre una ventana en dos pasos: primero completas el nombre, el rol y la contraseña (o la generas) y confirmas con tu código; después, en la misma ventana, aparece **una sola vez** el QR de su 2FA para que lo escanee. También cambias el rol, das una contraseña o un 2FA nuevos (si perdió el celular) y quitas usuarios. Tu propio rol y tu 2FA no se cambian desde el panel, y siempre queda al menos un admin: para eso está `sudo hangar panel user` en el servidor.

En **Accesos** (solo admin) ves los ingresos y también cada intento rechazado: peticiones desde fuera de la red permitida, sesiones vencidas, acciones sin permiso o con datos inválidos y códigos incorrectos. El filtro **Rechazos** muestra solo esos intentos.

### Por dónde se entra

El panel tiene dos modos de acceso, que se eligen en `server.yml`. En los dos se entra con usuario, contraseña y código TOTP.

- **Tailscale** (por defecto): solo desde tus dispositivos conectados a [Tailscale](https://tailscale.com). El panel nunca escucha en la IP pública. Es la opción más segura y funciona desde cualquier lugar.
- **IP específicas**: el panel tiene su propio dominio, con certificado de Let's Encrypt como las apps, y solo responde a las IP que indiques. Desde cualquier otra IP, Nginx responde 403 y panel-api repite el filtro. Sirve si tienes una IP fija (oficina, VPN propia), sin instalar Tailscale. Si tu IP cambia (internet de casa o del celular), quedas fuera hasta actualizar la lista desde el servidor.

```yaml
panel:
  access: ip                  # tailscale (por defecto) o ip
  domain: panel.midominio.cl  # un registro A que apunte al servidor; no puede ser el de una app
  allow_ips:                  # IP o rangos (máximo 20; un rango no puede ser más amplio que /16)
    - 203.0.113.10
    - 198.51.100.0/24
```

Para cambiar de modo, o la lista de IP, edita `server.yml` y corre `sudo hangar module enable panel` otra vez. Al volver a Tailscale, el vhost del dominio se quita.

### Activarlo con Tailscale

1. Activa el módulo: `sudo hangar module enable panel`. Instala Tailscale, el usuario `hangar-panel` y el servicio.
2. Si Tailscale todavía no está conectado, el comando te lo indica: corre `sudo tailscale up`, abre el enlace, y en la consola de Tailscale activa **MagicDNS** y **HTTPS**. Después vuelve a correr `sudo hangar module enable panel`, que crea el certificado y el vhost.
3. Crea tu usuario: `sudo hangar panel user add victor --role admin`. Escribe la contraseña (mínimo 12 caracteres) y escanea el QR con Google Authenticator, Authy o similar. El código del QR no se vuelve a mostrar.
4. Instala Tailscale en tu PC o celular y abre `https://<nombre-del-servidor>.<tu-red>.ts.net`.

### Activarlo con IP específicas

1. Crea el registro A del dominio del panel y agrega el bloque `panel:` a `/etc/hangar/server.yml` (arriba).
2. `sudo hangar module enable panel`: emite el certificado, crea el usuario `hangar-panel`, el servicio y el vhost. No instala Tailscale.
3. Crea tu usuario con `sudo hangar panel user add …` (paso 3 de arriba) y abre `https://panel.midominio.cl` desde una de las IP permitidas.

### Uso

Roles: `lector` ve todo, sin acciones; `operador` y `admin` pueden usar las acciones. En un entorno protegido (como `prod`) el panel te pide escribir el nombre de la app antes de pausar, migrar o volver atrás, y pide tu código TOTP para promover a él (vale 5 minutos). El panel nunca reinicia la base de un entorno protegido: para eso usa `hangar db reset` en el servidor. El panel parte en tema oscuro; el claro se elige abajo a la izquierda y queda guardado en ese navegador. Atajos: `/` busca una app o dominio; `g` y luego `i`, `a`, `b` o `u` va a Inicio, Apps, Backups o Auditoría. Otros comandos: `hangar panel user list`, `remove`, `reset-totp` (si perdiste el celular), `password` y `hangar panel events` (ingresos y bloqueos). Cinco intentos fallidos bloquean la cuenta por 15 minutos, y la sesión vence tras 30 minutos sin uso u 8 horas en total.

Para verlo sin servidor, con datos de ejemplo: `npm ci --prefix packages/panel-web`, `npm run build` y `npm run panel:demo` en el repo, y abre http://127.0.0.1:3900.

## Mover el servidor o recuperarlo si se pierde

Solo necesitas el repo `infra-<servidor>`, la copia externa y los secretos que guardaste aparte (`backup.age.key`, `rclone.conf` y la llave de infra).

1. En el servidor nuevo: instala con `install.sh` (ver "Instalar").
2. Copia tus secretos a `/etc/hangar/secrets/` (600). Reemplazan a los que generó la instalación nueva. Basta con la llave privada de infra (`infra-push.key`): hangar regenera `infra-push.key.pub` a partir de ella.
3. Trae la configuración:

   ```bash
   hangar config restore git@github.com:mi-org/infra-hostinger1.git
   ```

4. Recupera bases, `.env` y certificados de la copia externa. Nunca pisa una base que ya tenga tablas ni un `.env` que ya exista.

   ```bash
   hangar backup restore --all --yes
   ```

5. Crea carpetas, vhosts y procesos: `hangar apply --all --yes`.
6. Apunta los DNS a la IP nueva y actualiza en GitHub los secrets `<SERVIDOR>_HOST` y `<SERVIDOR>_KNOWN_HOSTS`.
7. Vuelve a correr el último workflow de cada app.

## Migrar una app que ya corría en el servidor

Cada app que ya corría en el servidor se pasa a Hangar sin cortar el servicio:

1. Créale el registro con su dominio y su base actuales (`hangar new` y `hangar edit`).
2. `hangar apply <app> --no-nginx --takeover`: crea todo menos el vhost, que sigue siendo el antiguo. `--takeover` le dice a hangar que la base que ya existe es de esta app: la usa y nunca la borra (ni con `hangar rm`).
3. Despliega desde GitHub y comprueba que el proceso nuevo responde.
4. `hangar apply <app> --takeover`: reemplaza el vhost antiguo (queda una copia en `/var/lib/hangar/legacy`).

Si el registro suma un alias que el certificado actual no cubre, `--takeover` toma el sitio con el certificado que ya tiene el dominio principal (que sigue funcionando) y enseguida pide uno que cubra todos. Solo el alias puede ver unos segundos un aviso de certificado.

Sin `--takeover`, hangar se detiene ante una base o un sitio de Nginx que no creó. Así nunca toma por error lo de otra app.

Los pasos completos y el inventario por app están en `docs/plan.md`, sección 1.8.

## Cuando algo sale mal

- `hangar doctor` dice qué está mal y, casi siempre, cómo arreglarlo.
- `hangar logs <app>@<entorno>` muestra por qué falla una API.
- Hangar reconoce los errores más comunes de las apps y explica el arreglo: en el aviso del deploy, en el mensaje cuando el healthcheck falla y en `hangar doctor`. Hoy reconoce:
  - `mysql2` sin `allowPublicKeyRetrieval` con MySQL 8 (ver "Base de datos") y el paquete antiguo `mysql` (`ER_NOT_SUPPORTED_AUTH_MODE`), que hay que cambiar por `mysql2`.
  - Una app que lee la base con otros nombres (`DATABASE_URL`, `MYSQL_HOST`…) en vez de `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER` y `DB_PASSWORD`.
  - `ECONNREFUSED ::1:3306` (`localhost` resuelto como IPv6: usa `127.0.0.1`), MySQL detenido, servidor desconocido (`ENOTFOUND`), usuario o contraseña rechazados y base inexistente.
  - Una app que escucha en un puerto fijo en vez de `process.env.PORT`, o un puerto ya ocupado (`EADDRINUSE`). Si la API no responde, hangar revisa en qué puerto escucha el proceso.
  - `Cannot find module`: un paquete que está en `devDependencies` (el deploy instala solo las de producción) o un archivo de entrada que no viene en el paquete.
  - `engines.node` de `package.json` que no cumple la versión de Node del entorno, y `ERR_REQUIRE_ESM`.

  Los avisos del deploy no lo bloquean.
- Todo cambio queda en `/var/lib/hangar/audit.log` (quién, cuándo, qué comando y con qué resultado), y la configuración tiene su historial en `git -C /etc/hangar log`.
- Códigos de salida de `hangar`: 0 éxito, 1 error inesperado, 2 uso o configuración inválida, 3 no existe, 4 operación prohibida, 5 falló y se revirtió.
- `--json` da una salida estable para scripts, y `--dry-run` muestra lo que haría cualquier comando que cambia algo.
