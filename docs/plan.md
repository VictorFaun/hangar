# Hangar: plan de despliegue VPS, CI/CD y panel de administración

Dec 13, 2026 · @Victor Faundez

## Resumen

**Hangar** (by The Difference) es el sistema que se construye en este plan. El objetivo es publicar webs Angular/Ionic y APIs Node + MySQL en el VPS de Hostinger con solo hacer push a GitHub, y administrar dominios, puertos y variables desde un solo lugar. Se construye en dos etapas:

- **Etapa 1 – Base funcional:** seguridad del servidor, registro de apps, la herramienta `hangar`, plantillas de Nginx, CI/CD con GitHub Actions, backups y monitoreo. Al terminarla todo funciona desde la terminal.
- **Etapa 2 – Panel:** una interfaz web privada sobre `hangar`, accesible solo por VPN (Tailscale). No cambia cómo funciona el sistema; solo lo hace más cómodo.

Reparto del trabajo: Claude prepara el código (scripts, plantillas, workflows, panel) y las instrucciones paso a paso; los comandos en el VPS los ejecutas tú con tu acceso.

Documentos relacionados: `docs/especificacion.md` fija los detalles exactos (rutas, nombres, protocolos, formatos, códigos de salida) y manda sobre este plan en esos detalles. `docs/guia-construccion.md` dice en qué orden se construye y cómo se prueba.

### Decisiones tomadas

| Tema | Decisión |
| --- | --- |
| Enfoque | Sistema propio con Nginx + Certbot + PM2, sin Docker ni paneles de terceros |
| Distribución | Herramienta versionada `hangar` que se instala con `install.sh` en cualquier VPS, más un repo `infra-<servidor>` con la configuración de cada uno |
| Dónde se compila | En GitHub Actions. El VPS nunca compila |
| Webs ya compiladas | Permitido por proyecto: se sube `www/` al repo y el workflow solo la copia (`build: false`) |
| APIs | JavaScript sin build. En el VPS solo se instalan dependencias, y solo si cambió `package-lock.json` |
| Registro de apps | Un archivo YAML por app o por proyecto en `/etc/hangar`. La fuente de verdad está en el VPS, con historial en git y copia en `infra-<servidor>` |
| Apps y proyectos | Una app se puede declarar sola, o junto a otras en un proyecto (por ejemplo web + API) que comparte entornos y se conecta solo. Las dos formas conviven |
| Entornos | Los que quieras (prod, qa, demo, dev…), cada uno con dominio, rama, base, variables y Nginx propios. Una release probada se puede promover de un entorno a otro sin recompilar |
| Migraciones | `hangar` estandariza cuándo corren, el backup previo y qué pasa si fallan. Cada proyecto elige su herramienta, o usa el ejecutor SQL incluido |
| Nginx | Configurable por app, por entorno y por ruta: opciones en el YAML, un snippet propio o una plantilla completa propia |
| DNS | Dominios en Namecheap y Hostinger. Los certificados se validan por HTTP, así que el proveedor de DNS no importa |
| Secretos | Solo en el VPS (`shared/.env` de cada entorno) y en GitHub Secrets. Nunca en git |
| Envío al servidor | Un paquete comprimido por SSH a un comando forzado, sin acceso a shell |
| Panel | Etapa 2, módulo opcional de `hangar`, solo accesible por Tailscale, con login propio y 2FA |

## Antes de instalar en el VPS

`hangar` se construye y se prueba completo en tu PC siguiendo `docs/guia-construccion.md`, sin depender de lo que tenga instalado hoy el VPS. Lo de esta sección hace falta recién al instalar la versión probada en tu VPS y migrar los proyectos.

### Servidor

- [ ] Snapshot del VPS desde hPanel, justo antes de instalar
- [ ] Un nombre corto para el servidor, como `hostinger1`. Se usa en `server.yml`, en el repo `infra-<servidor>` y en los secrets
- [ ] Salida de `pm2 list`, `ls /etc/nginx/sites-enabled` y `sudo certbot certificates`, para completar el inventario

### Cuentas y servicios

GitHub, el canal de alertas, el destino de backups y Tailscale se deciden durante la construcción. Están en la sección “Qué falta decidir” de la guía.

### Inventario de apps

Una fila por app que corre hoy en el VPS. Con esto se generan los archivos de registro y se elige el piloto.

| App | Proyecto (si va junto a otra) | Tipo | Dominio(s) | Repo GitHub | Ruta actual en el VPS | Puerto | Base de datos | Cómo arranca hoy | Migraciones | Entornos que quieres |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| ejemplo: api-tienda | tienda | API | api.tienda.cl | usuario/api-tienda | /var/www/api-tienda | 3001 | tienda | ecosystem.config.js | Knex | prod, qa, demo |
|  |  |  |  |  |  |  |  |  |  |  |
|  |  |  |  |  |  |  |  |  |  |  |
|  |  |  |  |  |  |  |  |  |  |  |

Para cada app también hace falta saber dónde está hoy su `.env`, si la web es Angular o Ionic (con su comando de build y su carpeta de salida) y, si la API usa migraciones, con qué herramienta: Knex, Sequelize, Prisma, TypeORM, SQL a mano o ninguna.

## Arquitectura final

Al terminar ambas etapas, el servidor tiene tres puertas y nada más: Nginx para el público, `ci-gate` para GitHub y el panel para tus dispositivos por Tailscale.

&#91;embedded content: arquitectura final del VPS · Etapa 1 y panel de la Etapa 2\]

Las APIs y MySQL escuchan solo en 127.0.0.1. La llave de GitHub solo puede ejecutar `ci-gate`, y todo cambio pasa por `hangar`, que deja registro en la auditoría.

## Etapa 1 – Base funcional

Al terminar esta etapa, cada app se despliega con un push, tiene rollback en segundos y se administra con `hangar` desde la terminal. Las apps actuales siguen funcionando igual hasta que se migran una por una, a partir del paso 5.

Orden de trabajo:

1. Construir y probar `hangar` en tu PC, siguiendo los hitos de la guía de construcción. Las secciones 1.1 a 1.11 describen qué hace cada pieza.
2. Pasar la checklist completa en un VPS de prueba con la versión publicada.
3. Instalar en tu VPS con `install.sh` (1.9), que aplica el hardening (1.1) sin tocar las apps.
4. Configurar backups externos y alertas (1.7).
5. Piloto: migrar una API y una web (1.8).
6. Migrar el resto de las apps, una por una (1.8).

### 1.1 Hardening del servidor

El servidor queda accesible solo por SSH con llave y por los puertos web. Ningún servicio interno queda expuesto a Internet.

Estos pasos no se hacen a mano: los ejecuta `install.sh` (ver 1.9). Se detallan aquí para saber qué hace el instalador y poder revisarlo.

**Usuarios del sistema**

| Usuario | Para qué | Permisos |
| --- | --- | --- |
| `admin` (tu nombre) | Tu acceso diario por SSH | `sudo` completo, solo con llave |
| `hangar-apps` | Dueño de `/srv/hangar/apps` y de los procesos PM2 | Sin `sudo`, sin login por SSH |
| `hangar-deploy` | Lo usa GitHub Actions | Sin shell: solo puede ejecutar el comando forzado de deploy |
| `hangar-panel` | Etapa 2 | Solo las acciones permitidas en sudoers |

**Pasos**

1. Snapshot del VPS en hPanel.
2. Actualizar el sistema e instalar actualizaciones automáticas de seguridad:

   ```bash
   apt update                  # sin apt upgrade (D-099): lo hace unattended-upgrades
   apt install -y unattended-upgrades fail2ban ufw jq git
   dpkg-reconfigure -plow unattended-upgrades
   # La zona horaria del sistema no se cambia (D-099): las horas de server.timezone se convierten en el cron.
   ```
3. Crear `admin` con tu llave pública y comprobar que puedes entrar con él y usar `sudo` **antes** de cerrar la sesión de root.
4. Crear `hangar-apps` y `hangar-deploy` sin contraseña (D-101):

   ```bash
   adduser --disabled-password --gecos '' hangar-apps
   adduser --disabled-password --gecos '' hangar-deploy
   ```
5. Endurecer SSH en `/etc/ssh/sshd_config.d/01-hangar.conf` (antes de `50-cloud-init.conf`, para que sus valores ganen):

   ```
   PermitRootLogin no            # prohibit-password si root tiene llaves (D-099)
   PasswordAuthentication no     # solo si ninguna otra cuenta entra con contraseña
   KbdInteractiveAuthentication no
   MaxAuthTries 3
   ```

   Sin `AllowUsers`: hangar no limita qué cuentas entran, para no cortar a las que ya existen ni a las que se creen después (D-099).

   Probar con `sshd -t`, recargar y abrir una segunda sesión para confirmar el acceso antes de cerrar la primera.
6. Firewall con UFW y el mismo criterio en el firewall de hPanel:

   ```bash
   ufw default deny incoming
   ufw allow 22/tcp     # o tu puerto SSH
   ufw allow 80/tcp
   ufw allow 443/tcp
   ufw enable
   ```
7. fail2ban con la jaula `sshd` activa (5 intentos fallidos = bloqueo de 1 hora). En 1.4 se agrega la jaula para el rate limit de Nginx.
8. MySQL: `bind-address = 127.0.0.1`, correr `mysql_secure_installation`, borrar usuarios anónimos y cualquier `root` remoto. Revisar los usuarios actuales con `SELECT user, host FROM mysql.user;`.
9. Node para el usuario `hangar-apps` con nvm, instalando las versiones que usan tus APIs (por ejemplo `nvm install 24`). La herramienta usa su propio Node 26 en `/opt/hangar/runtime`, separado de este.
10. PM2 bajo `apps`, con arranque automático y rotación de logs:

    ```bash
    sudo -iu apps npm i -g pm2
    sudo -iu apps pm2 install pm2-logrotate
    # pm2 startup imprime un comando que se ejecuta como root
    sudo -iu hangar-apps pm2 startup systemd -u hangar-apps --hp /home/hangar-apps
    ```

Las apps actuales siguen corriendo con el usuario que usan hoy hasta que se migran.

**Verificación**

- [ ] Entrar como `root` o con contraseña es rechazado
- [ ] `nmap` desde fuera del VPS muestra solo 22, 80 y 443
- [ ] MySQL no responde desde fuera (`mysql -h <ip>` falla)
- [ ] `fail2ban-client status sshd` muestra la jaula activa

### 1.2 Estructura en el servidor y registro de apps

Cada app se describe en un archivo YAML. `hangar` lee esos archivos y genera todo lo demás: carpetas, vhost de Nginx, certificado, proceso PM2, base de datos y `.env` inicial.

**Carpetas en el VPS**

```
/opt/hangar/                    la herramienta (repo hangar), solo lectura
  v1.0.0/
    bin/
      hangar                     CLI de administración (Node.js, un solo archivo empaquetado)
      ci-gate                    comando forzado para GitHub Actions
    templates/                   plantillas de fábrica: Nginx, snippets, sudoers, cron…
    schema/                      validación de server.yml y de los registros
    installer/                   install.sh y sus módulos
    migrations/                  migraciones de configuración entre versiones
    panel/                       Etapa 2
  current -> v1.0.0              actualizar o volver atrás es cambiar este symlink
  runtime/                       Node 26 propio de la herramienta

/etc/hangar/                    configuración de ESTE servidor (repo infra-<servidor>)
  server.yml                     datos del servidor (ver 1.9)
  apps/                          registro: un archivo por app o por proyecto
    api-tienda.yml               app sola
    web-tienda.yml               app sola
    clinica.yml                  proyecto con componentes web y api
  nginx/                         snippets propios por app (ver 1.4)
  templates/                     opcional: plantillas propias que reemplazan las de fábrica
  snippets/                      snippets activos, copiados por hangar
  secrets/                       tokens, llaves y contraseñas del servidor; fuera de git

/var/lib/hangar/                estado: lo escribe solo hangar
  state.json                     puertos, releases, últimos deploys por entorno
  audit.log                      registro de cada acción
  legacy/                        vhosts antiguos guardados durante la migración
  panel.db                       Etapa 2

/srv/hangar/apps/                       dueño hangar-apps, lectura para Nginx
  api-tienda/                    app sola: una carpeta por entorno
    prod/
      releases/
        20261213-1830-a1b2c3/
        20261210-0912-f9e8d7/
      current -> releases/20261213-1830-a1b2c3
      shared/
        .env                     chmod 600, dueño apps
        .env.migrate             usuario de migraciones, no se enlaza en la release
        logs/
    qa/                          misma estructura, con su propio .env y su base
    demo/
  web-tienda/
    prod/
    qa/
  clinica/                       proyecto: una carpeta por entorno y dentro, por componente
    prod/
      api/                       releases/, current, shared/
      web/                       releases/, current
    qa/
      api/
      web/

/var/backups/hangar/            dumps de MySQL por entorno y copias cifradas de los .env
```

Código, configuración y estado van en carpetas separadas: la herramienta se puede actualizar sin tocar la configuración, y la configuración se puede llevar a otro servidor sin la herramienta.

**Por qué la fuente de verdad está en el servidor**

`/etc/hangar` es un repo git local. Cada cambio que hace `hangar` (o el panel, en la Etapa 2) queda como un commit automático, y una tarea diaria lo sube al repo privado `infra-<servidor>` en GitHub (por ejemplo `infra-hostinger1`). La llave que usa el VPS para ese push solo tiene escritura sobre ese repo. Así hay historial y respaldo sin dar al servidor acceso al resto de tu cuenta.

**Campos del registro**

Un archivo puede describir una **app sola** o un **proyecto** que agrupa varias apps, llamadas componentes (por ejemplo web y API). Las dos formas conviven en el mismo servidor. En ambas hay un mapa `environments` con los entornos; lo que se pone en `defaults` lo heredan todos, y cada entorno puede sobrescribirlo.

| Campo | Nivel | Por defecto | Para qué sirve |
| --- | --- | --- | --- |
| `name` | app o proyecto | — | Identificador único, en minúsculas y con guiones |
| `components` | proyecto | — | Un bloque por componente (`web`, `api`, `admin`…) con los campos de nivel app |
| `base_domain` | proyecto | — | Genera los dominios de cada entorno (ver 1.10) |
| `routing` | proyecto | `subdomains` | `same-domain`: la API responde bajo `/api` del dominio de la web (ver 1.4) |
| `type` | app o componente | — | `api` o `static` |
| `repo` | app o componente | — | `usuario/repo`. `ci-gate` rechaza deploys de otros repos |
| `node` | app o componente (api) | `24` | Versión de Node con la que corre |
| `healthcheck` | app o componente (api) | `/health` | Ruta que se consulta después de cada deploy |
| `spa` | app o componente (static) | `true` | Devuelve `index.html` en rutas desconocidas, para Angular e Ionic |
| `migrations` | app, componente o entorno | — | Cómo se migran las bases (ver 1.11) |
| `data` | app o componente | — | Scripts `sanitize` y `seed` para copiar o generar datos (ver 1.11) |
| `defaults` | app o proyecto | — | Valores que heredan todos los entornos |
| `environments` | app o proyecto | — | Un bloque por entorno, con los campos siguientes |
| `domain` | entorno de app | — | Dominio del entorno |
| `domains` | entorno de proyecto | automáticos | Dominio de cada componente, si no se quieren los generados |
| `aliases` | entorno | `[]` | Otros dominios que sirven lo mismo, como `www`. En proyectos, por componente |
| `redirect_aliases` | entorno | `true` | Redirige los alias al dominio principal |
| `branch` | entorno | — | Rama que despliega en este entorno |
| `deploy` | entorno | `auto` | `manual`: solo se despliega con el workflow manual o con `promote` |
| `protected` | entorno | `true` en `prod` | Pide aprobación para deploys y doble confirmación para restaurar o borrar |
| `enabled` | entorno | `true` | `false` pausa el entorno sin borrar nada |
| `port` | entorno (api) | `auto` | `auto` toma uno libre entre 3001 y 3999 y lo fija en `state.json` |
| `instances` | entorno (api) | `1` | Con 2 o más, PM2 usa modo cluster y el reload es sin cortes |
| `memory_limit` | entorno (api) | `300M` | PM2 reinicia el proceso si lo supera |
| `database` | entorno | — | Nombre de la base del entorno. Crea la base y sus usuarios. En proyectos, la usa el componente de tipo api |
| `vars` | entorno | — | Variables no secretas, como `LOG_LEVEL` |
| `public_config` | entorno (static) | — | Se escribe como `assets/config.json`. Acepta referencias como `${api.url}` |
| `public_config_path` | app o componente (static) | `assets/config.json` | Dónde se escribe `public_config` dentro de la release |
| `nginx` | entorno | — | Ajustes de Nginx (ver 1.4) |
| `backups` | entorno | ver 1.11 | Frecuencia y retención de backups |
| `reset` | entorno | — | `daily` o `weekly`: reinicia la base con datos de ejemplo, útil para demo |
| `keep_releases` | entorno | `5` | Versiones que se guardan para rollback |

En un proyecto, dentro de un entorno se puede ajustar un solo componente con un bloque con su nombre, por ejemplo `api: { instances: 2 }`.

Cómo se compila cada proyecto no va en el registro: va en el workflow de su repo (ver 1.6). El registro solo dice cómo se sirve.

**Ejemplo: API con cuatro entornos**

```yaml
name: api-tienda
type: api
repo: usuario/api-tienda
node: 24
healthcheck: /health
migrations:
  tool: command
  command: npm run migrate
data:
  sanitize: npm run db:sanitize   # anonimiza al copiar datos de prod
  seed: npm run db:seed           # datos de ejemplo

defaults:
  instances: 1
  memory_limit: 300M
  vars:
    LOG_LEVEL: info
  nginx:
    max_body_size: 20m
    cors_origins: [https://tienda.cl]

environments:
  prod:
    domain: api.tienda.cl
    branch: main
    database: tienda
    instances: 2
    nginx:
      rate_limit: 20r/s
  qa:
    domain: qa-api.tienda.cl
    branch: qa
    database: tienda_qa
    nginx:
      basic_auth: true
  demo:
    domain: demo-api.tienda.cl
    deploy: manual                # llega por promote desde qa
    database: tienda_demo
    reset: daily
  dev:
    domain: dev-api.tienda.cl
    branch: develop
    database: tienda_dev
    vars:
      LOG_LEVEL: debug
```

**Ejemplo: web Ionic**

```yaml
name: web-tienda
type: static
repo: usuario/web-tienda
spa: true

environments:
  prod:
    domain: tienda.cl
    aliases: [www.tienda.cl]
    branch: main
    public_config:
      apiUrl: https://api.tienda.cl
  qa:
    domain: qa.tienda.cl
    branch: qa
    public_config:
      apiUrl: https://qa-api.tienda.cl
    nginx:
      basic_auth: true
  demo:
    domain: demo.tienda.cl
    deploy: manual
    public_config:
      apiUrl: https://demo-api.tienda.cl
      modoDemo: true
```

**Ejemplo: proyecto con web y API**

```yaml
name: clinica
base_domain: clinica.cl

components:
  api:
    type: api
    repo: usuario/clinica-api
    node: 24
    healthcheck: /health
    migrations:
      tool: sql
    nginx:
      cors_origins: auto            # el dominio de la web del mismo entorno
  web:
    type: static
    repo: usuario/clinica-web
    spa: true
    public_config:
      apiUrl: ${api.url}            # la URL de la API del mismo entorno

environments:
  prod:
    branch: main
    database: clinica
    aliases:
      web: [www.clinica.cl]
    api:                            # ajuste de un solo componente en este entorno
      instances: 2
  qa:
    branch: qa
    database: clinica_qa
  dev:
    branch: develop
    database: clinica_dev
```

Con `base_domain`, cada entorno recibe sus dominios sin escribirlos: `clinica.cl` y `api.clinica.cl` en prod, `qa.clinica.cl` y `qa-api.clinica.cl` en qa, y así con cada entorno. La web de cada entorno queda apuntando a la API de ese mismo entorno, y la API acepta solo a esa web.

**¿App sola o proyecto?**

- **Proyecto**, cuando las piezas se usan juntas y siempre tienen los mismos entornos, como una web y su API.
- **Apps separadas**, cuando una API la usan varias webs o clientes externos, o cuando las piezas tienen entornos distintos.
- Las `api-tienda` y `web-tienda` de los ejemplos anteriores también podrían declararse como un proyecto `tienda`. Para pasar de una forma a otra más adelante, `hangar project merge api-tienda web-tienda --as tienda` mueve carpetas y renombra procesos sin perder releases ni datos.

**`state.json`** lo escribe solo `hangar`. Guarda lo que el YAML no dice: el puerto asignado, la release activa, las anteriores, la fecha y el commit del último deploy, y el resultado del último healthcheck. El panel lo lee para mostrar el estado.

### 1.3 `hangar`: la herramienta de administración

El comando `hangar` es un programa en Node.js que queda en `/opt/hangar/current/bin` (y en el `PATH` como `hangar`). Toda la lógica vive en la librería `core`, y en la Etapa 2 el panel usa esa misma librería: no hay dos implementaciones de nada. Con `--json`, cualquier comando responde en JSON.

**Comandos**

| Comando | Qué hace | Quién lo usa |
| --- | --- | --- |
| `hangar new <app>` | Asistente que pregunta tipo, repo y entornos, y escribe el YAML | Tú |
| `hangar edit <app>` | Abre el YAML en el editor, lo valida y aplica los cambios | Tú |
| `hangar validate [app]` | Valida `server.yml` y los registros sin cambiar nada | Tú |
| `hangar show <app>@<entorno>` | Muestra la configuración final ya resuelta (herencias, dominios, referencias) | Tú |
| `hangar apply <app>[@entorno] [--no-nginx] [--dry-run]` | Crea o actualiza carpetas, vhost, certificado, base y `.env` según el YAML. Muestra el diff antes de aplicar. `--no-nginx` no toca vhosts (útil al migrar) | Tú |
| `hangar env list <app>` | Lista los entornos con dominio, rama, release activa y estado | Tú |
| `hangar env add <app> <entorno> [--from <entorno>] [--copy-data]` | Crea un entorno copiando la configuración de otro y, si se pide, sus datos anonimizados | Tú |
| `hangar env remove <app>@<entorno>` | Respalda y elimina un entorno, sin tocar los demás | Tú |
| `hangar deploy <app>@<entorno> <release>` | Activa una release ya subida | `ci-gate` |
| `hangar promote <app> --from <a> --to <b>` | Activa en `b` exactamente la release que corre en `a`, sin recompilar | Tú |
| `hangar rollback <app>@<entorno> [release]` | Vuelve a la release anterior o a la indicada | Tú |
| `hangar releases <app>@<entorno>` | Lista las releases guardadas con fecha y commit | Tú |
| `hangar release delete <app>@<entorno> <release>` | Elimina una release guardada, nunca la activa | Tú |
| `hangar backup delete <app>@<entorno> <tipo> <archivo>` | Elimina un respaldo local | Tú |
| `hangar restart \| pause \| resume <app>@<entorno>` | Recarga, detiene con página de mantenimiento, o reactiva | Tú |
| `hangar remove <app>` | Respalda bases y `.env` de todos los entornos y borra la app. Pide escribir el nombre | Tú |
| `hangar vars list\|set\|unset\|edit <app>@<entorno>` | Maneja el `.env` del entorno. `list` oculta los valores | Tú |
| `hangar migrate <app>@<entorno> [--status]` | Muestra o aplica migraciones pendientes, con backup previo | Tú |
| `hangar db backup\|restore <app>@<entorno> [--snapshot <nombre>]` | Dump o restauración de la base de un entorno | Tú y cron |
| `hangar db clone <app> --from <a> --to <b>` | Copia los datos de un entorno a otro y corre el script de anonimización | Tú |
| `hangar db reset <app>@<entorno>` | Vacía la base, aplica las migraciones y carga los datos de ejemplo | Tú y cron |
| `hangar logs <app>@<entorno> [--follow]` | Logs de PM2 y de Nginx de ese entorno | Tú |
| `hangar status [app]` | Tabla de apps y entornos con estado, dominio, puerto, release, CPU y RAM | Tú |
| `hangar doctor` | Revisa DNS, certificados, disco, RAM, procesos caídos y backups | Tú y cron |
| `hangar backup restore --all` | Recupera desde la copia externa todas las bases, los `.env` y los certificados | Tú, al mover o recuperar un servidor |
| `hangar config restore <repo>` | Trae `server.yml` y el registro desde un repo `infra-<servidor>` | Tú, en un servidor nuevo |
| `hangar basic-auth set\|remove <app>@<entorno> <usuario>` | Usuarios de `basic_auth` del entorno | Tú |
| `hangar ci setup <app>` | Muestra los secrets y environments que hay que crear en el repo de GitHub de la app | Tú |
| `hangar ci rotate-keys` | Genera nuevas llaves de deploy | Tú |
| `hangar alert test` | Envía una alerta de prueba | Tú |
| `hangar module enable\|disable <módulo>` | Activa o desactiva un módulo, como el panel | Tú |
| `hangar version` | Versión activa y última disponible | Tú |
| `hangar self-update <versión> [--check]` | Instala otra versión de `hangar`. `--check` muestra qué cambiaría sin aplicar; `--rollback` vuelve a la anterior | Tú |

Un entorno se nombra `<app>@<entorno>`, por ejemplo `api-tienda@qa`. En un proyecto, `<proyecto>/<componente>@<entorno>`, por ejemplo `clinica/api@qa`; sin componente (`clinica@qa`), el comando actúa sobre todos los componentes en orden: primero las APIs y después las webs. Sin `@entorno` se asume `prod` en los comandos de lectura. Los comandos que cambian o borran datos siempre exigen el entorno explícito.

`hangar project merge <app> <app> --as <proyecto>` convierte apps separadas en un proyecto, y `hangar project split <proyecto>` hace lo contrario. Ambos mueven carpetas y renombran procesos sin perder releases ni datos.

**Qué hace `hangar apply` con una app nueva**

1. Valida el YAML: campos obligatorios, dominios sin repetir entre apps y entornos, puertos libres.
2. Verifica con DNS que los dominios del entorno apuntan a la IP del VPS. Si no, se detiene antes de pedir el certificado.
3. Crea `/srv/hangar/apps/<app>/<entorno>/{releases,shared/logs}` con dueño `hangar-apps`.
4. Si el entorno tiene `database`: crea la base y dos usuarios limitados a ella. El de la app solo lee y escribe datos; el de migraciones puede cambiar tablas (ver 1.11). Si la base ya existe, no la toca: solo crea los usuarios y sus permisos.
5. Genera `shared/.env` y `shared/.env.migrate` (ver 1.5).
6. Escribe un vhost solo HTTP, pide el certificado y luego escribe el vhost completo con HTTPS (ver 1.4).
7. Si es API, registra el proceso PM2 `<app>-<entorno>`. Arranca recién con el primer deploy.
8. Guarda el estado en `state.json`, hace commit en `/etc/hangar` y escribe en `audit.log`.

Sin `@entorno`, `apply` procesa todos los entornos de la app.

**Qué hace `hangar deploy` con una API**

1. Toma un candado por app y entorno: dos deploys del mismo entorno nunca corren a la vez.
2. Enlaza `shared/.env` y `shared/logs` dentro de la release nueva.
3. Si `package-lock.json` es igual al de la release activa, reutiliza sus `node_modules` con enlaces duros. Si cambió, corre `npm ci --omit=dev`.
4. Si la app declara migraciones y hay pendientes: hace un backup de la base del entorno y aplica las migraciones (ver 1.11). Si fallan, el deploy se detiene y la versión activa sigue funcionando.
5. Cambia el symlink `current` de forma atómica.
6. `pm2 reload <app>-<entorno> --update-env`.
7. Consulta `http://127.0.0.1:<puerto><healthcheck>` hasta por 30 segundos.
8. Si responde 200: actualiza `state.json` y borra las releases que sobran. Si falla: vuelve el symlink a la release anterior, recarga y termina con error; el workflow queda en rojo. La base no se revierte sola: la alerta incluye el comando para restaurar el backup previo si hace falta.

**Qué hace `hangar deploy` con una web**

1. Verifica que la release tenga `index.html`.
2. Escribe `assets/config.json` desde el `public_config` del entorno, si está definido.
3. Cambia el symlink `current`. Nginx sirve la versión nueva desde la siguiente petición, sin recargar nada.
4. Pide la página al Nginx local con el dominio del entorno y comprueba que responde 200. Si falla, vuelve a la release anterior.

### 1.4 Nginx: plantillas, configuración por app y certificados

Todos los vhosts salen de dos plantillas, así que una mejora de seguridad se aplica a todas las apps regenerándolos con `hangar apply --all`. Los archivos generados llevan un comentario que avisa que no se editan a mano.

Las plantillas de fábrica vienen en `/opt/hangar/current/templates`. Si un servidor necesita una distinta, se copia a `/etc/hangar/templates/` y esa tiene prioridad. `hangar` copia los snippets activos a `/etc/hangar/snippets/`, así los vhosts nunca apuntan a una versión concreta de la herramienta. Al actualizar, `hangar self-update` avisa si una plantilla de fábrica cambió y tienes una propia que la reemplaza.

**Snippets comunes** (`templates/snippets/`)

- `security-headers.conf`: HSTS, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` y `Permissions-Policy`.
- `tls.conf`: la configuración TLS recomendada por Certbot.
- `acme.conf`: la ruta `/.well-known/acme-challenge/` servida desde `/var/www/hangar/acme`, común a todos los dominios.
- En `nginx.conf`: `server_tokens off`, gzip y una zona `limit_req` por cada API con `rate_limit`.

**Plantilla de web estática** (resumida)

```nginx
server {
  listen 443 ssl http2;
  server_name {{domain}};
  ssl_certificate     /etc/letsencrypt/live/{{domain}}/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/{{domain}}/privkey.pem;
  include /etc/hangar/snippets/tls.conf;
  include /etc/hangar/snippets/security-headers.conf;

  root /srv/hangar/apps/{{app}}/{{entorno}}/current;
  access_log /var/log/nginx/{{app}}-{{entorno}}.access.log;

  location = /index.html          { add_header Cache-Control "no-cache"; }
  location = /assets/config.json  { add_header Cache-Control "no-cache"; }
  location ~* \.(js|css|woff2?|png|jpg|svg|webp)$ {
    expires 1y; add_header Cache-Control "public, immutable";
  }
  location / { try_files $uri $uri/ /index.html; }   # solo con spa: true
}
# más un server en el puerto 80 que redirige a HTTPS y sirve acme.conf
```

**Plantilla de API** (resumida)

```nginx
server {
  listen 443 ssl http2;
  server_name {{domain}};
  # certificados, tls.conf y security-headers.conf igual que arriba
  client_max_body_size {{nginx.max_body_size}};

  location / {
    limit_req zone={{name}} burst=20 nodelay;
    proxy_pass http://127.0.0.1:{{port}};
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;     # WebSockets
    proxy_set_header Connection $connection_upgrade;
  }
}
```

La API debe confiar en el proxy (`app.set('trust proxy', 1)` en Express) para ver la IP real del cliente.

**Entornos que no son prod**: misma plantilla, más `X-Robots-Tag: noindex` para que los buscadores no los indexen. Con `basic_auth: true` piden usuario y contraseña.

**Configuración por app y por entorno**

Cada app, y cada entorno dentro de ella, puede ajustar Nginx en tres niveles, de lo más simple a lo más libre. Los valores por defecto del servidor van en el bloque `nginx` de `server.yml`.

1. **Opciones del YAML**, para los casos comunes:

| Opción | Qué hace | Por defecto |
| --- | --- | --- |
| `max_body_size` | Tamaño máximo de subida | `10m` |
| `proxy_timeout` | Tiempo máximo de espera de la API | `60s` |
| `rate_limit` | Peticiones por segundo por IP, con ráfaga | sin límite |
| `cors_origins` | Orígenes permitidos para CORS. En proyectos, auto usa el dominio de la web del mismo entorno | ninguno |
| `basic_auth` | Pide usuario y contraseña | `false` |
| `allow_ips` | Solo estas IPs pueden entrar | todas |
| `websockets` | Soporte de WebSocket | `true` |
| `headers` | Headers adicionales en la respuesta | — |
| `redirects` | Redirecciones 301 de rutas antiguas | — |
| `cache_static` | Caché larga para archivos con hash | `true` en webs |
| `locations` | Las mismas opciones, solo para una ruta | — |

```yaml
defaults:
  nginx:
    max_body_size: 20m
environments:
  prod:
    nginx:
      rate_limit: 20r/s
      locations:
        /api/archivos:             # solo esta ruta acepta archivos grandes
          max_body_size: 200m
          proxy_timeout: 300s
  demo:
    nginx:
      allow_ips: [200.1.2.3]
```

2. **Snippet propio**, para lo que las opciones no cubren: `nginx.extra: api-tienda.conf` incluye el archivo `/etc/hangar/nginx/api-tienda.conf` dentro del bloque `server` del entorno.
3. **Plantilla completa propia**: `nginx.template: mi-plantilla.conf`, guardada en `/etc/hangar/templates/`. Para casos muy especiales.

En los tres niveles, `hangar apply` muestra el diff del vhost, corre `nginx -t` y restaura el vhost anterior si la prueba falla. Los snippets y plantillas propias quedan en git con el resto de la configuración.

**Web y API en el mismo dominio (proyectos)**

Con `routing: same-domain`, la API de un proyecto responde bajo una ruta del dominio de la web en lugar de tener subdominio propio:

```yaml
name: clinica
base_domain: clinica.cl
routing: same-domain
api_path: /api          # clinica.cl/api → la API del mismo entorno
```

Nginx de la web envía `/api` al proceso de la API del mismo entorno. No hace falta CORS, se usa un certificado menos por entorno y las cookies de sesión funcionan sin ajustes. La contra es que la API deja de tener dominio propio; si otros clientes la necesitan, se le puede dar uno además con `domains.api`.

**Certificados**

1. `hangar` escribe primero un vhost solo HTTP con `acme.conf` y recarga Nginx.
2. Pide el certificado con `certbot certonly --webroot -w /var/www/hangar/acme -d <dominio> -d <alias>`.
3. Escribe el vhost HTTPS, prueba con `nginx -t` y recarga. Si `nginx -t` falla, restaura el vhost anterior.
4. La renovación es automática con el timer de Certbot y un `deploy-hook` que recarga Nginx.
5. `hangar doctor` avisa si algún certificado vence en menos de 15 días.

Los certificados que ya existen para tus dominios actuales se reutilizan.

**fail2ban para Nginx**: una jaula que lee los rechazos de `limit_req` y bloquea por 10 minutos las IPs que insisten.

### 1.5 Variables de entorno y configuración

Cada configuración tiene un solo lugar, y ningún secreto entra en git.

| Qué | Dónde vive | Ejemplos | ¿Secreto? |
| --- | --- | --- | --- |
| Registro de la app | `/etc/hangar/apps/<app>.yml` | Entornos, dominios, ramas, límites, Nginx | No |
| Cómo se compila | Workflow del repo del proyecto | `build`, `build_command`, `output` | No |
| Credenciales de deploy | GitHub Secrets de la organización | Llave SSH de `deploy`, IP, huella del servidor | Sí |
| Variables de runtime | `/srv/hangar/apps/<app>/<entorno>/shared/.env` | `DB_PASSWORD`, `JWT_SECRET`, API keys | Sí |
| Credenciales de migración | `/srv/hangar/apps/<app>/<entorno>/shared/.env.migrate` | Usuario MySQL que puede cambiar tablas | Sí |
| Variables no secretas | Bloque `vars` del registro, por entorno | `LOG_LEVEL` | No |
| Configuración pública de webs | Bloque `public_config` del registro, por entorno | URL de la API | No: la ve el navegador |
| Configuración generada | La escribe `hangar` | Vhosts, `ecosystem` de PM2, `state.json` | — |

**APIs: el `.env`**

`hangar apply` crea el archivo con la parte generada:

```bash
# --- hangar: generado, no editar ---
NODE_ENV=production
APP_ENV=prod
PORT=3001
APP_URL=https://api.tienda.cl
DB_HOST=127.0.0.1
DB_PORT=3306
DB_NAME=tienda
DB_USER=tienda_app
DB_PASSWORD=<aleatoria, 32 caracteres>
# --- tus variables ---
```

PM2 recibe estas variables junto con las `vars` del registro, así que la app no necesita `dotenv` (aunque puede usarlo).

Tus variables se agregan con:

```bash
hangar vars set api-tienda@prod JWT_SECRET=...
hangar vars set api-tienda@qa JWT_SECRET=...      # cada entorno tiene los suyos
hangar vars unset api-tienda@prod VIEJA_VARIABLE
hangar vars list api-tienda@prod                  # muestra claves, oculta valores
hangar vars edit api-tienda@prod                  # abre el archivo en el editor
```

Al crear un entorno con `hangar env add <app> <entorno> --from <otro>`, se copian las claves de las variables propias con valores vacíos, para que no se te olvide ninguna; los valores se completan en cada entorno.

Cada release enlaza el mismo `shared/.env` de su entorno, así que un deploy nunca lo toca. Un cambio de variable recarga la API sin redesplegar. Cada entorno tiene su propio `.env` y su propia base. Antes de cada cambio se guarda una copia cifrada del `.env` anterior.

Requisitos para el código de cada API:

- Leer la configuración de `process.env` (con `dotenv` o `node --env-file`).
- Escuchar en `process.env.PORT` y en `127.0.0.1`.
- Exponer una ruta `/health` que responda 200, idealmente comprobando la conexión a MySQL.

**Webs: configuración pública**

Todo lo que va en una web compilada es visible para cualquiera. Ahí nunca va un secreto. Hay dos formas de manejar valores como la URL de la API:

- **`environment.prod.ts`:** el valor queda fijo en el build. Sirve para webs con un solo entorno.
- **`assets/config.json`:** `hangar` lo escribe en cada deploy desde `public_config`, y la app lo lee al iniciar. El mismo build sirve para todos los entornos, y funciona igual con `build: false`.

Para la segunda opción, la app Angular carga el archivo antes de arrancar:

```ts
// app.config.ts (Angular 19+)
export const appConfig: ApplicationConfig = {
  providers: [
    provideHttpClient(),
    provideAppInitializer(() => inject(ConfigService).load()),
  ],
};

// config.service.ts
@Injectable({ providedIn: 'root' })
export class ConfigService {
  private http = inject(HttpClient);
  values!: { apiUrl: string };
  async load() {
    this.values = await firstValueFrom(this.http.get<any>('assets/config.json'));
  }
}
```

En versiones anteriores a Angular 19 se usa `APP_INITIALIZER` con la misma idea.

### 1.6 CI/CD con GitHub Actions

Un push compila y prueba en GitHub y envía al VPS solo el resultado. El servidor recibe un paquete, lo activa y comprueba que funcione. Si no funciona, vuelve solo a la versión anterior.

&#91;embedded content: flujo del deploy · de un push a la versión activa\]

El VPS no compila ni descarga nada de GitHub: solo recibe el paquete, lo activa y comprueba que responda.

**Workflows de deploy**

> Cambio durante la construcción (D-107): cada repo de app lleva el workflow completo, que entrega `hangar ci setup`, y el repo `hangar` sirve solo para instalar y actualizar hangar. Los ejemplos de esta sección con `uses: …/hangar/…@v1` muestran el diseño anterior; el detalle vigente está en la especificación, sección 6.

Los dos workflows reutilizables, `deploy-static.yml` y `deploy-api.yml`, viven en el repo `hangar` y se versionan con sus tags (`v1`). Cada proyecto solo agrega un workflow corto que los llama. Los repos del sistema se describen en 1.9.

**Secrets y environments de GitHub**

Llevan el nombre del servidor como prefijo (por ejemplo `HOSTINGER1_`):

- `<SERVIDOR>_HOST`, `<SERVIDOR>_PORT` y `<SERVIDOR>_KNOWN_HOSTS` (huella del servidor; sin ella, alguien podría hacerse pasar por tu VPS y recibir el código). Pueden ser de organización o de cada repo.
- `<SERVIDOR>_DEPLOY_KEY`: llave del usuario `hangar-deploy` para entornos no protegidos. De organización o de cada repo.
- `<SERVIDOR>_DEPLOY_KEY_PROTECTED`: llave para entornos protegidos como `prod`. Va como secreto del *environment* `production` **de cada repo de proyecto**, que exige tu aprobación: solo un job aprobado puede leerla. GitHub no permite secretos de environment a nivel de organización.

Cada repo de proyecto tiene dos *environments*: `production` (con revisores obligatorios) y `auto` (sin reglas). `hangar ci setup <app>` muestra qué crear, y `scripts/setup-github-repo.sh` del repo `hangar` lo hace con la CLI `gh`.

El workflow de cada proyecto indica su servidor con `server: hostinger1`, y el workflow reutilizable elige los secrets con ese nombre. Mover una app a otro servidor es cambiar esa línea.

**El comando forzado `ci-gate`**

En `/home/hangar-deploy/.ssh/authorized_keys`, la llave de GitHub queda atada a un solo programa y sin ninguna otra capacidad:

```
command="sudo -u hangar-apps /opt/hangar/current/bin/ci-gate --scope=standard",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding ssh-ed25519 AAAA... hangar-standard
command="sudo -u hangar-apps /opt/hangar/current/bin/ci-gate --scope=protected",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding ssh-ed25519 BBBB... hangar-protected
```

`ci-gate` corre como usuario `hangar-apps`: el deploy completo no necesita root. Acepta tres pedidos: `ping`, `resolve` (dice a qué entornos iría un deploy y si alguno es protegido) y `deploy <app o proyecto/componente> <commit> <rama> <repo> [entorno]`, con el paquete por la entrada estándar. El protocolo exacto y los códigos de salida están en la especificación, sección 5. Para un `deploy`:

1. Valida que la app o el componente existe y que el repo coincide con el del registro.
2. Decide los destinos: los entornos cuya `branch` coincide con la rama del push. Si el workflow se lanzó a mano con un entorno, usa ese. Si no hay ninguno, rechaza.
3. Si un destino es protegido y la llave usada es la `standard`, lo rechaza.
4. Limita el tamaño del paquete (500 MB) y lo extrae en `releases/<fecha>-<commit>` de cada entorno destino, como usuario `hangar-apps`.
5. Llama a `hangar deploy <app>@<entorno>` mediante una regla de sudoers que solo permite eso, y devuelve su salida al log de GitHub.

Aunque alguien robe la llave, solo podría subir código a una app desde su propio repo y su rama. No obtiene una shell ni puede leer los `.env`.

**Workflow de un proyecto web**

```yaml
# .github/workflows/deploy.yml
name: Deploy
on:
  push:
    branches: [main, qa, develop]
  workflow_dispatch:
    inputs:
      environment:
        description: Entorno destino (por ejemplo demo)
        type: string
jobs:
  deploy:
    uses: mi-org/hangar/.github/workflows/deploy-static.yml@v1
    with:
      server: hostinger1
      app: web-tienda
      environment: ${{ inputs.environment }}   # vacío en un push: decide la rama
      build: true                 # false si subes www/ ya compilado
      build_command: npm run build -- --configuration production
      output: www
      node: 24
    secrets: inherit
```

**Workflow de una API**

```yaml
name: Deploy
on:
  push:
    branches: [main, qa, develop]
  workflow_dispatch:
    inputs:
      environment:
        description: Entorno destino
        type: string
jobs:
  deploy:
    uses: mi-org/hangar/.github/workflows/deploy-api.yml@v1
    with:
      server: hostinger1
      app: api-tienda
      environment: ${{ inputs.environment }}
      node: 24
    secrets: inherit
```

**Workflow de un componente de proyecto**

Cada componente tiene su propio workflow, así un cambio solo en la web no redespliega la API. Si la web y la API comparten repo, cada workflow filtra su carpeta:

```yaml
# .github/workflows/deploy-api.yml en el repo compartido
name: Deploy API
on:
  push:
    branches: [main, qa, develop]
    paths: ['api/**']
  workflow_dispatch:
    inputs:
      environment:
        type: string
jobs:
  deploy:
    uses: mi-org/hangar/.github/workflows/deploy-api.yml@v1
    with:
      server: hostinger1
      app: clinica
      component: api
      working_directory: api
      environment: ${{ inputs.environment }}
    secrets: inherit
```

El de la web es igual, con `paths: ['web/**']`, `component: web` y `working_directory: web`.

**Qué hace `deploy-static.yml`**

1. `concurrency` por app: los deploys de la misma app esperan su turno.
2. Checkout del repo.
3. Si `build: true`: instala Node con caché de npm, corre `npm ci` y `build_command`.
4. Si `build: false`: avisa si el último push cambió `src/` sin cambiar la carpeta de salida (un build olvidado).
5. Comprueba que la carpeta de salida existe y tiene `index.html`.
6. Comprime la carpeta y la envía: `tar -C www -czf - . | ssh hangar-deploy@VPS deploy web-tienda <commit> <rama> <repo>`.
7. Muestra la respuesta de `ci-gate`. Si el healthcheck falló, el job termina en rojo.

**Qué hace `deploy-api.yml`**

1. Checkout e instalación de Node.
2. `npm ci` y `npm test --if-present`. Si un test falla, no se despliega.
3. Comprime el código sin `node_modules`, `.git` ni archivos `.env*`.
4. Lo envía igual que la web y muestra el resultado.

**Entornos protegidos.** Los workflows reutilizables tienen tres jobs: `build` (compila y empaqueta), `resolve` (pregunta a `ci-gate` a qué entornos va el deploy y si alguno es protegido) y `deploy`. Si el destino es `prod`, o cualquier entorno con `protected: true`, el job `deploy` corre en el *environment* `production` de GitHub y espera tu aprobación; si no, corre en `auto` sin esperar. Solo el job aprobado puede leer la llave protegida, y `ci-gate` rechaza la llave normal para esos entornos. Aunque alguien haga push a `main`, nada llega a producción sin tu clic. Si prefieres que `main` despliegue solo, se pone `protected: false`.

**Deploy manual.** Los entornos con `deploy: manual`, como demo, no reaccionan a pushes. Se despliegan desde GitHub con *Run workflow*, escribiendo el entorno, o con una promoción.

**Promociones.** `hangar promote api-tienda --from qa --to prod` (o el botón Promover del panel) copia en `prod` exactamente la release que corre en `qa`, aplica las migraciones de `prod` y la activa. No se recompila nada: llega lo mismo que se probó. Funciona también con webs, porque cada entorno escribe su propio `config.json`. Promover a un entorno protegido pide la misma aprobación.

**Consumo:** un deploy con build de Angular o Ionic tarda unos 2–4 minutos de Actions; uno con `build: false` o una API, menos de 1. El plan gratuito incluye 2.000 minutos al mes para repos privados.

### 1.7 Backups, logs y monitoreo

El código ya está en GitHub, así que solo se respalda lo que existe únicamente en el VPS: bases de datos, `.env`, registro y certificados.

**Qué se respalda**

| Qué | Frecuencia | Retención local | Copia externa |
| --- | --- | --- | --- |
| Base de cada entorno (`mysqldump --single-transaction`, comprimido) | Diario, 03:00, según el bloque `backups` del entorno | 7 diarios + 4 semanales | Sí, cifrada |
| Snapshot antes de migrar | En cada deploy o promoción con migraciones pendientes | Últimos 5 por entorno | No |
| Todos los `shared/.env` | Diario y antes de cada cambio | 30 días | Sí, cifrada |
| `/etc/hangar` (configuración y registro) | En cada cambio (commit) y push diario | Historial git completo | Repo privado `infra-<servidor>` |
| `/etc/letsencrypt` | Semanal | 4 copias | Sí, cifrada |

La herramienta no se respalda: está en el repo `hangar` y se reinstala con `install.sh`.

La copia externa usa `rclone` con un remoto cifrado (`crypt`) hacia el destino que elijas. La clave de cifrado se guarda también fuera del VPS, en tu gestor de contraseñas: sin ella los backups no sirven.

**Restauración**: `hangar db restore <app>@<entorno> [fecha | --snapshot <nombre>]`. Una vez al mes conviene restaurar un backup de producción en un entorno de prueba para confirmar que sirve. Los detalles por entorno están en 1.11.

**Logs**

- PM2: `pm2-logrotate` con archivos de 10 MB y 7 días de historial.
- Nginx: un log de acceso por app, rotado por `logrotate` del sistema.
- `hangar logs <app>` junta ambos.

**Monitoreo y alertas**

- **Externo:** un servicio gratuito de uptime revisa cada dominio y cada `/health` cada 5 minutos. Debe estar fuera del VPS: si el VPS cae, un monitor interno no puede avisar.
- **Interno:** `hangar doctor` corre cada hora por cron y avisa por email o Telegram si hay procesos caídos, reinicios repetidos, certificados por vencer, disco sobre 80 %, RAM sobre 90 % o un backup fallido.
- **Deploys:** GitHub ya avisa por email cuando un workflow falla.

### 1.8 Piloto, migración y cierre de la Etapa 1

Primero se migran una API con base de datos y una web, elegidas entre las de menos tráfico. Cuando el ciclo completo funcione con ellas, se migra el resto, una app a la vez.

**Migrar una app**

1. Crear su YAML con el mismo dominio. Si es API, puede conservar su puerto actual.
2. `hangar apply <app> --no-nginx --takeover`: prepara carpetas, `.env` y PM2 sin tocar el vhost que funciona hoy. `--takeover` indica que la base existente es de esta app (sin él, hangar no usa una base que no creó).
3. Copiar las variables del `.env` actual al nuevo con `hangar vars edit <app>@prod`. La base de datos actual se conserva: se crea un usuario exclusivo para ella y se cambia en el `.env`.
4. Agregar el workflow al repo y hacer push. La release queda lista en `/srv/hangar/apps`.
5. Si es API, probar la nueva instancia directamente: `curl http://127.0.0.1:<puerto>/health`.
6. Cambio: `hangar apply <app> --takeover` reemplaza el vhost antiguo (que se guarda en `/var/lib/hangar/legacy/`) y recarga Nginx. Tarda menos de un segundo.
7. Verificar el sitio en el navegador y en el monitor de uptime.
8. Detener el proceso PM2 antiguo. La carpeta antigua se conserva 2 semanas.

Para volver atrás: restaurar el vhost desde `legacy/`, recargar Nginx y arrancar el proceso antiguo.

**La Etapa 1 está terminada cuando:**

- [ ] Todas las apps están en el registro y se despliegan con un push
- [ ] Se probó un rollback manual y uno automático (con un healthcheck que falla a propósito)
- [ ] Una app tiene al menos tres entornos (por ejemplo prod, qa y demo) y se probó una promoción de qa a prod
- [ ] Se probó una migración con su backup previo, y una migración fallida que deja la versión activa intacta
- [ ] Se copiaron datos de prod a qa con anonimización
- [ ] Se restauró un backup de MySQL desde la copia externa
- [ ] `nmap` desde fuera muestra solo 22, 80 y 443
- [ ] Llegan alertas de prueba de `hangar doctor` y del monitor externo
- [ ] No queda nada corriendo desde las carpetas antiguas

### 1.9 Instalador, actualizaciones y otros servidores

Todo el sistema se empaqueta como una herramienta versionada, `hangar`, separada de la configuración de cada servidor. Instalarlo en otro VPS es clonar el repo, correr `install.sh` y darle un `server.yml`.

**Repos en GitHub**

| Repo | Contenido | Cuántos | Visibilidad |
| --- | --- | --- | --- |
| `hangar` | `hangar`, `ci-gate`, plantillas, `install.sh`, panel y las plantillas de los workflows. Versionado con tags (`v1.0.0`, `v1.1.0`…). Solo sirve para instalar y actualizar hangar | Uno | Público (no contiene secretos), o privado con un token de lectura en el servidor |
| `infra-<servidor>` | `server.yml` y `apps/*.yml` de un servidor. Lo sube el propio VPS cada día | Uno por VPS | Privado |
| Cada proyecto | Su código y un workflow corto | Como hoy | Como hoy |

Los secretos no están en ningún repo: viven en cada servidor, en sus backups cifrados y en GitHub Secrets.

**`server.yml`: lo propio de cada servidor**

```yaml
server:
  name: hostinger1
  admin_user: admin
  ssh_port: 22
  email: tu@correo.cl            # Let's Encrypt y alertas
  timezone: America/Santiago
ports:
  range: [3001, 3999]
alerts:
  channel: telegram              # o email; el token se guarda aparte, como secreto
backups:                         # valores por defecto para todos los entornos
  hour: "03:00"
  keep_daily: 7
  keep_weekly: 4
  remote: b2-cifrado:backups/hostinger1
nginx:                           # valores por defecto para todos los vhosts
  max_body_size: 10m
  proxy_timeout: 60s
modules:                         # qué instala y administra este servidor
  mysql: true
  panel: false                   # se activa en la Etapa 2
```

**Instalar en un servidor**

```bash
git clone https://github.com/mi-org/hangar.git
cd hangar && sudo ./install.sh              # igual en un VPS vacío o con apps
```

`install.sh` pregunta lo necesario, o lee un `server.yml` con `--config`, y luego:

1. Verifica el sistema (Ubuntu 22.04 o 24.04) y que corre como root.
2. Crea los usuarios `admin`, `hangar-apps` y `hangar-deploy`, y aplica el hardening de 1.1.
3. Instala solo lo que falta: Nginx, Certbot, MySQL, nvm con Node, PM2, fail2ban y rclone.
4. Copia la herramienta a `/opt/hangar/<versión>` y crea `/etc/hangar`, `/var/lib/hangar` y `/srv/hangar/apps`.
5. Genera las llaves de deploy `standard` y `protected`, muestra las privadas una sola vez para copiarlas a GitHub y deja en el servidor solo las públicas.
6. Configura cron para backups, `hangar doctor` y el push diario de la configuración.
7. Termina con `hangar doctor`.

El script es idempotente: si se corta a la mitad o se corre dos veces, no rompe nada. No tiene modos (D-099): en un servidor vacío o con apps corriendo, como tu Hostinger actual, hace lo mismo. Revisa qué hay, instala solo lo que falta y nunca cambia lo que no creó: ni puertos, ni vhosts, ni procesos, ni bases, ni la zona horaria. Las apps existentes se migran después como indica 1.8. (`--fresh` y `--adopt` se aceptan por compatibilidad y hacen lo mismo).

**Actualizar la herramienta**

Las mejoras y la Etapa 2 llegan al servidor como versiones nuevas de `hangar`. Una actualización cambia la herramienta, nunca las apps: no se redespliegan, no se reinician y no se tocan sus bases ni sus `.env`.

1. Se desarrolla y prueba la mejora en el PC y la VM, y se publica con un tag (`v1.3.0`).
2. Si es un cambio grande, se prueba en el VPS de prueba.
3. En el servidor:
   ```bash
   hangar self-update v1.3.0 --check   # changelog, migraciones y diff de vhosts, sin aplicar
   hangar self-update v1.3.0
   ```

Por dentro, `self-update` descarga y verifica el paquete, respalda la configuración, instala la versión junto a la actual, migra la configuración si cambió de formato, corre `install.sh --upgrade` (idempotente y sin cortes), regenera los vhosts con `nginx -t` y cambia `current`. Si algo falla, vuelve sola a la versión anterior; `hangar self-update --rollback` lo hace a mano. Con varios servidores, la versión nueva se prueba primero en uno.

**Qué significa cada número de versión**

| Cambio | Ejemplo | Qué implica |
| --- | --- | --- |
| Parche `1.2.0 → 1.2.1` | Corrección de un error | Se actualiza sin revisar nada |
| Menor `1.2 → 1.3` | Opción nueva de Nginx, el panel, un comando nuevo | Todo lo que funcionaba sigue igual; lo nuevo es opcional |
| Mayor `1.x → 2.0` | Cambio de formato que no se migra solo | Se lee la guía de migración antes de actualizar |

Los workflows de los proyectos son archivos completos en cada repo (D-107): una versión de hangar que los mejora no los cambia sola, y `hangar doctor` avisa cuáles conviene regenerar con `hangar ci setup`.

**Módulos.** Las piezas opcionales, como el panel de la Etapa 2, vienen dentro de la herramienta pero apagadas. Se activan con `hangar module enable <módulo>`, que corre solo la parte del instalador de ese módulo. Una versión con un módulo nuevo funciona igual que la anterior mientras el módulo no se active.

Los detalles exactos (paquetes, checksums, `schema_version`, reglas de compatibilidad) están en la especificación, sección 13.

**Mover todo a otro VPS, o recuperarse si uno se pierde**

1. `sudo ./install.sh --fresh` en el servidor nuevo.
2. `hangar config restore git@github.com:mi-org/infra-hostinger1.git` trae `server.yml` y el registro.
3. `hangar backup restore --all` recupera las bases, los `.env` y los certificados desde la copia externa.
4. `hangar apply --all` crea carpetas, vhosts y procesos.
5. Apuntar los DNS a la IP nueva y actualizar los secrets `<SERVIDOR>_HOST` y `<SERVIDOR>_KNOWN_HOSTS` en GitHub.
6. Volver a ejecutar el último workflow de cada app.

Para agregar un segundo servidor se repiten los pasos 1, 4 y 5 con un `server.yml` nuevo y un repo `infra-<servidor>` propio.

**Cómo se prueba el instalador**

Antes de publicar cada versión de `hangar`, se prueba en una VM o un VPS de prueba con Ubuntu 22.04 y 24.04: `--fresh` desde cero, `--adopt` sobre un servidor con apps, y `self-update` desde la versión anterior.

### 1.10 Entornos

Cada app puede tener los entornos que quieras: prod, qa, demo, dev u otros. Cada uno tiene su dominio, su rama o forma de despliegue, su base, sus variables y sus ajustes de Nginx, y se crea o se quita sin tocar los demás. El ejemplo completo está en 1.2.

**Qué tiene cada entorno**

- Carpeta `/srv/hangar/apps/<app>/<entorno>/` con sus releases y su `shared/`.
- Proceso PM2 `<app>-<entorno>` con puerto propio, si es API.
- `.env` propio, base propia y usuarios MySQL propios.
- Vhost y certificado propios.
- Backups con su propia frecuencia y retención.

**Cómo llega el código a cada entorno**

| Forma | Se configura con | Uso típico |
| --- | --- | --- |
| Por rama | `branch: qa` | dev y qa: cada push despliega |
| Manual | `deploy: manual` | demo: se despliega cuando tú decides |
| Promoción | `hangar promote <app> --from qa --to prod` | prod: llega exactamente lo que se probó en qa |

**Valores por defecto según el entorno**

- `prod` es protegido: los deploys esperan tu aprobación en GitHub, y restaurar o borrar pide doble confirmación.
- Los demás llevan `noindex`, usan una instancia y no tienen backups diarios salvo que se activen. Todo esto se puede cambiar por entorno.

**Crear y quitar entornos**

```bash
hangar env add api-tienda demo --from qa --copy-data   # copia configuración y datos anonimizados
hangar vars edit api-tienda@demo                       # completa sus variables
hangar apply api-tienda@demo                           # crea vhost, certificado, base y proceso
hangar promote api-tienda --from qa --to demo          # le pone la misma release que qa
hangar env remove api-tienda@demo                      # respalda y elimina
```

**DNS sin pasos extra.** Un registro A comodín (`*.tienda.cl` apuntando al VPS) en Namecheap o Hostinger hace que cualquier subdominio nuevo, como `demo-api.tienda.cl`, ya apunte al servidor. El certificado se sigue pidiendo por dominio, sin cambios.

**Recursos.** Cada entorno de API es un proceso que consume RAM, del orden de 100 a 300 MB según la app. Los entornos que no se usan a diario se pueden pausar con `hangar pause api-tienda@demo`, y `hangar doctor` avisa si la memoria del servidor pasa del 90 %.

**Entornos en proyectos**

- Un entorno es del proyecto completo: `hangar env add clinica demo --from qa` crea la web y la API de demo juntas, ya conectadas.
- Los dominios salen de `base_domain`: en prod, `<base>` para la web y `<componente>.<base>` para el resto; en los demás, `<entorno>.<base>` y `<entorno>-<componente>.<base>`. Se pueden fijar a mano con `domains`.
- Las referencias como `${api.url}` y `cors_origins: auto` se resuelven por entorno, así que nunca se cruza qa de la web con prod de la API.
- `hangar promote clinica --from qa --to prod` promueve todos los componentes: primero la API, con sus migraciones, y después la web. Si la API falla, la web no se toca.
- Rollback, logs, reinicios y variables siguen siendo por componente (`clinica/web@prod`), para no revertir la API cuando el problema era la web.

### 1.11 Base de datos: migraciones, respaldos y datos entre entornos

La forma recomendada es un estándar con herramienta libre: `hangar` define cuándo y cómo se migra de forma segura, igual para todas las apps, y cada proyecto elige con qué herramienta lo hace. Así ningún proyecto tiene que cambiar lo que ya usa, y todos tienen el mismo backup previo y el mismo comportamiento ante fallos.

**Lo que es igual para todas las apps**

- Las migraciones corren en el servidor, dentro de la release nueva y antes de activarla.
- Antes de migrar se hace un snapshot de la base del entorno.
- Migran con un usuario MySQL que puede cambiar tablas. La app corre con otro que solo lee y escribe datos.
- Si fallan, la versión activa sigue funcionando y el deploy queda en rojo.
- Todo queda en la auditoría: qué migraciones corrieron, en qué entorno y con qué resultado.

**Lo que elige cada proyecto**

```yaml
migrations:
  tool: command                  # command: tu herramienta | sql: ejecutor incluido | none
  command: npm run migrate       # Knex, Sequelize, Prisma, TypeORM, lo que use el proyecto
  status_command: npm run migrate:status   # opcional: para hangar migrate --status
  auto: true                     # false: el deploy espera a que corras hangar migrate
  timeout: 300s
data:
  sanitize: npm run db:sanitize  # anonimiza datos personales al copiar desde prod
  seed: npm run db:seed          # datos de ejemplo para demo o dev
```

Con `tool: sql`, el proyecto no necesita ninguna librería: basta una carpeta `migrations/` con archivos numerados (`001_crear_tablas.sql`, `002_agregar_cupones.sql`). `hangar` los aplica en orden y anota los aplicados en la tabla `_hangar_migrations`. Es la opción recomendada para proyectos nuevos sin preferencia.

`migrations` se puede ajustar por entorno: por ejemplo `auto: false` solo en `prod`, para revisar con `hangar migrate api-tienda@prod --status` antes de aplicar.

**Qué pasa durante un deploy con migraciones**

1. La release se extrae y se instalan sus dependencias.
2. Si hay migraciones pendientes, se toma el snapshot `pre-<release>` de la base del entorno.
3. Se ejecuta el comando de migración con las credenciales de `shared/.env.migrate`.
4. Si falla: el deploy se detiene y la versión activa sigue funcionando. MySQL no puede deshacer cambios de estructura a mitad de camino, así que la alerta indica si quedó alguna migración a medias y el comando para volver al snapshot.
5. Si funciona: se activa la release, se recarga y se hace el healthcheck.
6. Si el healthcheck falla, vuelve el código anterior pero no la base, porque revertirla borraría datos escritos después. La alerta incluye el comando `hangar db restore api-tienda@prod --snapshot pre-<release>` por si hace falta.

**Regla para que el rollback sea seguro:** cada migración debe ser compatible con la versión anterior del código. Primero se agregan columnas o tablas; recién en un deploy posterior, cuando la versión nueva está estable, se quitan las viejas. Nunca se renombra ni se borra en el mismo deploy que cambia el código que las usa.

**Respaldos por entorno**

```yaml
environments:
  prod:
    backups:
      daily: true
      keep_daily: 14
      keep_weekly: 8
  dev:
    backups:
      daily: false             # los snapshots antes de migrar se mantienen igual
```

**Datos entre entornos**

- `hangar db clone api-tienda --from prod --to qa` copia los datos y corre `data.sanitize`. Si el origen es protegido y la app no tiene script de anonimización, se detiene: hay que pasar `--no-sanitize` de forma explícita.
- `hangar db reset api-tienda@demo` vacía la base, aplica las migraciones y corre `data.seed`. Con `reset: daily` en el entorno, demo amanece limpia cada día.
- Nunca se copian datos hacia un entorno protegido sin doble confirmación.

## Etapa 2 – Panel de administración

El panel es una interfaz web sobre la misma librería de `hangar`. Todo lo que hace también se puede hacer por terminal, y se agrega por niveles de permiso para que el riesgo crezca de a poco. Se empieza cuando la Etapa 1 está terminada.

| Nivel | Qué permite | Riesgo si alguien entra | Cuándo |
| --- | --- | --- | --- |
| 1. Lectura | Ver apps, estado, releases, logs, recursos, backups y auditoría | Bajo: ve información, no cambia nada | Primera entrega |
| 2. Operación | Rollback, reinicio, pausa, promociones entre entornos, migraciones y reinicio de bases de prueba | Medio: puede detener apps, no leer secretos | Segunda entrega |
| 3. Administración | Crear, editar y quitar apps; dominios; variables de entorno | Alto: equivale a acceso SSH | Tercera entrega |

El panel se escribe en Angular para el frontend, que ya manejas, y Node.js con Fastify para el backend. Viene dentro de `hangar` como un módulo opcional: llega al servidor con `hangar self-update` y se activa con `hangar module enable panel` (ver 1.9).

### 2.1 Arquitectura y seguridad del panel

El panel no existe para Internet: solo se llega a él desde tus dispositivos conectados a Tailscale. Detrás de eso tiene su propio login con 2FA, y no puede ejecutar nada fuera de una lista cerrada de acciones.

**Componentes**

- **Tailscale** en el VPS y en tus dispositivos (PC y celular). El VPS recibe un nombre privado, como `vps.tu-red.ts.net`, con certificado HTTPS emitido por Tailscale.
- **Nginx** con un vhost que escucha solo en la IP de Tailscale (`100.x.y.z:443`), nunca en la IP pública. UFW no necesita abrir ningún puerto nuevo.
- **panel-api** (Node.js + Fastify) en `127.0.0.1:3900`, corriendo como usuario `hangar-panel`, sin shell.
- **panel-web** (Angular), archivos estáticos servidos por ese vhost.
- **SQLite** en `/var/lib/hangar/panel.db`: usuarios, sesiones y auditoría.

**Capas de seguridad**

1. **Red:** solo Tailscale. Las ACL de Tailscale permiten el puerto del panel solo a tus dispositivos.
2. **Login:** usuario, contraseña con hash `argon2` y TOTP obligatorio (Google Authenticator, Authy o similar). 5 intentos fallidos bloquean la cuenta por 15 minutos.
3. **Sesión:** cookie `HttpOnly`, `Secure` y `SameSite=Strict`, que vence tras 30 minutos sin uso o 8 horas en total. Token CSRF en cada petición que cambia algo.
4. **Permisos por rol:** `lector`, `operador` y `admin`, de acuerdo a los tres niveles. Sirve también si algún día das acceso a otra persona.
5. **Ejecución acotada:** `hangar-panel` no corre comandos libres. Usa una regla de sudoers que solo permite `hangar` con subcomandos fijos, y cada argumento se valida contra el registro (nombres de app existentes, releases existentes). No hay texto libre que llegue a una shell.
6. **Secretos de solo escritura:** el panel muestra las claves del `.env` con el valor oculto. Se puede reemplazar un valor, pero nunca leerlo completo.
7. **Reautenticación:** quitar una app, cambiar un dominio o editar variables pide de nuevo el código TOTP y escribir el nombre de la app.
8. **Auditoría:** cada acción queda registrada con usuario, IP, fecha, acción, argumentos y resultado. También quedan registradas las acciones hechas por terminal y por CI.

**Qué cambia en el riesgo:** con el acceso solo por Tailscale, la superficie expuesta a Internet es la misma que en la Etapa 1. El riesgo nuevo es que un dispositivo tuyo comprometido llegue al panel; para eso están el 2FA y la reautenticación.

### 2.2 Pantallas del panel

Cuatro pantallas cubren el uso diario. Los mockups muestran la estructura y el contenido, no el diseño visual final. Los datos son de ejemplo.

**Inicio:** todas las apps en una tabla, con el estado del servidor arriba.

&#91;embedded content: mockup · pantalla de inicio\]

Una fila destacada indica un problema: aquí, un deploy que falló el healthcheck y se revirtió solo. Un clic en la fila abre el detalle de la app.

**Detalle de una app:** releases, rollback y acciones. Las pestañas Logs, Variables, Configuración y Deploys comparten la misma cabecera.

&#91;embedded content: mockup · detalle de app, pestaña Releases\]

Los botones Reiniciar, Pausar y Volver a esta aparecen solo para los roles operador y admin. Un lector ve la misma pantalla sin acciones.

**Variables de entorno:** los valores nunca se muestran; solo se reemplazan.

&#91;embedded content: mockup · variables de entorno (solo rol admin)\]

Rotar la contraseña de la base cambia la contraseña en MySQL y en el `.env` a la vez, y recarga la API.

**Nueva app:** un asistente que valida el DNS y muestra exactamente qué se va a crear antes de aplicarlo.

&#91;embedded content: mockup · asistente de nueva app, paso 3\]

Si el DNS todavía no apunta al VPS, el botón Crear queda desactivado y el asistente indica qué registro A agregar en Namecheap o Hostinger.

Otras pantallas, más simples: login con TOTP, logs en vivo con filtro, backups con botón de restaurar (nivel 3) y auditoría filtrable por app, usuario y acción.

### 2.3 API interna del panel y permisos

Cada ruta llama a una función de la librería de `hangar`. El rol mínimo está en cada fila.

| Método y ruta | Qué hace | Rol mínimo |
| --- | --- | --- |
| `POST /api/auth/login`, `/totp`, `/logout` | Login en dos pasos y cierre de sesión | — |
| `GET /api/system` | CPU, RAM, disco, versión de Node y Nginx, uptime | lector |
| `GET /api/apps` | Apps con sus entornos, estado, release activa y último deploy | lector |
| `GET /api/apps/:app` | Configuración de la app (sin secretos) | lector |
| `GET /api/apps/:app/:env` | Detalle de un entorno: releases, migraciones aplicadas y recursos | lector |
| `GET /api/apps/:app/:env/logs` | Logs en vivo (Server-Sent Events) | lector |
| `GET /api/apps/:app/:env/deploys` | Historial de deploys con commit, rama, duración y resultado | lector |
| `GET /api/backups` | Backups y snapshots por app y entorno | lector |
| `GET /api/audit` | Registro de auditoría con filtros | lector |
| `POST /api/apps/:app/:env/rollback` | Activa una release anterior | operador |
| `POST /api/apps/:app/:env/restart`, `/pause`, `/resume` | Recarga, pausa o reactiva | operador |
| `POST /api/apps/:app/promote` | Promueve una release entre entornos (pide TOTP si el destino es protegido) | operador |
| `POST /api/apps/:app/:env/migrate` | Aplica migraciones pendientes con snapshot previo | operador |
| `POST /api/apps/:app/:env/db/reset` | Reinicia la base con datos de ejemplo. No se permite en entornos protegidos | operador |
| `POST /api/backups/:app/:env/run` | Backup inmediato | operador |
| `POST /api/apps/:app/:env/db/restore` | Restaura un backup o snapshot (pide TOTP) | admin |
| `POST /api/apps/:app/db/clone` | Copia datos entre entornos con anonimización (pide TOTP) | admin |
| `GET /api/apps/:app/:env/vars` | Claves del `.env` con valores ocultos | admin |
| `PUT /api/apps/:app/:env/vars/:key`, `DELETE` | Fija o quita una variable (pide TOTP) | admin |
| `POST /api/apps/:app/environments` | Crea un entorno (pide TOTP) | admin |
| `DELETE /api/apps/:app/:env` | Quita un entorno tras respaldarlo (pide TOTP y el nombre) | admin |
| `POST /api/apps/preview` | Muestra el diff de vhost, carpetas y bases sin aplicar nada | admin |
| `POST /api/apps` | Crea una app (pide TOTP) | admin |
| `PATCH /api/apps/:app` | Cambia la configuración, Nginx incluido (pide TOTP si toca dominios) | admin |
| `DELETE /api/apps/:app` | Quita la app con todos sus entornos tras respaldar (pide TOTP y el nombre) | admin |

En un proyecto, `:app` es el proyecto y las rutas de entorno llevan el componente, por ejemplo `/api/apps/clinica/qa/api/logs`. `POST /api/apps/:app/promote` sobre un proyecto promueve todos sus componentes en orden, y `POST /api/apps/:app/environments` crea el entorno para todos.

Las acciones largas, como crear una app o pedir un certificado, se ejecutan como tareas. La interfaz sigue su avance en vivo.

El panel no tiene un botón de “deploy desde GitHub”: los deploys siguen entrando solo por CI. Desde el panel se puede volver a activar una release que ya está en el servidor.

### 2.4 Construcción del panel por pasos

1. **Preparar la librería:** comprobar que todos los comandos de `hangar` respondan bien con `--json` y que `audit.log` registre usuario y origen.
2. **Activar el módulo:** `hangar module enable panel` agrega Tailscale, el usuario `hangar-panel`, su regla de sudoers y el vhost privado, y `hangar panel user add <usuario>` crea tu usuario con su QR de 2FA. Luego se instala Tailscale en tus dispositivos, con MagicDNS, HTTPS y las ACL.
3. **Probar los permisos:** confirmar que `hangar-panel` solo puede ejecutar los subcomandos permitidos de `hangar` y que cualquier otro comando es rechazado.
4. **Backend nivel 1:** Fastify, login con TOTP, sesiones, CSRF y las rutas de lectura. Pruebas automáticas de permisos.
5. **Frontend nivel 1:** pantallas de inicio, detalle de app (sin acciones), logs en vivo, backups y auditoría.
6. **Publicar el panel:** el código vive en `hangar/panel` y se instala con la herramienta, así cualquier servidor con el módulo activo lo tiene. Su vhost escucha solo en la IP de Tailscale. *Entrega 1: panel de solo lectura.*
7. **Nivel 2:** rollback, reinicio, pausa y backup inmediato, con confirmaciones y auditoría. *Entrega 2.*
8. **Nivel 3:** asistente para crear apps con vista previa del diff, edición de configuración, variables de entorno de solo escritura y eliminación con respaldo. *Entrega 3.*
9. **Pruebas de seguridad:** intentar entrar desde fuera de Tailscale, sin TOTP, con un rol menor y con argumentos manipulados (nombres de app inexistentes, rutas con `../`). Todo debe fallar y quedar en la auditoría.

## Operación diaria

Tareas comunes una vez terminada la Etapa 1. Entre paréntesis, dónde se hacen en el panel cuando llegue la Etapa 2.

| Tarea | Cómo |
| --- | --- |
| Publicar un cambio | Push a la rama del entorno: `develop` a dev, `qa` a qa, `main` a prod tras tu aprobación |
| Desplegar en un entorno manual | GitHub → Actions → *Run workflow*, escribiendo el entorno |
| Pasar lo probado en qa a prod | `hangar promote <app> --from qa --to prod` (Detalle → Promover) |
| Pasar un proyecto completo a prod | `hangar promote <proyecto> --from qa --to prod`: primero la API, después la web |
| Volver a la versión anterior | `hangar rollback <app>@<entorno>` o `<proyecto>/<componente>@<entorno>` (Detalle → Releases) |
| Ver por qué falla una API | `hangar logs <app>@<entorno> --follow` (Detalle → Logs) |
| Cambiar una variable | `hangar vars set <app>@<entorno> CLAVE=valor` (Detalle → Variables) |
| Crear un entorno | `hangar env add <app o proyecto> <entorno> --from <otro>`, completar variables y `hangar apply`. En un proyecto crea todos los componentes juntos |
| Juntar o separar apps | `hangar project merge <app> <app> --as <proyecto>` o `hangar project split <proyecto>` |
| Copiar datos de prod a qa | `hangar db clone <app> --from prod --to qa` |
| Dejar demo limpia | `hangar db reset <app>@demo`, o `reset: daily` en el entorno |
| Aplicar migraciones a mano | `hangar migrate <app>@<entorno>` |
| Subir el límite de archivos | `nginx.max_body_size` en el YAML (para la app, un entorno o una ruta) y `hangar apply` |
| Agregar una app o un proyecto | Apuntar el DNS, `hangar new <nombre>`, `hangar apply <nombre>`, preparar el repo con `hangar ci setup <nombre>`, agregar el workflow y hacer push (Nueva app) |
| Activar el panel u otro módulo | `hangar self-update` a una versión que lo incluya y `hangar module enable <módulo>` |
| Agregar un dominio | Agregarlo en `aliases` del entorno con `hangar edit` y luego `hangar apply` |
| Pausar un entorno | `hangar pause <app>@<entorno>` (Detalle → Pausar) |
| Quitar un entorno o una app | `hangar env remove <app>@<entorno>` o `hangar remove <app>`. Dejan backup final de bases y `.env` |
| Restaurar una base | `hangar db restore <app>@<entorno> <fecha>` |
| Revisar la salud general | `hangar doctor` y `hangar status` (Inicio) |
| Actualizar la herramienta | `hangar self-update <versión>`; si falla, `hangar self-update --rollback` |
| Preparar otro VPS | `git clone` de `hangar` y `sudo ./install.sh --fresh` (ver 1.9) |
| Mover un servidor completo | Pasos de “Mover todo a otro VPS” en 1.9 |

## Orden de construcción

Cada paso se apoya en el anterior. La Etapa 1 deja todo operativo, y el panel empieza solo cuando se cumplen sus criterios de cierre.

&#91;embedded content: orden de construcción · 11 pasos en 2 etapas\]

El panel no empieza hasta cumplir los criterios de cierre de la Etapa 1. Cada entrega del panel se puede usar apenas termina.
