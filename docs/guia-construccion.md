# Guía de construcción de Hangar

Dec 13, 2026 · @Victor Faundez

## Resumen

`hangar` se construye y se prueba completo en tu PC, dentro de una máquina virtual con Ubuntu. Solo cuando pasa todas las pruebas se instala en el VPS y se migran los proyectos. Esta guía dice qué instalar en tu PC, cómo organizar el repo, en qué orden construir cada pieza y cómo saber que cada una está lista.

El qué y el porqué de cada pieza están en `docs/plan.md`. Los detalles exactos (rutas, nombres, protocolos, formatos, códigos de salida y valores por defecto) están en `docs/especificacion.md`. Esta guía cubre el orden de construcción y las pruebas.

Principios de construcción:

- **Nada se prueba por primera vez en producción.** Cada hito se cierra con pruebas en la VM local.
- **La VM se destruye y se recrea a menudo.** Si algo solo funciona en una VM “que ya tenía cosas”, no funciona.
- **Todo comando es idempotente:** correrlo dos veces da el mismo resultado.
- **Toda la lógica vive en la librería `core`.** El CLI, `ci-gate` y el panel solo la llaman.

## Recorrido del desarrollo

&#91;embedded content: recorrido de cada versión · del PC al VPS real\]

Tu VPS real solo recibe versiones que ya pasaron la checklist completa en un servidor de prueba.

## Qué necesitas en tu PC

| Herramienta | Para qué | Nota |
| --- | --- | --- |
| Git | Control de versiones | — |
| Node.js 26 LTS | Desarrollar y correr las pruebas de `hangar` | La misma versión que usará la herramienta en el servidor |
| VS Code (o tu editor) | Editar | Extensiones recomendadas: ESLint, YAML, ShellCheck |
| Multipass | Levantar VMs de Ubuntu 24.04 en segundos | Funciona en Windows, macOS y Linux. En Windows usa Hyper-V o VirtualBox, y hay que habilitar los montajes con `multipass set local.privileged-mounts=true` |
| ShellCheck | Revisar `install.sh` y los scripts Bash | Opcional en el PC: también corre en `ci.yml` y dentro de la VM |
| Cuenta de GitHub | Repo `hangar` y, al final, repos de ejemplo | Personal u organización: el código no depende de cuál |

Las herramientas de desarrollo del repo (`dev/vm.mjs`, scripts de prueba) están escritas en Node, así que funcionan igual en Windows, macOS y Linux.

Recursos mínimos libres en tu PC para la VM: 2 núcleos, 4 GB de RAM y 20 GB de disco.

Para probar los workflows de GitHub Actions de punta a punta hace falta un servidor accesible desde Internet (ver “Entorno de pruebas”). Puede ser un VPS de prueba barato que se borra después.

## Stack y decisiones técnicas

| Pieza | Tecnología | Por qué |
| --- | --- | --- |
| `core`, `hangar`, `ci-gate` | Node.js 26 + TypeScript | Tu stack. TypeScript evita errores en una herramienta que toca el servidor |
| Empaquetado | esbuild: un solo archivo JS por binario | El servidor no necesita `npm install` para la herramienta |
| Runtime de la herramienta | Node 26 propio en `/opt/hangar/runtime` | Independiente de las versiones de Node de tus apps |
| CLI | `commander` | Subcomandos y ayuda automática |
| YAML y validación | `yaml` + `ajv` con JSON Schema | Errores claros, con línea y campo, antes de tocar nada |
| Plantillas de Nginx | `eta` | Plantillas simples, sin lógica compleja |
| Ejecución de comandos | `execa` | Argumentos como lista, nunca concatenados: evita inyección de comandos |
| MySQL | `mysql2` + `mysqldump` | Crear bases y usuarios, backups |
| Bloqueos | `proper-lockfile` | Un deploy por entorno a la vez |
| Instalador | Bash + ShellCheck | Debe correr antes de que exista Node en el servidor |
| Pruebas unitarias | Vitest | Rápidas, en tu PC, sin VM |
| Pruebas de integración | Vitest en el PC, que ejecuta los comandos dentro de la VM con `multipass exec` | Prueban el comportamiento real en Ubuntu desde cualquier sistema operativo |
| Revisión de workflows | `actionlint` | Detecta errores en los YAML de GitHub Actions sin ejecutarlos |
| Panel: backend | Fastify + `better-sqlite3` + `otplib` + `argon2` | Etapa 2 |
| Panel: frontend | Angular | Etapa 2. Tu stack |

Versiones de Node para las apps: el valor por defecto de `node` en el registro pasa a ser `24`, porque Node 20 ya no recibe soporte. Cada app puede fijar la suya.

## Estructura del repo `hangar`

Un monorepo con npm workspaces. Cada paquete se compila a un solo archivo en `dist/` y la release es un `.tar.gz` con todo lo que el servidor necesita.

```
hangar/
  packages/
    core/                  toda la lógica (ver módulos)
      src/
      test/                pruebas unitarias con fixtures YAML
    cli/                   hangar: solo parsea argumentos y llama a core
    ci-gate/               comando forzado de SSH
    panel-api/             Etapa 2
    panel-web/             Etapa 2 (Angular)
  schema/
    server.schema.json     validación de server.yml
    app.schema.json        validación de apps y proyectos
  templates/
    nginx/                 static.conf, api.conf, redirect.conf, maintenance.html
    snippets/              tls.conf, security-headers.conf, acme.conf
    pm2/                   ecosystem.config.eta
    systemd/ cron/ logrotate/ sudoers/ fail2ban/
  installer/
    install.sh             punto de entrada: sin modo (instala o revisa), --upgrade, --config
    lib/                   pasos base en Bash: users, ssh, firewall, nginx, mysql, node, pm2, rclone, age
    modules/               módulos opcionales: panel.sh (Etapa 2)
  migrations/              cambios de formato de configuración entre versiones de hangar
  scripts/
    setup-github-repo.sh   crea environments y secrets en un repo de proyecto con la CLI gh
  templates/ci/
    deploy-static.yml      workflow completo para el repo de una web (hangar ci setup, D-107)
    deploy-api.yml         workflow completo para el repo de una API
  .github/workflows/
    ci.yml                 pruebas del propio hangar
    release.yml            arma el .tar.gz al crear un tag
  dev/
    vm.mjs                 crea, destruye y restaura la VM de pruebas (npm run vm -- <comando>)
    server.dev.yml         server.yml para la VM
    apps/                  registros de las apps de ejemplo
    keys/                  llaves de deploy de la VM (en .gitignore)
  examples/
    demo-api/              API Express + MySQL con migraciones SQL
    demo-web/              Angular mínimo que lee config.json
  test/
    integration/           pruebas contra la VM
  docs/
    plan.md                qué hace el sistema y por qué
    especificacion.md      detalles exactos
    guia-construccion.md   esta guía, con el avance marcado
    decisiones.md          decisiones tomadas durante la construcción
    uso.md                 guía de uso (se escribe en M9)
  CHANGELOG.md
  CLAUDE.md
```

## Módulos de la librería `core`

Cada módulo tiene una responsabilidad y sus propias pruebas. Los que tocan el sistema (Nginx, MySQL, PM2) se prueban con un ejecutor falso en las pruebas unitarias y con la VM en las de integración.

| Módulo | Responsabilidad | Se prueba con |
| --- | --- | --- |
| `config` | Lee `server.yml` y los registros, valida con el schema, resuelve `defaults`, entornos, componentes, `base_domain` y referencias como `${api.url}`. Devuelve una configuración final por entorno | Unitarias con fixtures: cada caso del plan tiene su YAML de entrada y su resultado esperado |
| `naming` | Nombres de carpetas, procesos, bases, usuarios y dominios a partir de app, componente y entorno | Unitarias |
| `state` | Lee y escribe `state.json` de forma atómica (archivo temporal + rename) y asigna puertos | Unitarias |
| `audit` | Escribe una línea JSON por acción en `audit.log` | Unitarias |
| `exec` | Ejecuta comandos con lista de argumentos, como otro usuario si hace falta, con timeout y log | Unitarias con ejecutor falso |
| `lock` | Candado por app y entorno | Unitarias |
| `nginx` | Renderiza vhosts, corre `nginx -t`, aplica o revierte, recarga | Unitarias de render (snapshots) + integración |
| `certs` | Pide y renueva certificados. Modos: `letsencrypt`, `letsencrypt-staging`, `self-signed` | Integración (self-signed en la VM) |
| `dns` | Verifica que un dominio apunta a la IP del servidor | Unitarias con resolver falso |
| `mysql` | Crea bases y los dos usuarios, dump, restore, clone | Integración |
| `pm2` | Genera el ecosystem y hace start, reload y stop como usuario `hangar-apps` | Integración |
| `releases` | Extrae paquetes, reutiliza `node_modules`, cambia el symlink, limpia releases viejas | Unitarias en carpeta temporal + integración |
| `migrations` | Ejecuta el comando del proyecto o el ejecutor SQL, con snapshot previo | Integración |
| `deploy` | Orquesta deploy, promote y rollback con healthcheck | Integración |
| `vars` | Lee y escribe `.env` sin exponer valores | Unitarias |
| `backups` | Backups programados, retención y copia con `rclone` | Integración con un remoto local |
| `doctor` | Revisiones de salud y alertas | Unitarias + integración |
| `gitconfig` | Commit automático en `/etc/hangar` y push diario | Integración |
| `selfupdate` | Instala otra versión, aplica migraciones de configuración, rollback | Integración |

**Modo de prueba en seco.** Todos los comandos que cambian algo aceptan `--dry-run`: muestran qué harían (archivos, comandos y diff) sin ejecutarlo. Es lo primero que se construye en cada módulo y facilita las pruebas.

## Entorno de pruebas

Hay tres niveles. Cada uno detecta problemas que el anterior no puede ver.

| Nivel | Dónde | Qué prueba | Cuándo |
| --- | --- | --- | --- |
| Unitarias | Tu PC, `npm test` | Configuración, nombres, render de plantillas, lógica de deploy con ejecutor falso | En cada cambio, y en `ci.yml` en cada push |
| Integración | VM Ubuntu 24.04 en tu PC | Instalador, Nginx, MySQL, PM2, releases, migraciones, backups | Al cerrar cada hito |
| Punta a punta | VPS de prueba con IP pública | GitHub Actions real, Let's Encrypt real, flujo completo con los proyectos de ejemplo | Antes de cada versión |

**La VM local**

`dev/vm.mjs` envuelve los comandos de Multipass y se usa como `npm run vm -- up | install | snapshot | restore | destroy | ssh | exec <comando>`. Por dentro equivale a:

```bash
# crear la VM con el repo montado
multipass launch 24.04 --name hangar --cpus 2 --memory 4G --disk 20G
multipass mount . hangar:/home/ubuntu/hangar

# instalar como en un servidor nuevo
multipass exec hangar -- sudo /home/ubuntu/hangar/installer/install.sh --fresh --config /home/ubuntu/hangar/dev/server.dev.yml

# guardar un punto limpio y volver a él
multipass stop hangar && multipass snapshot hangar --name instalado
multipass restore hangar.instalado

# empezar de cero
multipass delete --purge hangar
```

**Dominios y certificados en la VM.** Let's Encrypt no puede validar una VM de tu PC, así que `server.dev.yml` usa `certs.mode: self-signed`. Para los dominios se usa un servicio que resuelve la IP dentro del nombre, como `api.192-168-64-5.sslip.io`, sin tocar ningún DNS.

**Simular a GitHub Actions desde tu PC.** El deploy es un paquete enviado por SSH a `ci-gate`, así que se reproduce igual desde la terminal:

```bash
tar -C examples/demo-api -czf - . | ssh -i dev/keys/deploy hangar-deploy@<ip-vm> deploy demo-api <commit> main usuario/demo-api
```

**El VPS de prueba.** Para la prueba de punta a punta se usa un VPS barato, de Hostinger u otro proveedor, con un subdominio de prueba apuntando a él. Ahí corren los workflows reales y Let's Encrypt en modo `letsencrypt-staging` y luego real. Se borra o se reinstala con `--fresh` antes de cada versión. Esta prueba se hace al final (M9) y la coordina el usuario.

Alternativa para probar solo los workflows sin VPS: la acción oficial de Tailscale conecta el runner de GitHub a la red privada y le permite llegar por SSH a la VM local. Los certificados reales de Let's Encrypt siguen necesitando un servidor público.

## Hitos de la Etapa 1

Cada hito deja algo que funciona y se puede probar. No se pasa al siguiente sin cumplir su criterio de “listo”. Las secciones citadas (1.2, 1.4…) son las del plan.

### M0 – Repo y herramientas

- [x] Monorepo con npm workspaces, TypeScript, ESLint y Vitest
- [x] Build con esbuild a un archivo por binario (`hangar`, `ci-gate`)
- [x] `ci.yml`: lint, pruebas unitarias y ShellCheck en cada push
- [x] `dev/vm.mjs` con los comandos `up`, `install`, `snapshot`, `restore`, `destroy`, `ssh` y `exec`
- [x] `dev/server.dev.yml` con `certs.mode: self-signed`
- [x] `docs/decisiones.md` creado, con el formato de la sección "Registro de decisiones" de `CLAUDE.md`
- [x] `.gitignore` con `dist/`, `node_modules/`, `dev/keys/` y archivos `.env`

**Listo cuando:** `npm test` pasa en tu PC y en GitHub, y `npm run vm -- up` deja una VM Ubuntu 24.04 con el repo montado.

### M1 – Configuración

- [x] JSON Schema de `server.yml` y de apps y proyectos (todos los campos de 1.2)
- [x] Resolución de `defaults`, entornos, componentes, `base_domain`, `routing` y referencias `${componente.url}`
- [x] `hangar validate` con errores que indican archivo, línea y campo
- [x] `hangar show <app>@<entorno>`: muestra la configuración final ya resuelta
- [x] Fixtures con todos los ejemplos del plan: app sola con cuatro entornos, web sola, proyecto `clinica`, `same-domain`

**Listo cuando:** cada ejemplo del plan produce la configuración esperada y cada error típico (dominio repetido, referencia a un componente inexistente, campo desconocido) da un mensaje claro.

### M2 – Instalador

- [x] `install.sh --fresh`, `--adopt` y `--upgrade`, con `--config` para correr sin preguntas
- [x] Grupo `hangar`, carpetas y permisos de la especificación, sección 1
- [x] `/etc/hangar` como repo git con su `.gitignore`, y `/etc/hangar/secrets/` fuera de git
- [x] Usuarios `admin`, `apps` y `deploy`; hardening de SSH, UFW y fail2ban (1.1)
- [x] Nginx, Certbot, MySQL, nvm, PM2 y rclone, instalando solo lo que falta
- [x] Runtime de Node propio en `/opt/hangar/runtime` y la herramienta en `/opt/hangar/<versión>`
- [x] Llaves de deploy `standard` y `protected` con su línea en `authorized_keys`
- [x] Cron de backups, `doctor` y push de configuración
- [x] `--adopt` no modifica vhosts, procesos PM2 ni puertos existentes

**Listo cuando:** en una VM nueva, `--fresh` termina con `hangar doctor` en verde; correrlo una segunda vez no cambia nada; y `--adopt` sobre una VM con una app “antigua” corriendo la deja intacta.

### M3 – Provisión de apps y entornos

- [x] `hangar apply` completo (1.3): carpetas, bases y usuarios, `.env` y `.env.migrate`, vhost HTTP, certificado, vhost HTTPS, registro en PM2
- [x] `--dry-run` y diff antes de aplicar
- [x] `hangar env add`, `env remove`, `pause`, `resume`, `remove`
- [x] `hangar vars` con valores ocultos y copia cifrada antes de cada cambio
- [x] `hangar project merge` y `split`
- [x] `state.json`, `audit.log` y commit automático en `/etc/hangar`

**Listo cuando:** en la VM se crean y se borran los ejemplos (app sola, web sola y proyecto) sin dejar restos, y `apply` repetido no cambia nada.

### M4 – Releases y deploy

- [x] `ci-gate` con sus dos alcances (`standard` y `protected`), validación de repo, rama y entorno, y límite de tamaño
- [x] `hangar deploy`: extraer, reutilizar `node_modules`, symlink atómico, reload, healthcheck y rollback automático
- [x] Deploy de webs con `config.json` por entorno
- [x] `rollback`, `releases`, `promote` (incluido el orden API → web en proyectos)
- [x] Candado por entorno y limpieza según `keep_releases`

**Listo cuando:** desde tu PC, con `tar | ssh`, se despliegan los proyectos de ejemplo; un healthcheck que falla a propósito vuelve solo a la versión anterior; dos deploys simultáneos al mismo entorno no se pisan; y la llave `standard` no puede desplegar en `prod`.

### M5 – Migraciones y datos

- [x] `migrations.tool`: `command`, `sql` (con la tabla `_hangar_migrations`) y `none`
- [x] Snapshot antes de migrar y retención de los últimos 5
- [x] `hangar migrate` con `--status`, y `auto: false` por entorno
- [x] `db backup`, `restore`, `clone` (con `sanitize` obligatorio desde entornos protegidos) y `reset` con `seed`
- [x] `reset: daily` programado

**Listo cuando:** una migración fallida deja la versión activa funcionando y avisa con el comando de restauración; un clon de prod a qa queda anonimizado; y demo vuelve a sus datos de ejemplo cada noche.

### M6 – Nginx avanzado

- [x] Todas las opciones de la tabla de 1.4, por app, entorno y ruta (`locations`)
- [x] `nginx.extra` y `nginx.template` propios
- [x] `routing: same-domain` para proyectos
- [x] `noindex` y `basic_auth` en entornos que no son prod, con `hangar basic-auth set|remove`
- [x] Restauración automática si `nginx -t` falla

**Listo cuando:** cada opción tiene una prueba de render y una de integración (por ejemplo, una subida de 150 MB pasa en `/api/archivos` y falla en otra ruta), y un snippet con error no deja Nginx caído.

### M7 – Workflows reutilizables

- [x] `deploy-static.yml`: `build` true o false, aviso de build olvidado, verificación de `index.html`
- [x] `deploy-api.yml`: `npm ci`, tests y empaquetado sin `node_modules` ni `.env`
- [x] Tres jobs (`build`, `resolve`, `deploy`) e inputs de la especificación, sección 6
- [x] Uso de la llave protegida solo dentro del *environment* `production` de GitHub
- [x] `scripts/setup-github-repo.sh` y `hangar ci setup`, `hangar ci rotate-keys`
- [x] `release.yml`: paquete `.tar.gz` y `SHA256SUMS` (el tag `v1` se dejó de mover en D-107)
- [x] `actionlint` en `ci.yml`

**Listo cuando:** `actionlint` pasa, y los pasos de empaquetado y envío de cada workflow, ejecutados localmente contra la VM con el mismo comando `ssh`, despliegan los ejemplos. La ejecución real en GitHub se valida en M9.

### M8 – Operación y mantenimiento

- [x] Backups diarios con `rclone` cifrado y retención por entorno; copias locales de `.env` cifradas con `age`
- [x] `hangar doctor` con alertas por email y Telegram, y `hangar alert test`
- [x] `hangar logs` y `status`
- [x] `schema_version` en `server.yml`, registros y `state.json`, y el sistema de migraciones de configuración (`migrations/`) con una migración de ejemplo probada
- [x] `self-update` con `--check` y `--rollback`, usando `install.sh --upgrade`; `hangar version`
- [x] `hangar module enable|disable` con un módulo de prueba
- [x] `config restore` y `backup restore --all`
- [x] Tareas programadas de la especificación, sección 10

**Listo cuando:** se recupera un servidor completo en una VM nueva solo con el repo `infra-<servidor>` y la copia externa; un `self-update` entre dos versiones locales con una migración de configuración funciona sin reiniciar apps; y un `self-update` a una versión con un error a propósito vuelve sola a la anterior.

### M9 – Versión 1.0.0

Este es el único hito que necesita al usuario: un VPS de prueba con IP pública, un subdominio apuntando a él y los repos de ejemplo en GitHub. Al llegar aquí, la sesión prepara todo lo que puede (README, `docs/uso.md`, CHANGELOG, instrucciones paso a paso para la prueba) y se detiene a pedirlos.

- [ ] Checklist de pruebas completa en el VPS de prueba (ver más abajo)
- [x] README, guía de uso y CHANGELOG
- [ ] Tag `v1.0.0`; `release.yml` publica el `.tar.gz`

**Listo cuando:** la checklist está en verde con la versión publicada, no con el código local.

## Hitos de la Etapa 2: panel

Empieza cuando `v1.0.0` está instalada y estable. Se prueba en la misma VM, con Tailscale instalado también en tu PC.

### P1 – Acceso y base del backend

- [x] Módulo `panel` en el instalador: Tailscale, usuario `panel` y su regla de sudoers
- [x] `panel-api` con Fastify: login, TOTP, sesiones, CSRF y roles
- [x] Usuarios en SQLite y CLI `hangar panel user add|remove|reset-totp`

**Listo cuando:** el panel responde solo por la IP de Tailscale, nunca por la pública, y el login sin TOTP o con 5 intentos fallidos es rechazado.

*Estado: código y pruebas unitarias terminados; falta comprobar el criterio en un servidor con Tailscale (D-067).*

### P2 – Nivel 1: lectura

- [x] Rutas de lectura de 2.3
- [x] Pantallas de inicio, detalle de app o proyecto, logs en vivo, backups y auditoría

**Listo cuando:** el panel muestra lo mismo que `hangar status` y `hangar logs`, y el rol lector no ve ningún botón de acción.

*Estado: código terminado y probado en modo demo (`npm run panel:demo`); falta compararlo con `hangar status` y `hangar logs` en un servidor.*

### P3 – Nivel 2: operación

- [x] Rollback, reinicio, pausa, promoción, migraciones, reset de bases de prueba y backup inmediato
- [x] Confirmaciones y registro en la auditoría

**Listo cuando:** cada acción del panel deja el mismo resultado que su comando de `hangar` y queda en `audit.log` con usuario e IP.

*Estado: código terminado, con pruebas unitarias del comando exacto que corre cada acción y probado en modo demo; falta comprobar en un servidor que `audit.log` registra al usuario del panel y su IP (D-075, D-078).*

### P4 – Nivel 3: administración

- [x] Asistente de nueva app o proyecto con vista previa del diff
- [x] Edición de configuración y de Nginx
- [x] Variables de solo escritura, restaurar y clonar bases
- [x] Crear y quitar entornos
- [x] Reautenticación con TOTP en acciones sensibles

**Listo cuando:** se puede crear, operar y borrar el proyecto de ejemplo completo sin usar la terminal.

*Estado: código terminado, con pruebas de los comandos exactos, de la regla de sudoers y de los permisos de cada ruta, y probado en modo demo. El asistente crea apps sueltas; un proyecto (web + API) se arma con dos apps y `hangar project merge`, o editando el registro en el panel. Falta recorrer el criterio con el proyecto de ejemplo en un servidor (D-079 a D-082).*

### P5 – Pruebas de seguridad

- [x] Acceso desde fuera de Tailscale
- [x] Rol menor intentando acciones de admin
- [x] Argumentos manipulados: nombres inexistentes, `../`, caracteres especiales
- [x] CSRF sin token y sesión vencida

**Listo cuando:** todos los intentos fallan y quedan registrados.

*Estado: `packages/panel-api/test/security.test.ts` prueba los cuatro casos contra todas las rutas que cambian algo. Comprueba que cada intento falla, que no llega a hangar y que queda en Accesos. Falta repetir las comprobaciones de red en un servidor con Tailscale (`docs/pruebas-vps.md`, sección "Panel"). D-083.*

## Proyectos de ejemplo para probar

Viven en `examples/` y en repos de GitHub propios para probar los workflows. Cubren todos los casos del plan, así ninguna función queda sin probar antes de tocar tus proyectos reales.

| Ejemplo | Qué es | Qué prueba |
| --- | --- | --- |
| `demo-api` | Express + MySQL, migraciones SQL, `/health` que revisa la base, ruta de subida de archivos | API sola, migraciones, healthcheck, `locations` de Nginx |
| `demo-web` | Angular mínimo que lee `assets/config.json` y llama a la API | Web con `build: true`, `config.json` por entorno |
| `demo-web-prebuilt` | La misma web con `www/` ya compilado en el repo | `build: false` y el aviso de build olvidado |
| `demo-proyecto` | `demo-api` + `demo-web` como proyecto, con prod, qa y demo | Componentes, `base_domain`, `${api.url}`, `cors_origins: auto`, promoción en orden |
| `demo-same-domain` | El proyecto anterior con `routing: same-domain` | API bajo `/api` sin CORS |
| `demo-fallida` | Una API cuyo `/health` falla, y una migración que falla | Rollback automático y migración fallida |

## Checklist de pruebas antes de instalar en el VPS

Se corre completa en el VPS de prueba con la versión publicada.

**Instalación**

- [ ] `install.sh --fresh` en un servidor nuevo termina con `doctor` en verde
- [ ] Segunda ejecución sin cambios
- [ ] `--adopt` sobre un servidor con una app antigua no la interrumpe
- [ ] `nmap` desde fuera muestra solo 22, 80 y 443, y MySQL no responde desde fuera

**Deploy**

- [ ] Push a `develop`, `qa` y `main` despliega en dev, qa y prod (esta última tras aprobación)
- [ ] *Run workflow* despliega en demo
- [ ] Promoción de qa a prod de una app sola y de un proyecto
- [ ] Rollback manual y automático
- [ ] La llave `standard` no puede desplegar en prod
- [ ] Webs con `build: true` y `build: false`

**Base de datos**

- [ ] Migración correcta con snapshot previo
- [ ] Migración fallida: la versión activa sigue funcionando
- [ ] Clon de prod a qa anonimizado y reset diario de demo
- [ ] Restauración de un backup desde la copia externa

**Configuración**

- [ ] Crear y quitar un entorno completo
- [ ] `project merge` y `split` sin perder releases ni datos
- [ ] Subida grande solo en la ruta configurada
- [ ] Un snippet de Nginx con error no deja el sitio caído

**Mantenimiento**

- [ ] Alertas de prueba por el canal elegido
- [ ] `self-update` y `--rollback`
- [ ] Recuperación completa en un servidor nuevo con `config restore` y `backup restore --all`

## Publicar una versión e instalar en el VPS

1. Crear el tag (`git tag v1.0.0 && git push --tags`). `release.yml` corre las pruebas y publica el `.tar.gz`.
2. Correr la checklist en el VPS de prueba con esa versión.
3. En tu VPS de Hostinger: snapshot desde hPanel.
4. Instalar con `install.sh` y tu `server.yml` (igual en un VPS nuevo o con apps).
5. Migrar las apps una por una como indica la sección 1.8 del plan, completando para cada una el inventario que está en el plan.
6. Para versiones siguientes: probar en el VPS de prueba y luego `hangar self-update <versión>` en el real.

## Qué falta decidir

Nada bloquea la construcción de M0 a M8: las decisiones abiertas tienen un valor por defecto en la especificación, sección 14, y el código soporta todas las opciones. Estas se definen recién al llegar a M9 o al instalar en el VPS:

| Decisión | Cuándo |
| --- | --- |
| VPS de prueba y subdominio de prueba | M9 |
| Cuenta u organización de GitHub para los repos de ejemplo | M9 |
| Canal real de alertas (bot de Telegram o cuenta de correo) | M9 |
| Destino real de backups (Backblaze B2, Google Drive u otro servidor) | M9 |
| Nombre de tu servidor real, como `hostinger1` | Instalación en el VPS |
