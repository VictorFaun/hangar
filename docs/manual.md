# Manual de Hangar

Todo lo que se puede hacer con Hangar, ordenado por tema. Cada acción indica dónde se hace: en el **panel**, con un **comando** o con los dos. Lo que solo se hace por comando está en la misma sección, marcado **[solo comando]**.

Corresponde a Hangar **1.0.0-rc.5**.

---

## Índice

1. [Cómo leer este manual](#1-cómo-leer-este-manual)
2. [Instalar y actualizar Hangar](#2-instalar-y-actualizar-hangar)
3. [El panel y sus usuarios](#3-el-panel-y-sus-usuarios)
4. [Estado del servidor](#4-estado-del-servidor)
5. [Seguridad del servidor](#5-seguridad-del-servidor)
6. [Secretos del servidor](#6-secretos-del-servidor)
7. [Crear una app](#7-crear-una-app)
8. [Ver y editar una app](#8-ver-y-editar-una-app)
9. [Conectar el repo de GitHub](#9-conectar-el-repo-de-github)
10. [Deploys, releases y rollback](#10-deploys-releases-y-rollback)
11. [Operar un entorno: reiniciar, pausar y logs](#11-operar-un-entorno-reiniciar-pausar-y-logs)
12. [Variables de la API](#12-variables-de-la-api)
13. [Migraciones](#13-migraciones)
14. [Base de datos](#14-base-de-datos)
15. [Backups](#15-backups)
16. [Entornos](#16-entornos)
17. [Dominios y Nginx](#17-dominios-y-nginx)
18. [Proyectos: unir y separar apps](#18-proyectos-unir-y-separar-apps)
19. [Pasar a Hangar una app que ya corre en el servidor](#19-pasar-a-hangar-una-app-que-ya-corre-en-el-servidor)
20. [Eliminar una app](#20-eliminar-una-app)
21. [Auditoría y accesos](#21-auditoría-y-accesos)
22. [Módulos](#22-módulos)
23. [Mover o recuperar el servidor](#23-mover-o-recuperar-el-servidor)
24. [Referencia del registro](#24-referencia-del-registro)
25. [Si algo sale mal](#25-si-algo-sale-mal)

---

## 1. Cómo leer este manual

### Comandos

- Se corren en el servidor, con `sudo`: `sudo hangar <comando>`.
- Cada entorno se nombra con `<app>@<entorno>`, por ejemplo `api-tienda@qa`. En un proyecto es `<proyecto>/<componente>@<entorno>`, por ejemplo `mi-club/api@prod`. Sin componente (`mi-club@prod`), el comando actúa sobre todos: primero las APIs y después las webs.
- Los comandos que solo leen asumen `prod` si no indicas el entorno. Los que cambian o borran datos siempre lo exigen.
- **Todo comando que cambia algo acepta `--dry-run`**: muestra lo que haría, sin hacerlo.
- `--json` da una salida estable, para scripts.
- En un entorno protegido (`prod`), los comandos peligrosos piden confirmación. En scripts se confirma con `--confirm <app>`, y `-y` o `--yes` salta la pregunta.

### Panel

- **Roles**:
  - `lector`: ve todo, sin acciones;
  - `operador`: además reinicia, pausa, vuelve a una release, promueve, migra y saca backups;
  - `admin`: además crea y edita apps, entornos, variables y bases, y administra usuarios, seguridad y el servidor.
- **TOTP**: las acciones de administración piden el código de tu app de 2FA. Vale 5 minutos.
- **En un entorno protegido**, el panel pide escribir el nombre de la app antes de pausar, migrar o volver atrás.
- **En el celular** (pantallas de hasta 760 px) puedes ver todo y usar las acciones de operación. Crear apps o entornos, editar el registro, cambiar variables y restaurar o copiar bases se hace desde un computador.
- Cada acción del panel muestra el comando de `hangar` que va a correr y queda en la auditoría con tu usuario y tu IP.
- **Atajos de teclado**:
  - `/` busca una app o un dominio;
  - `g` y luego `i`, `a`, `b` o `u` lleva a Inicio, Apps, Backups o Auditoría.
- **Tema**: el panel parte en tema oscuro; el claro se elige abajo a la izquierda.

### Menú del panel

![Inicio: estado del servidor y de cada entorno](img/panel/inicio.png "Inicio: estado del servidor y de cada entorno")

| Página | Qué hay |
| --- | --- |
| **Inicio** | CPU, RAM y disco del servidor, y la lista de apps con su estado: todas, con problemas o en pausa. |
| **Apps** | Las apps y proyectos, con **Administrar**. Aquí se crean apps nuevas. |
| **Backups** | Los respaldos de cada entorno y el resultado del último backup. |
| **Estado** | La revisión del servidor (`doctor`) y el informe completo (`report`). |
| **Seguridad** (admin) | Las medidas de seguridad opcionales. |
| **Auditoría** | Quién hizo qué, cuándo y con qué resultado. |
| **Servidor** (admin) | Versión de Hangar y actualización, workflows antiguos y secretos del servidor. |
| **Usuarios** (admin) | Usuarios del panel. |
| **Accesos** (admin) | Ingresos al panel e intentos rechazados. |

---

## 2. Instalar y actualizar Hangar

### Instalar [solo comando]

En un servidor Ubuntu 22.04 o 24.04, con acceso root y los DNS apuntando a él:

```bash
V=1.0.0
curl -fLO https://github.com/<cuenta>/hangar/releases/download/v$V/hangar-$V.tar.gz
curl -fLO https://github.com/<cuenta>/hangar/releases/download/v$V/SHA256SUMS
sha256sum -c SHA256SUMS --ignore-missing                     # tiene que decir OK
tar -xzf hangar-$V.tar.gz
sudo ./hangar-$V/installer/install.sh --dry-run               # qué haría
sudo ./hangar-$V/installer/install.sh                         # instala (pregunta lo necesario)
```

- Con el repo de Hangar privado, descarga el paquete desde la página de Releases de GitHub y súbelo al servidor (por ejemplo con WinSCP).
- Con `--config server.yml` no pregunta nada.
- **Convive con lo que ya hay**: no toca Nginx, MySQL, PM2, usuarios ni sitios existentes, e instala solo lo que falta.
- Es idempotente: si se corta o lo corres dos veces, no rompe nada.
- Al final muestra **una sola vez** las llaves de deploy del servidor y corre `hangar doctor`.

### Ver la versión

| Panel | Comando |
| --- | --- |
| **Servidor** → Versión de hangar. **Inicio** avisa cuando hay una versión nueva. | `sudo hangar version` |

### Actualizar

| Qué | Panel | Comando |
| --- | --- | --- |
| Ver qué cambia (changelog, migraciones de configuración, cambios en los vhosts) | **Servidor** → Cambios de la versión nueva | `sudo hangar self-update 1.1.0 --check` |
| Instalar una versión final de la misma mayor | **Servidor** → **Actualizar**: escribe la versión y tu TOTP. El panel se reinicia y la página se recarga sola. | `sudo hangar self-update 1.1.0` |
| Instalar una versión candidata (rc) o un cambio de versión mayor | [solo comando] | Desde el paquete descomprimido: `sudo ./install.sh --upgrade`, o `sudo hangar self-update <versión>` |
| Volver a la versión anterior | [solo comando] | `sudo hangar self-update --rollback` |

- **Una actualización nunca redespliega ni reinicia las apps**, ni toca sus bases ni sus `.env`.
- Si algo falla, o si `doctor` encuentra un problema nuevo, vuelve sola a la versión anterior.
- También renueva el panel: sus permisos y su versión. Si el panel dice que no tiene permiso para un comando, corre `sudo hangar module enable panel`.
- Hangar busca versiones nuevas una vez al día. Para no esperar, usa **Servidor** → **Buscar ahora** o `sudo hangar version --refresh`. Si el repo de Hangar es privado, necesita el secreto `github.token` (sección 6).

---

## 3. El panel y sus usuarios

### Activar el panel [solo comando]

El panel es un módulo opcional y se activa por comando. Tiene dos modos de acceso:

- **Tailscale** (por defecto): solo desde tus dispositivos conectados a Tailscale.
- **IP específicas**: el panel tiene su propio dominio y responde solo a las IP que indiques.

Para el modo IP, agrega esto a `/etc/hangar/server.yml`:

```yaml
panel:
  access: ip                       # tailscale (por defecto) o ip
  domain: panel.midominio.cl       # registro A apuntando al servidor
  allow_ips: [203.0.113.10, 198.51.100.0/24]
```

Después:

```bash
sudo hangar module enable panel
```

Con Tailscale, si todavía no está conectado, el comando te lo indica:
1. corre `sudo tailscale up` y abre el enlace;
2. en la consola de Tailscale activa **MagicDNS** y **HTTPS**;
3. vuelve a correr `sudo hangar module enable panel`.

**Cambiar de modo o la lista de IP** [solo comando]: edita `server.yml` y corre otra vez `sudo hangar module enable panel`.

**Desactivar el panel** [solo comando]: `sudo hangar module disable panel`. No borra datos.

### Entrar

![Entrada al panel: usuario y contraseña, después el código 2FA](img/panel/login.png "Entrada al panel: usuario y contraseña, después el código 2FA")

1. Abre el dominio del panel (o `https://<servidor>.<tu-red>.ts.net` con Tailscale).
2. Escribe tu usuario y tu contraseña, y luego el código de 6 dígitos de tu app de 2FA.

- Cinco intentos fallidos bloquean la cuenta por 15 minutos.
- La sesión vence tras 30 minutos sin uso u 8 horas en total.

### Usuarios del panel

![Página Usuarios](img/panel/usuarios.png "Página Usuarios")

| Qué | Panel (**Usuarios**, admin) | Comando |
| --- | --- | --- |
| Ver los usuarios: rol, si estrenó su 2FA, último ingreso, bloqueos | La tabla de la página | `sudo hangar panel user list` |
| Agregar un usuario | **Agregar usuario**. Paso 1: nombre, rol y contraseña (o **Generar**), y tu TOTP. Paso 2: aparece **una sola vez** el QR de su 2FA para que lo escanee. | `sudo hangar panel user add <usuario> --role lector\|operador\|admin`. Pide la contraseña (mínimo 12 caracteres) y muestra el QR. |
| Cambiar el rol de otro usuario | El selector **Rol** de su fila + TOTP | [solo panel] |
| Dar una contraseña nueva, también la tuya | Botón **Contraseña** de su fila + TOTP | `sudo hangar panel user password <usuario>` |
| Dar un 2FA nuevo a otro usuario (perdió el celular) | Botón **2FA nuevo** de su fila + TOTP | `sudo hangar panel user reset-totp <usuario>` |
| Quitar a otro usuario | Botón de la papelera de su fila + TOTP | `sudo hangar panel user remove <usuario>` |
| **Crear el primer usuario** | [solo comando] | `sudo hangar panel user add victor --role admin` |
| **Cambiar tu propio 2FA** | [solo comando] | `sudo hangar panel user reset-totp victor` |
| **Cambiar tu propio rol** | Lo cambia otro admin desde su panel | No hay un comando directo: `sudo hangar panel user remove victor` y luego `add victor --role <rol>` |
| **Recuperar el acceso si nadie puede entrar** | [solo comando] | `sudo hangar panel user reset-totp <usuario>` o `password <usuario>` |

- Cambiar la contraseña o el 2FA de un usuario cierra sus sesiones abiertas.
- Desde el panel no puedes cambiar tu propio rol ni tu 2FA, ni quitarte a ti mismo, y siempre queda al menos un admin. Para eso están los comandos.

---

## 4. Estado del servidor

![Página Estado: revisión del servidor e informe](img/panel/estado.png "Página Estado: revisión del servidor e informe")

| Qué | Panel | Comando |
| --- | --- | --- |
| Apps y entornos: estado, dominio, puerto, release, CPU y RAM | **Inicio** | `sudo hangar status` (o `status <app>`) |
| CPU, RAM, disco y versiones del servidor | **Inicio**, arriba | `sudo hangar system` |
| Revisión del servidor: servicios, configuración, certificados, disco, RAM, procesos, healthcheck de las APIs, backups y seguridad | **Estado** → Revisión | `sudo hangar doctor` |
| Informe completo para revisar o compartir: doctor, apps, deploys, backups y errores de la semana (sin secretos) | **Estado** → Informe completo → **Copiar informe completo** | `sudo hangar report` |
| Probar el canal de alertas (Telegram o email) | [solo comando] | `sudo hangar alert test` |

### Alertas [solo comando, se configuran en `server.yml`]

```yaml
alerts:
  channel: telegram          # telegram, email, both o none
  telegram:
    chat_id: "123456"
```

El token del bot va en el secreto `telegram.token` (sección 6).

Cada hora, `doctor --alert` avisa por ese canal cuando:
- el disco supera el 80 % o la RAM el 90 %;
- a un certificado le quedan menos de 7 días;
- un proceso se reinicia en bucle;
- una API no responde su healthcheck;
- el último backup tiene más de 26 horas.

No repite el mismo aviso cada hora: manda un recordatorio cada 24 horas mientras siga el problema y un aviso cuando se resuelve.

### Tareas programadas (las instala Hangar, en `/etc/cron.d/hangar`)

| Tarea | Cuándo |
| --- | --- |
| Backups del día y copia externa (`hangar backup run`) | `backups.hour` (por defecto 03:00) |
| Reset de entornos con `reset: daily` o `weekly` | 04:00 (`weekly`: domingo) |
| Subida de `/etc/hangar` al repo infra (`hangar config push`) | 04:30 |
| `hangar doctor --alert` | Cada hora, al minuto 17 |
| Limpieza de temporales y releases sobrantes (`hangar cleanup`) | 05:00 |

Cualquiera se puede correr a mano. Por ejemplo, `sudo hangar cleanup --dry-run` muestra qué borraría.

---

## 5. Seguridad del servidor

![Página Seguridad: medidas opcionales](img/panel/seguridad.png "Página Seguridad: medidas opcionales")

Seis medidas opcionales. **Hangar no activa ninguna si no se lo pides**: recomienda las que faltan y tú eliges.

| Medida | Qué hace |
| --- | --- |
| `ssh_keys_only` | SSH no acepta contraseñas: solo entra quien tiene su llave en el servidor. |
| `ssh_root_key_only` | root no entra por SSH con contraseña. |
| `ssh_max_tries` | Corta la conexión SSH después de 3 intentos fallidos. |
| `firewall` | ufw: desde internet solo llegan SSH, 80, 443 y los puertos que ya estaban en uso. |
| `fail2ban` | Bloquea por un rato las IP que fallan muchas veces. |
| `auto_updates` | Ubuntu instala solo las actualizaciones de seguridad. |

| Qué | Panel (**Seguridad**, admin) | Comando |
| --- | --- | --- |
| Ver cada medida, si está activa y por qué se recomienda | La página | `sudo hangar security` |
| Ver qué haría una medida y a quién afecta, sin cambiar nada | Al activarla, la ventana muestra los avisos antes de confirmar | `sudo hangar security set <medida> on --check` |
| Activar o apagar una medida | Interruptor **Activa / Apagada** de la medida + TOTP | `sudo hangar security set <medida> on\|off` |
| Volver a aplicar lo elegido en `server.yml` | [solo comando] | `sudo hangar security apply` |

- Hangar nunca aplica un cambio que te deje sin poder entrar: si tu usuario no tiene llave SSH, no deja apagar las contraseñas.
- Lo que eliges queda en `server.yml` (sección `security`), y el instalador lo respeta si lo vuelves a correr.
- `doctor` muestra como recomendación lo que nadie eligió. Lo que apagaste a propósito deja de recomendarse.

**Agregar tu llave SSH** (antes de `ssh_keys_only`):
1. En tu PC: `ssh-keygen -t ed25519`.
2. Cópiala al servidor:
   - en Windows (PowerShell): `type $env:USERPROFILE\.ssh\id_ed25519.pub | ssh <usuario>@<ip> "mkdir -p ~/.ssh && cat >> ~/.ssh/authorized_keys"`;
   - en Mac o Linux: `ssh-copy-id <usuario>@<ip>`.
3. Prueba en otra ventana que entras sin contraseña.
4. Recién entonces activa la medida.

Los programas que entraban con contraseña (WinSCP, por ejemplo) necesitan la misma llave.

---

## 6. Secretos del servidor

![Página Servidor: versión, actualización y secretos](img/panel/servidor.png "Página Servidor: versión, actualización y secretos")

Van en `/etc/hangar/secrets/`, que solo lee root, y nunca en git.

| Qué | Panel (**Servidor** → Secretos del servidor, admin) | Comando |
| --- | --- | --- |
| Ver cuáles están cargados (nunca los valores) | La tabla | `sudo hangar secret list` |
| Cargar o cambiar `github.token`, `smtp.password` o `telegram.token` | **Cargar** o **Reemplazar** + TOTP; el valor se guarda sin mostrarse | `sudo hangar secret set <nombre>` (lo pide sin mostrarlo) |
| Borrar uno | Botón de la papelera + TOTP | `sudo hangar secret unset <nombre>` |
| **`rclone.conf`, `backup.age.key`, `infra-push.key`** | [solo comando] | Se crean a mano en `/etc/hangar/secrets/`, con permisos 600 |

| Secreto | Para qué |
| --- | --- |
| `github.token` | Solo si el repo de Hangar es privado: token de lectura para buscar versiones nuevas. |
| `telegram.token` | Token del bot de alertas. |
| `smtp.password` | Contraseña SMTP, si las alertas van por email. |
| `rclone.conf` | Remoto de la copia externa de los backups. |
| `backup.age.key` | Clave que cifra las copias de los `.env` y de los certificados. |
| `infra-push.key` | Llave SSH con escritura en el repo `infra-<servidor>`. |

**Guarda `backup.age.key` y `rclone.conf` también fuera del servidor**, en tu gestor de contraseñas. Sin ellos no se puede recuperar el servidor desde la copia externa.

---

## 7. Crear una app

### Antes

- **DNS**: un registro A por dominio, apuntando a la IP del servidor.
- **Repo en GitHub** con el código.
- **Si es una API**:
  - escucha en `process.env.PORT`;
  - se conecta con `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER` y `DB_PASSWORD`, con `allowPublicKeyRetrieval: true` si usa `mysql2`;
  - tiene una ruta de salud que responde 200 sin login (por defecto `GET /health`);
  - lo que necesita para correr y migrar está en `dependencies`, no en `devDependencies`;
  - si compila (TypeScript), compila en GitHub, no en el servidor.
- **Si es una web**: después de compilar, la carpeta resultante tiene un `index.html`:
  - Vite: `dist`;
  - Angular moderno: `dist/<proyecto>/browser`;
  - Ionic: `www`;
  - Create React App: `build`.

### Tipos

- **API Node** (`api`): proceso con PM2, base MySQL, `.env` y migraciones.
- **Web estática** (`static`): Nginx sirve los archivos compilados.
- **Proyecto web + API** (`project`): una web y su API, con entornos comunes. La web recibe la URL de la API.

### Crear

![Nueva app](img/panel/nueva-app.png "Nueva app")

| Panel (admin, computador) | Comando |
| --- | --- |
| **Apps** → **Nueva app**, un asistente en tres pasos (abajo). Al terminar, crea todo y te lleva a **Conectar repo**. | `sudo hangar new <app>` pregunta lo mismo. Después, `sudo hangar apply <app>` crea todo en el servidor. |

**Paso 1, «La app»**:
- el tipo;
- el nombre: minúsculas, números y guiones, empezando con una letra. No se cambia después;
- el repositorio. En un proyecto van dos: el de la API y el de la web. Si el de la web queda vacío, se entiende que está en el mismo repo;
- solo en proyectos, **¿Dónde responde la API?**:
  - **En su propio dominio** (`tienda.cl` y `api.tienda.cl`), con CORS ya configurado;
  - **Bajo /api de la web** (`tienda.cl/api`);
- solo en APIs y proyectos, **Migraciones**: archivos SQL (`migrations/*.sql`), un comando propio, o ninguna.

**Paso 2, «Entornos y dominios»**: una fila por entorno, con:
- el nombre;
- el dominio de la web o de la app;
- el dominio de la API, si va en su propio dominio;
- la base de datos: viene sugerida, y si ya existe en el servidor hay que poner otra;
- la rama: cada push a ella despliega en ese entorno. Vacía, el entorno se despliega a mano.

**Paso 3, «Revisión»**:
- revisa el DNS de cada dominio. Si alguno no apunta al servidor, muestra el registro A que falta y **Volver a comprobar**;
- muestra lo que se va a crear y el registro;
- con **Aplicar ahora** marcado, al crear hace también el `apply`.

**Por comando, sin preguntas**:

```bash
sudo hangar new api-tienda --type api --repo mi-org/api-tienda \
  --env prod=api.tienda.cl:main --env qa=qa-api.tienda.cl:qa \
  --migrations command --migrations-command "npm run migrate"

sudo hangar new tienda --type project --repo mi-org/tienda-api --web-repo mi-org/tienda-web \
  --routing same-domain --env prod=tienda.cl:main --database prod=tienda

sudo hangar new tienda ... --preview     # registro, cambios y DNS, sin escribir nada
sudo hangar new tienda ... --apply       # crea el registro y aplica de una vez
```

En `--env`:
- el formato es `entorno=dominio[:rama]`; sin rama, el entorno se despliega a mano;
- en un proyecto con la API en su propio dominio: `prod=tienda.cl,api.tienda.cl:main`.

### Aplicar

`apply` crea o actualiza en el servidor lo que dice el registro:
- carpetas;
- base y usuarios de MySQL;
- `.env`;
- vhost de Nginx y certificado;
- proceso en PM2.

Primero muestra los cambios y pide confirmación.

| Panel | Comando |
| --- | --- |
| **Aplicar ahora** al crear. Después, **Configuración** → **Guardar y aplicar** aplica cada cambio. | `sudo hangar apply <app>` (o `<app>@<entorno>`). Con `--dry-run` solo muestra. |
| [solo comando] Aplicar todas las apps (al recuperar un servidor) | `sudo hangar apply --all` |
| [solo comando] Crear todo menos el vhost, o tomar lo que existía (sección 19) | `sudo hangar apply <app> --no-nginx`, `--takeover` |

---

## 8. Ver y editar una app

### Ver

![Página Apps](img/panel/apps.png "Página Apps")

![Detalle de una app: Resumen](img/panel/app-resumen.png "Detalle de una app: Resumen")

| Qué | Panel | Comando |
| --- | --- | --- |
| Resumen de un entorno: release activa, último deploy, proceso (CPU, memoria, puerto y reinicios), tipo de deploy y rama | App → **Administrar** → **Resumen**. El selector de arriba elige el entorno. | `sudo hangar status <app>` |
| Configuración final de un entorno, con herencias y dominios resueltos | **Configuración**, parte de arriba | `sudo hangar show <app>@<entorno>` |
| El registro tal como está escrito | **Configuración** → editor | `sudo hangar edit <app> --print` |

### Editar el registro

![Pestaña Configuración: el registro de la app](img/panel/app-config.png "Pestaña Configuración: el registro de la app")

El registro es el archivo `/etc/hangar/apps/<app>.yml`: dice cómo se sirve cada entorno. Sus campos están en la sección 24.

| Panel (**Configuración**, admin, computador) | Comando |
| --- | --- |
| 1. Edita el YAML en el editor. 2. **Ver cambios**: muestra qué cambiaría en el servidor y avisa si un dominio nuevo no apunta. 3. **Guardar y aplicar** (pide TOTP solo si el cambio toca dominios). **Descartar** deshace. | `sudo hangar edit <app>`: abre el YAML en el editor (`nano` por defecto). Al guardar valida todo y aplica con la misma vista previa. |

- Si el YAML tiene un error, no se guarda nada y se muestra dónde está el error.
- **Guardar sin aplicar** [solo comando]: `sudo hangar edit <app> --no-apply`. Sirve antes de un `--takeover`.
- **Validar todo sin cambiar nada** [solo comando]: `sudo hangar validate`, o `validate <app>`.
- **Editar desde un script** [solo comando]: `sudo hangar edit <app> --stdin --preview < nuevo.yml` muestra qué cambiaría, y `--stdin --yes` lo guarda y aplica.
- La configuración tiene historial: `git -C /etc/hangar log`.

---

## 9. Conectar el repo de GitHub

![Conectar repo](img/panel/conectar.png "Conectar repo")

Cada push a la rama de un entorno compila en GitHub Actions y despliega en el servidor. Para eso, el repo necesita llaves de deploy, environments, secrets y un archivo de workflow.

| Panel (botón **Conectar repo** de la app) | Comando |
| --- | --- |
| Cuatro pasos con todo listo para copiar, y arriba el estado: **Esperando el primer deploy**, **Conectado** o **Workflow antiguo**, con el botón **Comprobar** | `sudo hangar ci keys <app>` y luego `sudo hangar ci setup <app>` |

**Paso 1, llaves de deploy**:

| Panel | Comando |
| --- | --- |
| **Generar llaves de \<app\>** + TOTP. Muestra **una sola vez** dos llaves privadas, `standard` y `protected`. **Generar llaves nuevas** las reemplaza, y las anteriores dejan de servir. | `sudo hangar ci keys <app>` (`--yes` reemplaza sin preguntar) |

Las llaves de una app solo sirven para desplegar esa app: si una se filtra, no da acceso a las demás.

**Paso 2, environments en GitHub**. En el repo, *Settings → Environments → New environment*:
- **`production`**:
  - en un repo público o con un plan de pago, marca **Required reviewers**, agrégate y aprieta **Save protection rules**. Así cada deploy a prod espera tu aprobación;
  - en un repo privado con plan gratis esa opción no existe: limita **Deployment branches and tags** a `main`;
- **`auto`**: sin reglas.

**Paso 3, secrets en GitHub**. El prefijo es el nombre del servidor, por ejemplo `VPS1_`:
- en *Settings → Secrets and variables → Actions*, como secrets del repo: `VPS1_HOST`, `VPS1_PORT`, `VPS1_KNOWN_HOSTS` y `VPS1_DEPLOY_KEY` (la llave `standard`);
- **dentro del environment `production`**: `VPS1_DEPLOY_KEY_PROTECTED` (la llave `protected`).

**Paso 4, workflow**:

| Panel (asistente) | Comando |
| --- | --- |
| 1. **Ramas**: la rama de cada entorno. Marca los que piden aprobación y avisa si una rama está en dos entornos. 2. **Proyecto** (webs): framework (Vite, Angular, Ionic, Create React App u otro), **¿Dónde se compila?**, comando de build, carpeta resultante, carpeta del package.json y versión de Node. **Pruebas** (APIs): comando de pruebas y carpeta del package.json. 3. **Guardar y armar el archivo**. Luego **Copiar archivo** o **Descargar**. | `sudo hangar ci config <app>` muestra los valores. `sudo hangar ci config web-tienda --output dist --branch qa=develop` y `sudo hangar ci config api-tienda --test-command "npm run test:ci"` los cambian. `--reset <campo>` vuelve al valor por defecto. Después, `sudo hangar ci setup <app>` muestra el archivo. |

- Guarda el archivo en el repo con el nombre exacto que se indica (por ejemplo `.github/workflows/deploy.yml`) y haz push.
- Las respuestas quedan en la sección `ci:` del registro: regenerar el archivo no las pierde.
- En un proyecto hay un workflow por componente: el de la API va en su repo y el de la web en el suyo. Las llaves y los secrets son los mismos en los dos repos.
- Cuando una versión de Hangar cambia el workflow, **Servidor** → **Workflows antiguos** y `doctor` muestran qué apps lo usan. Los antiguos siguen funcionando hasta que reemplaces el archivo.

**Cambiar las llaves del servidor** [solo comando]: las mostró el instalador y sirven para cualquier app. Se cambian con `sudo hangar ci rotate-keys` (`--scope standard` o `--scope protected` para cambiar solo una).

---

## 10. Deploys, releases y rollback

Una **release** es una versión desplegada, con nombre `AAAAMMDD-HHMMSS-<commit>`. Se guardan las últimas 5 (`keep_releases`).

### Cómo se despliega

- **Con push**: cada push a la rama de un entorno despliega en él. A `prod` llega cuando lo apruebas en GitHub, si el environment tiene revisores.
- **Manual**: GitHub → Actions → Deploy → *Run workflow*, escribiendo el entorno. Es para los entornos con `deploy: manual`.
- **Promover**: pasa a otro entorno exactamente la release que ya corre en uno, sin recompilar.

En cada deploy de una API, Hangar:
1. instala las dependencias de producción;
2. enlaza los `shared_dirs`;
3. migra, con un backup previo de la base;
4. activa la versión nueva;
5. consulta el healthcheck.

Si algo falla, **la versión anterior sigue funcionando**.

### Acciones

![Pestaña Releases](img/panel/app-releases.png "Pestaña Releases")

![Pestaña Deploys](img/panel/app-deploys.png "Pestaña Deploys")

| Qué | Panel | Comando |
| --- | --- | --- |
| Historial de deploys, promociones y rollbacks, con su resultado, rama, autor, duración y motivo si falló | **Deploys**, y **Resumen** → Deploys recientes | `sudo hangar deploys <app>@<entorno>` |
| Releases guardadas, con fecha y commit | **Releases** | `sudo hangar releases <app>@<entorno>` |
| Volver a la release anterior o a una en particular (rollback), al instante y sin recompilar | **Releases** → botón de la release. En prod pide escribir el nombre de la app. | `sudo hangar rollback <app>@<entorno> [release]` |
| Eliminar una release guardada (nunca la activa) | **Releases** → papelera + TOTP. En prod pide además escribir el nombre de la app. Admin, computador. | `sudo hangar release delete <app>@<entorno> <release>` |
| Promover un entorno a otro (en un proyecto, primero la API y después la web) | **Resumen** → **Promover a…**. A prod pide TOTP. | `sudo hangar promote <app> --from qa --to prod` |
| **Activar una release ya subida** | [solo comando, lo usa GitHub] | `sudo hangar deploy <app>@<entorno> <release>` |

---

## 11. Operar un entorno: reiniciar, pausar y logs

![Pestaña Logs](img/panel/app-logs.png "Pestaña Logs")

| Qué | Panel (**Resumen** → Acciones) | Comando |
| --- | --- | --- |
| Reiniciar la API con sus variables actuales | **Reiniciar** | `sudo hangar restart <app>@<entorno>` |
| Pausar: detiene el proceso y muestra una página de mantenimiento | **Pausar** | `sudo hangar pause <app>@<entorno>` |
| Reanudar | **Reanudar** | `sudo hangar resume <app>@<entorno>` |
| Logs de la app (PM2) y de Nginx | **Logs**: en vivo, con filtro de líneas y **Limpiar** | `sudo hangar logs <app>@<entorno>`. `-f` los sigue en vivo, `-n 500` muestra más líneas, y `--app` o `--nginx` filtran. |

- Con `instances: 1` (por defecto), cada reinicio o deploy corta la API de 1 a 3 segundos, y las tareas programadas (crons) de la app nunca corren dos veces.
- Con más instancias, PM2 recarga sin corte, pero cada instancia corre sus propios crons.

---

## 12. Variables de la API

![Pestaña Variables](img/panel/app-vars.png "Pestaña Variables")

Las variables secretas de una API están en su `.env`, que solo ve el usuario `hangar-apps`.

Hangar ya pone `NODE_ENV`, `APP_ENV`, `PORT`, `APP_URL`, `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER` y `DB_PASSWORD`: no las agregues.

| Qué | Panel (**Variables**, admin, computador) | Comando |
| --- | --- | --- |
| Ver las variables (los valores nunca se muestran) | La tabla | `sudo hangar vars list <app>@<entorno>` |
| Agregar o cambiar una | **Agregar variable** o **Reemplazar** + TOTP | `sudo hangar vars set <app>@<entorno> CLAVE=valor`. Con `--stdin`, el valor no queda en el historial. |
| Quitar una | Botón de borrar + TOTP | `sudo hangar vars unset <app>@<entorno> CLAVE` |
| **Editar todas juntas en el editor** | [solo comando] | `sudo hangar vars edit <app>@<entorno>` |

- Al guardar, Hangar escribe el `.env` y recarga la API.
- Antes de cada cambio guarda una copia cifrada del `.env`.
- Las variables no secretas (por ejemplo `LOG_LEVEL`) pueden ir en `vars` del registro.

---

## 13. Migraciones

![Pestaña Migraciones](img/panel/app-migrations.png "Pestaña Migraciones")

Se eligen al crear la app, o después en **Configuración**:

```yaml
migrations:
  tool: command                          # command, sql o none
  command: npm run migrate
  status_command: npm run migrate:status # opcional, para ver las pendientes
  auto: true                             # false: el deploy no migra solo
  timeout: 300s
```

En un proyecto, va dentro de `components:` → `api:`.

| Qué | Panel | Comando |
| --- | --- | --- |
| Ver pendientes y aplicadas | **Migraciones**. **Resumen** muestra **Migraciones al día** o **Aplicar migraciones**. | `sudo hangar migrate <app>@<entorno> --status` |
| Aplicar las pendientes, con backup previo | **Migraciones** → **Aplicar N**. En prod pide escribir el nombre de la app. | `sudo hangar migrate <app>@<entorno>` |

- En cada deploy, si hay pendientes, Hangar respalda la base, corre las migraciones y recién entonces activa la versión nueva. Si fallan, la versión anterior sigue funcionando y el mensaje trae el comando para restaurar el respaldo.
- El comando de migración recibe:
  - todo el `.env` de la API;
  - las `DB_*` de un usuario que puede cambiar tablas;
  - `NODE_ENV=production`.

  Corre en la carpeta de la versión nueva.
- Con `auto: false`, las aplicas tú después de revisarlas.
- `status_command` solo debe consultar. Para que el panel separe pendientes y aplicadas, imprime esto (también vale `Pending` y `Applied`). Con otro formato, o si las cantidades no cuadran, se muestra el texto tal cual:

  ```
  Pendientes: 1
    - 103_nueva.sql
  Aplicadas: 2
    - 102_zona_horaria.sql (2026-12-24 13:57)
    - 101_roles.sql (2026-12-24 12:04)
  ```

- Si copias una base que ya tenía migraciones, también se copia la tabla donde tu herramienta las anota (`SequelizeMeta`, `knex_migrations`, `_prisma_migrations`…): solo corren las que falten.

---

## 14. Base de datos

![Pestaña Base de datos: respaldos, restaurar y copiar datos](img/panel/app-database.png "Pestaña Base de datos: respaldos, restaurar y copiar datos")

| Qué | Panel (**Base de datos**) | Comando |
| --- | --- | --- |
| Sacar un respaldo ahora | **Backup ahora**, aquí o en **Resumen** | `sudo hangar db backup <app>@<entorno>` |
| Restaurar un respaldo | **Restaurar** en el respaldo + TOTP. En prod pide además escribir el nombre de la app. También se llega desde **Backups** → **Restaurar**. | `sudo hangar db restore <app>@<entorno> --snapshot <nombre>` |
| Copiar los datos de otro entorno, anonimizados con `data.sanitize` | **Copiar datos de otro entorno** + TOTP | `sudo hangar db clone <app> --from prod --to qa` |
| Reiniciar la base: vacía, migra y carga los datos de ejemplo (`data.seed`) | **Resumen** → Zona peligrosa → **Reiniciar base** (solo en entornos no protegidos) | `sudo hangar db reset <app>@<entorno>` |
| **Reiniciar la base de un entorno protegido** | [solo comando] | `sudo hangar db reset <app>@prod --confirm <app>` |
| **Copiar sin anonimizar** (solo si los datos no son personales) | [solo comando] | `sudo hangar db clone <app> --from prod --to qa --no-sanitize` |
| **Copiar desde o hacia una base que no es de Hangar** | [solo comando] | `sudo mysqldump --single-transaction --routines --triggers base_vieja \| sudo mysql base_nueva` |

- La base de cada entorno tiene dos usuarios: `<base>_app`, que usa la API, y `<base>_mig`, que usan las migraciones.
- **Copiar** y **Restaurar** mueven la base, no los archivos de `shared_dirs`. El panel y la terminal lo avisan.
- **`mysql2` con MySQL 8**: agrega `allowPublicKeyRetrieval: true` a la conexión. Sin eso, la API falla después de cada reinicio de MySQL con "needs the server's RSA public key". Hangar lo detecta y avisa.

---

## 15. Backups

![Página Backups](img/panel/backups.png "Página Backups")

| Qué | Panel | Comando |
| --- | --- | --- |
| Ver los respaldos de cada entorno y el resultado del último backup | **Backups** | `sudo hangar backup list [app]` |
| Respaldar la base de un entorno ahora | **Resumen** → **Backup ahora** | `sudo hangar db backup <app>@<entorno>` |
| Restaurar un respaldo | **Backups** → **Restaurar** (te lleva a Base de datos con el respaldo marcado) | `sudo hangar db restore <app>@<entorno> --snapshot <nombre>` |
| Eliminar un respaldo | **Backups** o **Base de datos** → papelera + TOTP. En prod pide además escribir el nombre de la app. Admin, computador. Si hay copia externa, también se borra de ahí en el próximo backup. | `sudo hangar backup delete <app>@<entorno> <daily\|weekly\|snapshot\|env> <archivo>` |
| **Hacer todos los backups del día y la copia externa** | [solo comando] | `sudo hangar backup run` |
| **Recuperar todo desde la copia externa** (servidor nuevo) | [solo comando] | `sudo hangar backup restore --all` (sección 23) |

Qué se respalda cada día, a la hora de `backups.hour`:

| Qué | Cómo |
| --- | --- |
| Bases | Un dump de cada entorno con `backups.daily` (por defecto solo `prod`), copia semanal los domingos y retención `keep_daily` y `keep_weekly` (7 y 4). |
| Archivos de `shared_dirs` | Un `tar.gz` diario junto al dump de la base, con la misma retención. |
| `.env` | Copia diaria cifrada con `age`. |
| Certificados | Copia semanal cifrada. |
| Copia externa | Todo lo anterior se sube al remoto de `rclone` (`backups.remote`). Una carpeta local vacía nunca vacía el remoto. |
| Antes de cada migración | Un respaldo `pre-<release>` de la base. |

Se configura en `server.yml`, que se edita por terminal:

```yaml
backups:
  hour: "03:00"
  keep_daily: 7
  keep_weekly: 4
  remote: b2-cifrado:backups/vps1
```

---

## 16. Entornos

![Pestaña Entornos](img/panel/app-environments.png "Pestaña Entornos")

Un **entorno** es una copia de la app con su dominio, su base, su `.env` y sus releases: `prod`, `qa`, `demo` o el nombre que quieras.

| Qué | Panel (**Entornos**, admin, computador) | Comando |
| --- | --- | --- |
| Lista de entornos con dominio, rama, release activa y estado | La página, y el selector de arriba | `sudo hangar env list <app>` |
| Crear un entorno copiando la configuración de otro | **Nuevo entorno** (pasos abajo) | `sudo hangar env add <app> qa --from prod --branch qa --domain qa.tienda.cl` |
| Crearlo con los datos de otro, anonimizados | Casilla **Copiar los datos de prod (anonimizados)** | `... --copy-data` |
| Quitar un entorno (deja un backup final) | Botón de quitar: TOTP y escribir su nombre | `sudo hangar env remove <app>@<entorno>` |

**Nuevo entorno en el panel**:
1. **Nombre**.
2. **Copiar la configuración de**: normalmente `prod`.
3. **Rama** (opcional; sin rama, deploy manual).
4. **Dominio**: en un proyecto, uno por componente, salvo que la API vaya bajo la web. Antes, crea su registro A en el DNS.
5. **Copiar los datos**, si quieres empezar con datos.
6. **Revisar**: muestra lo que se va a crear y qué variables se copian sin valor. Luego **Crear entorno**.

Qué se copia y qué no:
- **Se copia** la configuración: tipo, Node, límites, migraciones y Nginx.
- **De las variables se copian solo los nombres**, con el valor vacío: complétalas en **Variables**. Así un entorno de pruebas no manda correos ni notificaciones reales.
- **La base se crea nueva y vacía**, salvo que marques copiar los datos.
- **Los archivos de `shared_dirs` nunca se copian.**
- **El código no se copia**: llega con el primer push a su rama o con **Promover**.

Después, en **Conectar repo**, regenera y reemplaza el workflow de cada repo: la rama nueva tiene que estar en el archivo.

En el registro, cada entorno puede tener además:
- `protected: true`: pide confirmación, como prod;
- `enabled: false`: lo pausa sin borrarlo;
- `reset: daily` o `weekly`: vuelve a los datos de ejemplo cada noche o cada semana;
- `backups.daily: true`: respaldo diario fuera de prod.

---

## 17. Dominios y Nginx

### Dominios

Todo se cambia en **Configuración** (panel) o con `sudo hangar edit <app>` (comando).

```yaml
environments:
  prod:
    domain: tienda.cl                 # en un proyecto: domains: { web: tienda.cl, api: api.tienda.cl }
    aliases: [www.tienda.cl]          # otros dominios; redirigen al principal
    redirect_aliases: true            # false: los alias sirven lo mismo, sin redirigir
    redirect_except: [/api, /sw.js]   # rutas que el alias sigue sirviendo sin redirigir
```

- **Certificados**: Hangar los pide a Let's Encrypt y los renueva solo. `doctor` avisa si a uno le quedan pocos días.
- **Si un dominio nuevo no apunta todavía**: **Ver cambios** lo avisa y el certificado no se puede emitir. Crea el registro A y vuelve a aplicar.
- **Cambiar de dominio sin cortar a nadie**: el dominio viejo va en `aliases`, y `redirect_except` mantiene las rutas que no siguen redirecciones (una API, un service worker).
- **Un proyecto con la API bajo la web** (`routing: same-domain`):
  - con `api_path: /api` (por defecto), `/api/x` llega a la API como `/x`;
  - con `api_paths: [/api/v1, /uploads, /socket.io]`, cada ruta llega a la API completa.

### Ajustes de Nginx

En el bloque `nginx` del registro, para la app, un entorno o una ruta:

```yaml
nginx:
  max_body_size: 25m          # tamaño máximo de subida (por defecto 10m)
  proxy_timeout: 60s
  rate_limit: 20r/s
  cors_origins: auto          # o una lista; auto: las webs del mismo entorno
  basic_auth: true            # pide usuario y contraseña (usuarios abajo)
  allow_ips: [203.0.113.0/24] # solo estas IP
  websockets: true            # por defecto
  noindex: true               # por defecto fuera de prod
  cache_static: true          # caché larga en js, css, imágenes y fuentes
  headers: { X-Frame-Options: DENY }
  locations:
    /socket.io/: { proxy_timeout: 86400s }
    /api/archivos: { max_body_size: 200m }
  extra: tienda-extra.conf    # archivo propio en /etc/hangar/nginx/, se incluye en el server
```

- Cada cambio se prueba con `nginx -t` antes de recargar. Un error no se activa y el sitio sigue como estaba.
- **El archivo de `extra`** [solo comando]: se crea a mano en `/etc/hangar/nginx/`, por ejemplo con las líneas de `gzip`.

**Lo que Hangar ya hace en toda web**, sin configurar nada:
- SPA: las rutas desconocidas devuelven `index.html` (`spa: true`);
- no guarda en caché `index.html`, `config.json`, `sw.js`, `ngsw-worker.js`, `ngsw.json` ni `manifest.webmanifest`;
- sirve `.mjs` y `.webmanifest` con su tipo correcto;
- nunca sirve archivos ocultos (`.git`, `.env`).

### Usuarios de basic_auth [solo comando]

Con `basic_auth: true`, el sitio pide usuario y contraseña. Se administran así:

```bash
sudo hangar basic-auth set <app>@qa cliente              # pide la contraseña sin mostrarla
sudo hangar basic-auth set <app>@qa cliente --generate   # la genera y la muestra una vez
sudo hangar basic-auth list <app>@qa
sudo hangar basic-auth remove <app>@qa cliente
```

---

## 18. Proyectos: unir y separar apps [solo comando]

- **Unir apps que ya existen en un proyecto**, sin perder releases ni datos:

  ```bash
  sudo hangar project merge web-clinica api-clinica --as clinica
  ```

  Con `--component web-clinica=web` eliges el nombre de cada componente.
- **Separar un proyecto en apps**, una por componente:

  ```bash
  sudo hangar project split clinica
  ```

Después de unir o separar, regenera los workflows en **Conectar repo**.

---

## 19. Pasar a Hangar una app que ya corre en el servidor

Hangar nunca toma algo que no creó sin que se lo pidas. Hay dos caminos.

**A. Apagar la app vieja y crear la nueva** (lo más simple, con un corte de unos minutos):
1. Detén el proceso viejo y respalda su base:

   ```bash
   sudo mysqldump --single-transaction --routines --triggers --events --hex-blob base_vieja > /root/app.sql
   ```

2. Saca su archivo de Nginx de `sites-enabled` y recarga Nginx.
3. Crea la app en el panel, con una base nueva.
4. Carga el respaldo **antes del primer deploy**: `sudo mysql <base_nueva> < /root/app.sql`.
5. Copia los archivos subidos a `shared/<carpeta>` y cambia su dueño a `hangar-apps`.

**B. Tomar el sitio y la base actuales, sin corte** [solo comando]:
1. Crea el registro con su dominio y su base actuales (`hangar new` y `hangar edit --no-apply`).
2. `sudo hangar apply <app> --no-nginx --takeover`: crea todo menos el vhost, y usa la base existente sin borrarla nunca.
3. Despliega desde GitHub y comprueba que responde.
4. `sudo hangar apply <app> --takeover`: reemplaza el sitio de Nginx antiguo y guarda una copia en `/var/lib/hangar/legacy`.

Con el camino B:
- si el archivo de Nginx antiguo atiende dominios que no son de la app, Hangar se detiene y los lista;
- si el certificado actual no cubre un alias nuevo, toma el sitio con el certificado del dominio principal y enseguida pide uno que cubra todos.

El panel no ofrece `--takeover` a propósito: cambia algo que Hangar no creó.

---

## 20. Eliminar una app

| Panel (**Entornos** → **Eliminar app**, admin) | Comando |
| --- | --- |
| TOTP y escribir el nombre de la app | `sudo hangar remove <app> --confirm <app>` |

- Antes de borrar, respalda las bases y los `.env` de todos los entornos.
- Una base tomada con `--takeover` nunca se borra.

---

## 21. Auditoría y accesos

![Página Auditoría](img/panel/auditoria.png "Página Auditoría")

![Página Accesos](img/panel/accesos.png "Página Accesos")

| Qué | Panel | Comando |
| --- | --- | --- |
| Quién hizo qué, cuándo, desde dónde (cli, ci, panel o cron) y con qué resultado | **Auditoría**, con filtros por app, usuario y acción | `sudo hangar audit`, con `--app`, `--user`, `--command`, `--origin` y `-n` |
| Ingresos al panel, fallos y bloqueos | **Accesos** (admin). El filtro **Rechazos** muestra los intentos rechazados: desde fuera de la red permitida, sesiones vencidas, acciones sin permiso y códigos incorrectos. | `sudo hangar panel events` |

El registro completo está en `/var/lib/hangar/audit.log`.

---

## 22. Módulos [solo comando]

Son piezas opcionales, apagadas hasta que las actives. Hoy hay una: el panel.

```bash
sudo hangar module list
sudo hangar module enable panel
sudo hangar module disable panel     # nunca borra datos
```

---

## 23. Mover o recuperar el servidor [solo comando]

Necesitas:
- el repo `infra-<servidor>`;
- la copia externa;
- los secretos que guardaste aparte: `backup.age.key`, `rclone.conf` e `infra-push.key`.

La configuración de `/etc/hangar` se sube cada noche al repo infra. A mano: `sudo hangar config push`.

Pasos en el servidor nuevo:
1. Instala Hangar (sección 2).
2. Copia tus secretos a `/etc/hangar/secrets/`, con permisos 600.
3. Trae la configuración: `sudo hangar config restore git@github.com:<cuenta>/infra-<servidor>.git`.
4. Recupera bases, `.env` y certificados: `sudo hangar backup restore --all --yes`. Nunca pisa una base con tablas ni un `.env` que ya exista.
5. Crea carpetas, vhosts y procesos: `sudo hangar apply --all --yes`.
6. Apunta los DNS a la IP nueva y actualiza en GitHub los secrets `<SERVIDOR>_HOST` y `<SERVIDOR>_KNOWN_HOSTS`.
7. Vuelve a correr el último workflow de cada app.

---

## 24. Referencia del registro

Se edita en **Configuración** (panel) o con `sudo hangar edit <app>` (comando). Los valores de `defaults:` los heredan todos los entornos, y cada entorno puede cambiarlos.

### App sola

```yaml
schema_version: 1
name: api-tienda
type: api                       # api o static
repo: mi-org/api-tienda         # el único repo que puede desplegarla
node: 24
healthcheck: /health            # se consulta después de cada deploy
shared_dirs: [uploads]          # carpetas que se conservan entre deploys (APIs)
migrations:
  tool: command
  command: npm run migrate
data:
  sanitize: npm run db:sanitize # anonimiza al copiar datos
  seed: npm run db:seed         # datos de ejemplo (db reset)
defaults:
  memory_limit: 300M
  vars: { LOG_LEVEL: info }
  nginx: { max_body_size: 20m }
environments:
  prod:
    domain: api.tienda.cl
    branch: main
    database: tienda
    instances: 1
  qa:
    domain: qa-api.tienda.cl
    branch: qa
    database: tienda_qa
    nginx: { basic_auth: true }
  demo:
    domain: demo-api.tienda.cl
    deploy: manual
    reset: daily
```

### Proyecto

```yaml
schema_version: 1
name: mi-club
routing: same-domain                        # o subdomains (la API en su propio dominio)
api_paths: [/api/v1, /uploads, /socket.io]  # con same-domain: rutas que llegan completas a la API
components:
  api:
    type: api
    repo: mi-org/mi-club-api
    healthcheck: /api/v1/health
    shared_dirs: [uploads, private_uploads]
    migrations: { tool: command, command: npm run db:migrate }
    nginx:
      max_body_size: 25m
      locations:
        /socket.io/: { proxy_timeout: 86400s }
    ci: { working_directory: ., test_command: npm test --if-present }
  web:
    type: static
    repo: mi-org/mi-club-app
    public_config:
      apiUrl: ${api.url}                   # se escribe en assets/config.json en cada deploy
    nginx: { cache_static: true }
    ci: { build: true, build_command: npm run build, output: www, working_directory: . }
environments:
  prod:
    branch: main
    database: mi_club
    domains:
      web: miclub.midominio.cl
```

Con `base_domain: tienda.cl`, los dominios se generan solos:
- en prod: `tienda.cl` y `api.tienda.cl`;
- en qa: `qa.tienda.cl` y `qa-api.tienda.cl`.

### Campos por entorno

| Campo | Qué hace |
| --- | --- |
| `domain` / `domains` | Dominio (app sola) o dominio por componente (proyecto). |
| `aliases`, `redirect_aliases`, `redirect_except` | Otros dominios y cómo redirigen (sección 17). |
| `branch` / `deploy: manual` | Rama que despliega con cada push, o deploy a mano. |
| `protected` | Pide confirmación en las acciones peligrosas. Por defecto solo `prod`. |
| `enabled: false` | Pausa sin borrar. |
| `port` | Puerto de la API. Por defecto `auto`, del rango 3001 a 3999. |
| `instances`, `memory_limit` | Procesos de PM2 y memoria máxima antes de reiniciar. |
| `database` | Nombre de la base. |
| `vars` | Variables no secretas. |
| `public_config` | Webs: valores que se escriben en `assets/config.json`. |
| `nginx` | Ajustes de Nginx (sección 17). |
| `backups` | `daily: true` para respaldar fuera de prod. |
| `reset` | `daily` o `weekly`: vuelve a los datos de ejemplo. |
| `keep_releases` | Cuántas releases guardar (por defecto 5). |

---

## 25. Si algo sale mal

- **Estado** del panel, o `sudo hangar doctor`: dice qué está mal y casi siempre cómo arreglarlo.
- **Logs** de la app, o `sudo hangar logs <app>@<entorno>`: muestran por qué falla una API.
- **Un deploy fallido nunca deja la app caída**: la versión anterior sigue activa.
- **Releases** → vuelve a una versión anterior en un clic, o `sudo hangar rollback <app>@<entorno>`.
- **Base de datos** → restaura un respaldo. Los de antes de cada migración se llaman `pre-<release>`.
- **Auditoría**: muestra qué cambió y quién lo cambió.
- **Estado** → **Copiar informe completo**, o `sudo hangar report`: para pedir ayuda. No incluye secretos.

Errores comunes de las apps que Hangar reconoce y explica:
- `mysql2` sin `allowPublicKeyRetrieval` con MySQL 8, o el paquete antiguo `mysql`;
- una app que lee la base con otros nombres (`DATABASE_URL`, `MYSQL_HOST`) en vez de `DB_*`;
- `localhost` resuelto como IPv6 (`ECONNREFUSED ::1:3306`): usa `127.0.0.1`;
- un puerto fijo en vez de `process.env.PORT`, o un puerto ocupado;
- `Cannot find module`: un paquete que está en `devDependencies`;
- una versión de Node que no cumple `engines.node`, y `ERR_REQUIRE_ESM`.

Códigos de salida de `hangar`:

| Código | Significado |
| --- | --- |
| 0 | Éxito |
| 1 | Error inesperado |
| 2 | Uso o configuración inválida |
| 3 | No existe |
| 4 | Operación prohibida |
| 5 | Falló y se revirtió |
