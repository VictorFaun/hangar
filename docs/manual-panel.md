# Manual del panel de Hangar

Guía para usar Hangar desde su panel web: qué hace, qué hay en cada pantalla, qué botones apretar y qué rellenar para publicar una app nueva o para pasar a Hangar una app que ya corre en el servidor. Al final está el plan recomendado para mover una app concreta (web + API en repos separados, solo producción).

Corresponde a Hangar **1.0.0-rc.5**. Lo que solo se puede hacer por terminal está marcado con **[terminal]**.

---

## 1. Qué es Hangar

Hangar publica webs (Angular, Ionic, Vite, React…) y APIs Node con MySQL en un VPS propio, con Nginx, certificados de Let's Encrypt y PM2. El código llega desde GitHub: cada push a una rama compila en GitHub Actions y despliega en el servidor.

Lo que hace por cada app:

- **Nginx y HTTPS**: crea el sitio de cada dominio y su certificado, y los renueva.
- **Procesos**: corre las APIs con PM2 y las recarga sin cortes.
- **Base de datos**: crea una base MySQL por entorno, con dos usuarios: uno para la app (lee y escribe datos) y otro para las migraciones (cambia tablas).
- **Variables**: guarda el `.env` de cada API en el servidor, nunca en el repo.
- **Deploys seguros**: guarda las últimas versiones (releases), migra la base con un respaldo previo, revisa que la API responda (healthcheck) y, si falla, vuelve sola a la versión anterior.
- **Backups**: respaldo diario y semanal de cada base, y uno antes de cada migración.
- **Entornos**: cada app puede tener varios (prod, qa, demo, dev…), cada uno con su dominio, su base, su rama y sus variables.
- **Auditoría**: anota todo lo que cambia, quién lo hizo y desde dónde (terminal, GitHub, panel).

### Conceptos

| Palabra | Qué es |
| --- | --- |
| **App** | Una web estática o una API Node. |
| **Proyecto** | Una web y su API que van juntas (por ejemplo `tienda.cl` y `api.tienda.cl`). Cada parte se llama **componente** (`web` y `api`). Pueden estar en el mismo repo o en repos separados. |
| **Entorno** | Una copia independiente de la app: `prod`, `qa`, `demo`… Tiene su dominio, su base de datos, su rama y sus variables. |
| **Registro** | El archivo de configuración de la app en el servidor (`/etc/hangar/apps/<app>.yml`). El panel lo crea y lo edita por ti. |
| **Release** | Una versión desplegada, con fecha y commit. El servidor guarda las últimas 5. |
| **Protegido** | `prod` lo es por defecto. Sus deploys piden aprobación en GitHub, y en el panel pausar, migrar o restaurar piden confirmación extra. |

### Cómo llega el código al servidor

1. Haces push a la rama de un entorno (por ejemplo `main` → `prod`).
2. GitHub Actions instala, prueba (APIs) o compila (webs) y arma un paquete.
3. Le pregunta al servidor a qué entorno corresponde esa rama.
4. Si el entorno es protegido, **GitHub pide tu aprobación** antes de seguir. Esto se configura en el repo (environment `production` con *Required reviewers*) y la pide en cada deploy.
5. Envía el paquete al servidor por SSH con una llave que solo sirve para esa app.
6. El servidor instala dependencias de producción, migra (con respaldo previo), activa la versión nueva, revisa el healthcheck y, si algo falla, vuelve a la anterior.

---

## 2. Entrar al panel

1. Abre la dirección del panel. Solo entra desde las IP permitidas o desde Tailscale; desde otra IP verás un **403 Forbidden** de Nginx.
2. **Ingresar**: usuario y contraseña → botón **Ingresar**.
3. **Código de verificación**: el código de 6 dígitos de tu app de autenticación → botón de confirmar.

**Roles de usuario**:

| Rol | Qué puede hacer |
| --- | --- |
| **Lector** | Ve todo (apps, logs, backups, estado, auditoría). No cambia nada. |
| **Operador** | Además reinicia, pausa, vuelve a una release, promueve y migra. |
| **Admin** | Todo: crea y edita apps, variables, backups, seguridad, actualizaciones y usuarios. |

**Código TOTP de nuevo**: las acciones delicadas (variables, llaves, restaurar, cambiar ramas, entorno protegido…) abren una ventana que pide el código de 6 dígitos otra vez. Lo escribes y la acción sigue. Cada acción muestra antes **el comando equivalente de terminal** y pide confirmar.

**Desde el celular** se puede mirar y operar casi todo. Crear apps, editar el registro, variables y entornos se hace desde un computador.

---

## 3. El menú de la izquierda

| Página | Para qué sirve |
| --- | --- |
| **Inicio** | Resumen del servidor y lo que **necesita atención**. |
| **Apps** | Lista de apps: una tarjeta por app y una fila por entorno (dominio, commit desplegado, estado, CPU y memoria, último deploy). Filtros **Todos / Con problemas / En pausa**. Botón **Nueva app**. Botón **Administrar** en cada app. |
| **Backups** | Todos los respaldos: **Diarios, Semanales, Snapshots** (los de antes de migrar o restaurar) y copias cifradas de los **.env**. |
| **Estado** | La revisión del servidor (lo mismo que `hangar doctor`) y el informe completo, con **Copiar resumen** y **Copiar informe completo**. Sirve para pedir ayuda: no incluye contraseñas ni llaves. |
| **Seguridad** | Medidas opcionales (SSH solo con llave, root sin contraseña, máximo de intentos SSH, firewall, fail2ban, actualizaciones automáticas). Hangar no activa ninguna sola; cada una explica qué hace, a quién afecta y su comando. |
| **Auditoría** | Todo lo que cambió, con quién, cuándo y desde dónde. Buscador. |
| **Servidor** (admin) | Versión de hangar y botón **Actualizar** (solo versiones finales; las candidatas como rc.5 se instalan por terminal), **Workflows antiguos** y **Secretos del servidor** (por ejemplo `github.token`, para consultar versiones nuevas si el repo de hangar es privado). |
| **Usuarios** (admin) | Lista de usuarios, **Agregar usuario** (datos → QR del 2FA, que se muestra una sola vez), cambiar rol, **Contraseña**, **2FA nuevo**, **Quitar**. |
| **Accesos** (admin) | Ingresos, intentos fallidos y bloqueos del panel. |

---

## 4. Publicar una app nueva

### 4.1 Antes de empezar

- **DNS**: en tu proveedor de dominios, crea un registro **A** por cada dominio, apuntando a la IP del servidor. El panel lo comprueba y no deja crear la app hasta que apunten; puede tardar unos minutos.
- **Repo en GitHub** con el código.
- **Si es una API**:
  - escucha en `process.env.PORT` (hangar elige el puerto);
  - se conecta a la base con `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER` y `DB_PASSWORD` (hangar las genera). Con `mysql2` agrega `allowPublicKeyRetrieval: true` a la conexión;
  - tiene una ruta de salud que responde 200, por defecto `GET /health`. Si es otra (por ejemplo `/api/v1/health`), se indica en `healthcheck` (sección 5);
  - lo que necesita para correr y migrar está en `dependencies`, no en `devDependencies`: en el servidor se instalan solo las de producción;
  - arranca con `scripts.start` = `node <archivo>` o con `main` del `package.json`;
  - **no se compila en el servidor**. Si es TypeScript o tiene build, compila en GitHub poniendo como comando de pruebas `npm run build && npm test --if-present`: la carpeta compilada viaja en el paquete.
- **Si es una web**: después de compilar, la carpeta resultante tiene un `index.html` (Vite: `dist`; Angular moderno: `dist/<proyecto>/browser`; Ionic: `www`; Create React App: `build`).

### 4.2 Nueva app, paso 1: «La app»

Menú **Apps** → botón **Nueva app**.

1. **¿Qué vas a publicar?** Elige una tarjeta:
   - **API Node**: proceso con PM2, base MySQL, `.env` y migraciones.
   - **Web estática**: Nginx sirve los archivos compilados.
   - **Proyecto web + API**: una web y su API. La web recibe la URL de la API.
2. **Nombre** de la app o del proyecto: minúsculas, números y guiones, **empezando con una letra**. No se puede cambiar después.
3. **Repositorio** (`usuario/repo` de GitHub): el único repo que puede desplegar.
   - En un proyecto, **Repositorio de la API** y **Repositorio de la web**. Si están en repos separados, llena los dos; si dejas vacío el de la web, se entiende que está en el mismo repo de la API.
4. Solo en proyectos, **¿Dónde responde la API?**:
   - **En su propio dominio** (`tienda.cl` y `api.tienda.cl`), con CORS ya configurado;
   - **Bajo /api de la web** (`tienda.cl/api`). La API recibe las rutas sin el prefijo. Si espera sus rutas completas o usa varias (`/api/v1`, `/socket.io`), después agrega `api_paths` en Configuración (sección 5).
5. Solo en APIs y proyectos, **Migraciones**:
   - **Archivos SQL (migrations/\*.sql)**: viene marcada por defecto. Hangar aplica en orden los `.sql` de esa carpeta.
   - **Un comando propio**: aparece el campo **Comando** (por ejemplo `npm run migrate`, `npx sequelize-cli db:migrate`, `npx knex migrate:latest`, `npx prisma migrate deploy`).
   - **Sin migraciones**.
6. **Continuar**.

### 4.3 Paso 2: «Entornos y dominios»

Una fila por entorno, con estas columnas:

- **Entorno**: el nombre (`prod`).
- **Web** o **Dominio**: el dominio.
- **API**: el dominio de la API, si va en su propio dominio.
- **Base de datos**: el nombre de la base. Viene sugerido; si ya existe en el servidor, hangar pide otro.
- **Rama**: la rama que despliega con cada push. Vacía, el entorno se despliega a mano.

**Agregar entorno** suma filas y la **X** quita una. `prod` queda protegido.

**Continuar**.

### 4.4 Paso 3: «Revisión»

- **DNS**: cada dominio con ✓ («apunta a este servidor») o con aviso. Si falta alguno, muestra la tabla de registros A que hay que crear; después **Volver a comprobar**.
- **Se va a crear**: la lista de cambios en el servidor (carpetas, base, usuarios de MySQL, sitio de Nginx, certificado).
- **Registro**: el archivo de configuración que se va a guardar.
- Casilla **Aplicar ahora (carpetas, base, vhost y certificado)**: déjala marcada.
- Botón **Crear app** o **Crear proyecto**: queda desactivado hasta que los dominios apunten al servidor.

Al crear, el panel te lleva a **Conectar repo**.

### 4.5 Conectar repo (GitHub)

Se llega solo al crear la app, o desde la app → botón **Conectar repo** (arriba a la derecha). Arriba muestra el estado: **Esperando el primer deploy**, **Conectado** o **Workflow antiguo**, y el botón **Comprobar**.

**Paso 1, Llaves de deploy**: botón **Generar llaves de \<app\>** (pide TOTP). Aparecen dos llaves privadas que **se muestran una sola vez**: cópialas con **Copiar llave**. Solo sirven para desplegar esa app. Si las pierdes, **Generar llaves nuevas** (las anteriores dejan de servir).

**Paso 2, Environments en GitHub**: en el repo, *Settings → Environments → New environment*. El enlace **Abrir en GitHub** lleva directo.

- **`production`**: marca **Required reviewers**, agrégate y aprieta **Save protection rules**. Sin esto, los deploys a prod pasan sin pedir aprobación.
- **`auto`**: sin reglas.

**Paso 3, Secrets en GitHub**: *Settings → Secrets and variables → Actions*. La tabla tiene el nombre y el valor de cada uno, con botones de copiar. El prefijo es el nombre del servidor, por ejemplo `VPS1_`.

- `VPS1_HOST`, `VPS1_PORT` y `VPS1_KNOWN_HOSTS` → **New repository secret**, con el valor que muestra la tabla.
- `VPS1_DEPLOY_KEY` → New repository secret, con la llave *standard* del paso 1.
- `VPS1_DEPLOY_KEY_PROTECTED` → **dentro del environment `production`** (Environments → production → *Add environment secret*), con la llave *protected* del paso 1.

Los secrets no los ve nadie, aunque el repo sea público.

**Paso 4, Workflow (asistente)**: responde unas preguntas y hangar arma el archivo. Las respuestas quedan guardadas en el servidor, así que regenerar el archivo no las pierde.

1. **Ramas**: la rama de cada entorno, editable. Marca los entornos que piden tu aprobación y los manuales, y avisa si una misma rama está en dos entornos (un push desplegaría en ambos).
2. **Proyecto** (webs):
   - el framework: **Vite / Angular / Ionic / Create React App / Otro**, que propone la carpeta resultante;
   - **¿Dónde se compila?**: **En GitHub (recomendado)** o **Ya viene compilada en el repo**;
   - **Comando de build**, **Carpeta resultante** (en Angular, cambia `<proyecto>` por el nombre en `angular.json`), **Carpeta del package.json** (`.` si está en la raíz) y **Versión de Node**.

   **Pruebas** (APIs): **Comando de pruebas** y **Carpeta del package.json**.
3. **Revisar** → **Guardar y armar el archivo**. Si cambiaste ramas, pide TOTP.

Después aparece el archivo con **Copiar archivo** o **Descargar**. Guárdalo en el repo con el nombre exacto que muestra, por ejemplo `.github/workflows/deploy.yml`, y haz push. **Cambiar respuestas** vuelve a abrir el asistente.

En un **proyecto** hay un paso 4 por componente: el workflow de la API va en el repo de la API y el de la web en el de la web. Las llaves y los secrets son los mismos: créalos en los dos repos.

Debajo del asistente se ve siempre el comando equivalente (`sudo hangar ci config …`).

### 4.6 Primer deploy

Haz push a la rama de `prod`. En GitHub → **Actions** se ve el avance; en prod, aprueba el deploy (*Review deployments → Approve*). En el panel, la app pasa a **activa** u **online** y Conectar repo dice **Conectado**.

---

## 5. Administrar una app

Apps → **Administrar** en la tarjeta de la app.

**Arriba**: el nombre, el estado, el dominio, el botón **Conectar repo** y el **selector de entorno** (prod, qa…, cada uno con su punto de estado). Todo lo de la página corresponde al entorno elegido, salvo Configuración y Entornos, que son de la app entera.

### Resumen

- Datos: **Release activa**, **Último deploy**, **Proceso** (CPU, memoria, puerto y reinicios) y **Deploy** (automático o manual, y su rama).
- **Acciones**: **Reiniciar**, **Pausar** o **Reanudar** (en pausa muestra una página de mantenimiento), **Migraciones al día** o **Aplicar migraciones**, **Backup ahora** y **Promover a…**. Promover pasa la versión de este entorno a otro sin compilar de nuevo; en un proyecto, primero la API y después la web. Promover a prod pide TOTP.
- **Deploys recientes**.
- **Zona peligrosa** (solo en entornos no protegidos): **Reiniciar base**, que vacía, migra y carga datos de ejemplo.

### Las demás secciones

| Sección | Qué hay |
| --- | --- |
| **Releases** | Las versiones guardadas en el servidor. El botón de cada una vuelve a esa versión al instante (rollback), sin pasar por GitHub ni recompilar. La papelera (admin, computador) elimina una que no sea la activa; pide TOTP. |
| **Deploys** | El historial completo: resultado, tipo, rama, quién lo hizo y duración. Los fallidos muestran el motivo. |
| **Migraciones** (APIs) | **Pendientes**, con el botón **Aplicar N**, y **Aplicadas**. Si la app migra con su propio comando (`tool: command`), hangar lo corre en cada deploy pero no ve la lista; con `status_command` llena las dos listas si ese comando usa el formato de Hangar (manual, sección 13), o muestra su texto. |
| **Logs** | Los logs de la app y de Nginx. |
| **Base de datos** (APIs) | **Respaldos de la base**: botón para respaldar ahora y, en cada respaldo, para restaurar o eliminar (piden TOTP; en prod piden además escribir el nombre de la app). **Copiar datos de otro entorno**: reemplaza los datos con los de otro entorno, anonimizados. |
| **Variables** (APIs, admin, computador) | **Agregar variable** (nombre y valor; el valor no se muestra), **Reemplazar** y borrar. Al guardar, hangar escribe el `.env` y recarga la API. Pide TOTP. |
| **Configuración** | Arriba, lo que hangar resolvió para el entorno. Abajo (admin, computador), el **editor del registro** en YAML: editas, **Ver cambios** muestra qué cambiaría en el servidor y avisa si un dominio nuevo no apunta, y **Guardar y aplicar** lo guarda. **Descartar** deshace. |
| **Entornos** (admin, computador) | La lista de entornos, **Nuevo entorno**, quitar un entorno y **Eliminar app**. |

### Agregar un entorno después

App → **Entornos** → **Nuevo entorno**:

1. **Nombre** (por ejemplo `qa`).
2. **Copiar la configuración de**: el entorno de base, normalmente `prod`.
3. **Rama** (opcional; sin rama, deploy manual).
4. **Dominio** (en un proyecto, uno por componente). Antes, crea su registro A en el DNS.
5. Casilla **Copiar los datos de prod (anonimizados)**, si quieres empezar con datos.
6. **Revisar** → muestra lo que se crea y qué variables se copian sin valor → **Crear entorno**.

Qué se copia y qué no:

- Se copia la configuración: tipo, Node, límites, migraciones y Nginx.
- De las variables se copian **solo los nombres, con el valor vacío**: complétalas en **Variables**.
- La base se crea **nueva y vacía**, salvo que marques copiar los datos.
- El código no se copia: llega con el primer push a su rama o con **Promover**.

Después, vuelve a **Conectar repo** y reemplaza el workflow en cada repo: el archivo lleva la lista de ramas que despliegan y la nueva tiene que estar ahí.

### Ajustes que se escriben en el registro

Estos campos no tienen botón propio: se escriben en **Configuración → editor del registro**. **Ver cambios** muestra qué hará hangar en el servidor antes de guardar.

**Archivos que sube la API** (`shared_dirs`). Cada deploy es una carpeta nueva, así que lo que la API guarda dentro de su carpeta (fotos, comprobantes) se perdería en el siguiente deploy. Decláralo en la API:

```yaml
components:
  api:
    shared_dirs: [uploads, private_uploads]   # rutas relativas a la raíz de la API
```

- Hangar guarda esas carpetas fuera de las versiones y las enlaza en cada deploy, antes de instalar y migrar.
- Entran en el respaldo diario de prod, junto a la base.
- **Copiar datos** y **Restaurar** mueven la base, no los archivos: el panel lo avisa.
- No se pueden usar `logs`, `node_modules` ni `.env`: hangar ya los conserva.

**API bajo la web en varias rutas** (`api_paths`). Con «Bajo /api de la web», la API recibe las rutas sin el prefijo: `/api/clientes` llega como `/clientes`. Si la API ya espera sus rutas completas, o usa varias, decláralas en el proyecto:

```yaml
routing: same-domain
api_paths: [/api/v1, /uploads, /socket.io]
```

- Cada ruta llega a la API tal cual.
- Los ajustes de una ruta (`nginx.locations` de la API) se escriben con la ruta completa: `/socket.io/: { proxy_timeout: 86400s }`.

**Healthcheck**. Por defecto hangar consulta `GET /health` después de cada deploy. Si la API responde en otra ruta, escribe `healthcheck: /api/v1/health` en la API.

**Dominio viejo que redirige, con excepciones** (`redirect_except`). Al cambiar de dominio, el viejo va en `aliases` y redirige al nuevo. Si hay clientes que no siguen redirecciones (una app instalada como PWA, Socket.IO), estas rutas siguen funcionando en el dominio viejo:

```yaml
environments:
  prod:
    aliases:
      web: [viejo.midominio.cl]
    redirect_except:
      web: [/api/v1, /socket.io, /sw.js]     # en una app sola: redirect_except: [...]
```

**Lo que hangar ya hace en toda web, sin configurar nada**:
- no guarda en caché `index.html`, `config.json`, `sw.js`, `ngsw-worker.js`, `ngsw.json` ni `manifest.webmanifest`, así una versión nueva llega sin borrar nada;
- sirve `.mjs` y `.webmanifest` con su tipo correcto;
- nunca sirve archivos ocultos (`.git`, `.env`).

**Procesos de la API**. Con `instances: 1` (por defecto), cada deploy reinicia el proceso: un corte de 1 a 3 segundos, y las tareas programadas (crons) de la app nunca corren dos veces. Con más instancias, PM2 recarga sin corte, pero cada instancia corre sus propios crons.

---

## 6. Migraciones de base de datos

Se configuran al crear la app (paso 1, **Migraciones**) o después en **Configuración**, dentro de la parte de la API:

```yaml
migrations:
  tool: command                       # command, sql o none
  command: npm run migrate
  status_command: npm run migrate:status   # opcional, para ver las pendientes
  auto: true                          # false: el deploy no migra solo
  timeout: 300s
```

En un proyecto, va bajo `components:` → `api:`.

- En cada deploy, si hay migraciones pendientes, hangar respalda la base, corre el comando y solo entonces activa la versión nueva. Si falla, la versión anterior sigue funcionando y el mensaje trae el comando para restaurar el respaldo.
- El comando recibe todas las variables de la API (las de **Variables**), con `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER` y `DB_PASSWORD` de un usuario que puede cambiar tablas, y `NODE_ENV=production`. Corre en la carpeta de la versión nueva. Tu configuración de migraciones tiene que leer esas variables.
- Con `auto: false` en prod, las aplicas tú desde **Migraciones → Aplicar**, después de revisarlas.
- Si copias una base que ya tenía migraciones aplicadas, también se copia la tabla donde tu herramienta las anota (`SequelizeMeta`, `knex_migrations`, `_prisma_migrations`…): solo corren las que falten.

---

## 7. Pasar a Hangar una app que ya corre en el servidor

Hangar convive con lo que ya hay en el servidor y nunca toma algo que no creó sin que se lo pidas. Hay dos caminos:

**A. Probar con dominios provisorios y una copia de la base (recomendado).**
- La app original no se toca mientras pruebas.
- Hay un corte de unos minutos al final, para copiar los datos por última vez.

**B. Tomar directamente la base y los dominios actuales.**
- Sin corte, porque usa `--takeover`.
- La base es la misma desde el principio, y las migraciones del primer deploy corren sobre la base real.

Ambos caminos terminan con un paso **[terminal]**: `sudo hangar apply <app> --takeover`, que reemplaza el sitio de Nginx antiguo por el de hangar y guarda una copia del antiguo en `/var/lib/hangar/legacy`. El panel no ofrece `--takeover`, a propósito: es un cambio sobre algo que hangar no creó.

---

## 8. Lo que solo se hace por terminal

| Qué | Comando |
| --- | --- |
| Tomar un sitio de Nginx o una base que hangar no creó | `sudo hangar apply <app> --takeover` |
| Copiar datos desde una base que no es de hangar | `sudo mysqldump --single-transaction <vieja> \| sudo mysql <nueva>` |
| Cambiar el dominio de una app hacia uno que hoy sirve un sitio antiguo | `sudo hangar edit <app> --no-apply` y luego `--takeover` |
| Instalar una versión candidata (rc) de hangar | `sudo ./install.sh --upgrade` desde el paquete descomprimido |
| Renovar los permisos y el servicio del panel (desde 1.0.0-rc.5, la actualización lo hace sola) | `sudo hangar module enable panel` |
| Permitir otra IP para entrar al panel | `panel.allow_ips` en `/etc/hangar/server.yml` y `sudo hangar module enable panel` |
| Recuperar tu propio usuario o 2FA del panel | `sudo hangar panel user …` |
| Ver todo de una vez | `sudo hangar doctor`, `sudo hangar report` |

---

## 9. Ejemplo: plan para mover Mi Club

**Situación**:
- Mi Club corre hoy en el mismo servidor, fuera de hangar: una web Ionic/Angular (PWA) y una API Node (Express, Socket.IO) con MySQL;
- la web y la API están en **repos separados** (`VictorFaun/adminclub-app` y `VictorFaun/adminclub-api`);
- la API espera sus rutas completas bajo el dominio de la web: `/api/v1`, `/uploads` y `/socket.io`;
- la API guarda archivos subidos en `uploads/` y `private_uploads/`;
- las migraciones se corren con un comando propio (`npm run db:migrate`);
- dominios: `miclub.thedifference.pro` (el principal) y `adminclub.thedifference.pro` (el antiguo, que tiene que redirigir sin cortar a las PWA ya instaladas);
- por ahora solo **prod**; más adelante, otros entornos.

**Recomendación**: camino A. Un **proyecto** con la API **bajo la web** (`api_paths`), un dominio provisorio y **una base nueva con copia de los datos**. La app original no se toca hasta el final y el único corte son unos minutos.

**Necesita hangar 1.0.0-rc.5 o posterior** (`shared_dirs`, `api_paths`, `redirect_except` y el certificado parcial en el takeover). Para actualizar: `sudo ./install.sh --upgrade` desde el paquete descomprimido.

En los comandos, `<proceso-viejo>` es el nombre del proceso actual en PM2 y `base_vieja` el de la base actual.

### 9.1 Reunir antes

- El nombre de la base actual (`base_vieja`).
- El `.env` actual de la API: qué variables usa y sus valores.
- El proceso actual en PM2 y con qué usuario corre (`pm2 list`).
- La carpeta actual de la API, donde están `uploads/` y `private_uploads/` (en los ejemplos, `/var/www/adminclub/api`).
- El archivo de Nginx actual, para confirmar que solo atiende `miclub` y `adminclub`. Si atiende otro dominio, el takeover se detiene y lo lista.

### 9.2 Preparar el código (en los repos)

**API** (`adminclub-api`):
- escucha en `process.env.PORT`;
- se conecta con `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER` y `DB_PASSWORD`, con `allowPublicKeyRetrieval: true` en `mysql2`;
- `migrate.js` lee esas mismas variables. Recibe también el resto del `.env` (los `JWT_*`), así que hacerlo más robusto es opcional;
- tiene una ruta de salud que responde 200. Como es `/api/v1/health`, va en `healthcheck` (9.4);
- `sharp`, `@napi-rs/canvas`, `bcrypt` y la herramienta de migración están en `dependencies`;
- el repo **no** trae archivos en `uploads/` ni `private_uploads/`. Puede traerlas vacías, con un `.gitkeep`.

**Web** (`adminclub-app`): en `environment.prod.ts`, la URL de la API **relativa**, `/api/v1`, y Socket.IO conectando al mismo origen (sin URL). Con `api_paths` la API responde en el mismo dominio que la web, así que esa URL sirve igual en el dominio provisorio y en el definitivo: **no hay que recompilar en el corte**.

### 9.3 DNS

Un solo registro A provisorio, apuntando a la IP del VPS: `miclub-nuevo.thedifference.pro`. La API va bajo ese mismo dominio y no necesita registro propio.

### 9.4 Crear el proyecto (panel)

Apps → **Nueva app**:

1. **Proyecto web + API**.
   - Nombre: `mi-club`.
   - Repositorio de la API: `VictorFaun/adminclub-api`.
   - Repositorio de la web: `VictorFaun/adminclub-app`.
   - **¿Dónde responde la API?**: **Bajo /api de la web**.
   - **Migraciones**: **Un comando propio**, `npm run db:migrate`.
   - **Continuar**.
2. Una sola fila:
   - Entorno: `prod`;
   - Web: `miclub-nuevo.thedifference.pro`;
   - Base de datos: el nombre sugerido. **No** pongas el de la base vieja: la idea es una base nueva;
   - Rama: `main`;
   - **Continuar**.
3. Revisa que el DNS tenga ✓, deja marcada **Aplicar ahora** y aprieta **Crear proyecto**.

Luego, **antes del primer deploy**, completa el registro: Administrar → **Configuración** → editor del registro. Agrega `api_paths` al nivel del proyecto y, dentro de cada componente, lo que falta. El asistente ya escribió `routing`, los repos y las migraciones. Debe quedar así:

```yaml
name: mi-club
routing: same-domain
api_paths: [/api/v1, /uploads, /socket.io]
components:
  api:
    type: api
    repo: VictorFaun/adminclub-api
    healthcheck: /api/v1/health
    shared_dirs: [uploads, private_uploads]
    migrations:
      tool: command
      command: npm run db:migrate
    nginx:
      max_body_size: 25m
      locations:
        /socket.io/: { proxy_timeout: 86400s }
  web:
    type: static
    repo: VictorFaun/adminclub-app
    nginx:
      cache_static: true
environments:
  prod:
    branch: main
    domains:
      web: miclub-nuevo.thedifference.pro
```

**Ver cambios** → revisa que la API quede en `/api/v1`, `/uploads` y `/socket.io` → **Guardar y aplicar**. Hangar crea `shared/uploads` y `shared/private_uploads`.

### 9.5 Copiar los datos [terminal]

En el panel, Administrar → **Configuración** muestra el nombre de la base nueva (`base_nueva` en el comando). Luego:

```bash
sudo mysqldump --single-transaction --routines --triggers base_vieja | sudo mysql base_nueva
sudo rsync -a --delete /var/www/adminclub/api/uploads/ /srv/hangar/apps/mi-club/prod/api/shared/uploads/
sudo rsync -a --delete /var/www/adminclub/api/private_uploads/ /srv/hangar/apps/mi-club/prod/api/shared/private_uploads/
sudo chown -R hangar-apps:hangar-apps /srv/hangar/apps/mi-club/prod/api/shared/uploads /srv/hangar/apps/mi-club/prod/api/shared/private_uploads
```

### 9.6 Variables de la API (panel)

Administrar → selector en `prod` → elige el componente **api** → **Variables** → **Agregar variable**, una por cada variable del `.env` viejo (`JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `RESEND_API_KEY`, `VAPID_*`…). No copies las `DB_*` ni `PORT`: hangar ya las pone.

### 9.7 Conectar los repos (panel)

**Conectar repo**:

1. **Generar llaves** y copiar las dos.
2. En **cada uno de los dos repos**:
   - crear los environments `production` (con Required reviewers, **guardado**) y `auto`;
   - crear los cuatro secrets del repo, y `VPS1_DEPLOY_KEY_PROTECTED` dentro de `production`.
3. **Paso 4 de la API**:
   - Ramas: `prod` = `main`;
   - Pruebas: `npm test --if-present` (pasa aunque no haya pruebas) y carpeta del package.json `.`;
   - **Guardar y armar el archivo** y copiarlo al repo de la API con el nombre que indica (`.github/workflows/deploy-api.yml`).
4. **Paso 4 de la web**:
   - framework **Ionic**, carpeta resultante `www`, compilada **En GitHub**;
   - **Guardar y armar el archivo** y copiarlo al repo de la web (`.github/workflows/deploy-web.yml`).

### 9.8 Primer deploy y pruebas

1. Push en el repo de la API y aprobar en GitHub. Revisa en Administrar → **Deploys** y **Logs**. Las migraciones corren sobre la copia: solo las que falten. El healthcheck consulta `/api/v1/health`.
2. Push en el repo de la web y aprobar.
3. Probar todo en `https://miclub-nuevo.thedifference.pro`: login, lectura y escritura de datos, subir y ver archivos (públicos y privados), notificaciones en vivo (Socket.IO).

Si algo falla, la app original sigue intacta. Corrige y vuelve a hacer push.

### 9.9 El corte a los dominios originales (unos minutos de corte)

1. **Detener la API antigua** para que nadie escriba en la base vieja: `pm2 stop <proceso-viejo>`, con el usuario que la corre.
2. **[terminal]** Copiar los datos otra vez, con los mismos comandos del 9.5 (base y archivos). El dump incluye `DROP TABLE` por cada tabla y `rsync --delete` deja las carpetas iguales a las viejas, así que todo reemplaza lo copiado antes.
3. **[terminal]** Cambiar los dominios en el registro, sin aplicar todavía:
   ```bash
   sudo hangar edit mi-club --no-apply
   ```
   En `environments.prod`, deja:
   ```yaml
   prod:
     branch: main
     domains:
       web: miclub.thedifference.pro
     aliases:
       web: [adminclub.thedifference.pro]
     redirect_except:
       web: [/api/v1, /socket.io, /sw.js]
   ```
   `adminclub` redirige a `miclub`, salvo esas rutas, que siguen funcionando para las PWA ya instaladas.
4. **[terminal]** Tomar el sitio antiguo de Nginx:
   ```bash
   sudo hangar apply mi-club --takeover
   ```
   - Hoy hay dos certificados separados, uno de `miclub` y otro de `adminclub`. Hangar toma el sitio con el de `miclub` y enseguida pide uno que cubra los dos: `miclub` no se corta y `adminclub` puede mostrar unos segundos un aviso de certificado.
   - Si certbot falla (por ejemplo, `adminclub` no apunta al servidor), el sitio queda en hangar con el certificado de `miclub` y el error dice qué revisar. Corrige y vuelve a correr `sudo hangar apply mi-club`.
5. La web no cambia: su URL de la API es relativa (9.2).
6. Probar en `https://miclub.thedifference.pro` y en `https://adminclub.thedifference.pro` (debe redirigir, salvo `/api/v1`, `/socket.io` y `/sw.js`). Revisa con `sudo hangar doctor` o en **Estado**.

### 9.10 Después

- Deja la app antigua **detenida, sin borrarla**, unos días.
  - Para volver atrás: la configuración de Nginx antigua está en `/var/lib/hangar/legacy`, y la base y las carpetas viejas no se tocaron.
  - Cuando estés seguro, borra el proceso de PM2 (`pm2 delete <proceso-viejo>`) y, si quieres, la base y las carpetas viejas.
- Borra el registro DNS provisorio `miclub-nuevo`.
- Los respaldos diarios de prod incluyen la base y un `tar.gz` de `uploads` y `private_uploads`.
- Para sumar entornos (por ejemplo `qa`): Administrar → **Entornos** → **Nuevo entorno**.
  - Copiar de `prod`, rama `qa`, dominio `qa-miclub.thedifference.pro` (con su DNS). Al ir la API bajo la web, basta un dominio.
  - Opcional: copiar los datos anonimizados. Los archivos subidos **no** se copian: las fichas pueden apuntar a archivos que en qa no existen.
  - Completar las variables vacías en **Variables**. `RESEND_API_KEY` y `VAPID_*` quedan vacías, así qa no manda correos ni notificaciones reales hasta que las llenes.
  - Volver a **Conectar repo** para regenerar y reemplazar los dos workflows.

**Para otra app**: el camino es el mismo. Si la API tiene su propio dominio, elige **En su propio dominio** en el paso 1, crea un registro DNS por dominio y omite `api_paths`. Si la web tiene la URL de la API fija en el build, recompila al cambiar de dominio, o haz que la lea de `assets/config.json`: en un proyecto, hangar lo escribe en cada deploy con `apiUrl` igual a la URL de la API de ese entorno.

---

## 10. Si algo sale mal

- **Estado** del panel, o `sudo hangar doctor`: dice qué está mal y casi siempre cómo arreglarlo.
- **Logs** de la app: por qué falla una API. Hangar reconoce los errores comunes y los explica:
  - el puerto fijo en vez de `PORT`;
  - un paquete en `devDependencies`;
  - `localhost` resuelto como IPv6 (usa `127.0.0.1`);
  - `mysql2` sin `allowPublicKeyRetrieval`.
- Un deploy fallido nunca deja la app caída: vuelve sola a la versión anterior.
- **Releases** → volver a una versión anterior en un clic.
- **Base de datos** → restaurar un respaldo; los de antes de cada migración se llaman `pre-<release>`.
- **Auditoría**: qué cambió y quién lo hizo.
- **Estado** → **Copiar informe completo**: para pegarlo al pedir ayuda (no trae secretos).
