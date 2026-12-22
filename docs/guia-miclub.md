# Guía: pasar Mi Club a Hangar

Plan para mover Mi Club (web Ionic/Angular + API Node con MySQL) a Hangar en el VPS, solo con el dominio `miclub.thedifference.pro` y el entorno `prod`.

- La app vieja se apaga y libera el dominio. El corte dura desde el paso 1 hasta que termina el paso 10.
- Hangar crea una base nueva y vacía; ahí se carga un respaldo de la base vieja.
- La base, las carpetas y el archivo de Nginx viejos no se borran.
- `adminclub.thedifference.pro` deja de responder: ya no se usa.

En los comandos, `<proceso-viejo>` es el nombre del proceso en PM2 y `base_vieja` el de la base actual.

---

## Qué pasa con tu configuración de Nginx actual

| Lo que tenía el archivo `adminclub` | En Hangar |
| --- | --- |
| `/api/v1/`, `/uploads/` y `/socket.io/` a la API | `api_paths` |
| `client_max_body_size 25M` | `max_body_size: 25m` |
| `proxy_read_timeout 86400` en Socket.IO | `locations: /socket.io/` |
| Sin caché en `index.html`, `sw.js` y `manifest.webmanifest` | Lo hace solo |
| `.mjs` con tipo JavaScript | Lo hace solo |
| Archivos ocultos bloqueados | Lo hace solo (responde 404) |
| Caché larga en js, css, imágenes y fuentes | `cache_static: true` |
| SPA: las rutas caen a `index.html` | Lo hace solo |
| WebSocket en Socket.IO | Lo hace solo |
| `gzip` | Archivo propio, en el paso 4 |
| Certificado de `miclub` | Lo reutiliza; no hay que borrar nada de certbot |

---

## Antes del corte (con la app vieja funcionando)

### A. Hangar actualizado

```bash
hangar --version
```

Debe decir `1.0.0-rc.5` o una versión posterior.

### B. Código de la API (`adminclub-api`)

- Se conecta con `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER` y `DB_PASSWORD`. Si usa otros nombres, cámbialos: Hangar entrega esos.
- Usa `allowPublicKeyRetrieval: true` en la conexión de `mysql2`.
- Escucha en `process.env.PORT`. Hangar le asigna otro puerto, no el 7000.
- `migrate.js` lee esas mismas variables `DB_*`.
- **Existe `GET /api/v1/health` y responde 200 sin login.** Si no existe, créalo. Sin esa ruta el primer deploy falla.
- `sharp`, `@napi-rs/canvas`, `bcrypt` y lo que usa la migración están en `dependencies`, no en `devDependencies`.
- El repo no trae archivos dentro de `uploads/` ni `private_uploads/`. Puede traer esas carpetas vacías, con un `.gitkeep`.

Sube estos cambios a `main` **antes** del paso 9. El primer deploy se hace en el paso 10.

### C. Código de la web (`adminclub-app`)

No hace falta cambiar nada: el dominio sigue siendo `miclub.thedifference.pro` y la API sigue en `/api/v1`.

### D. Datos que vas a necesitar

```bash
pm2 list                                   # nombre del proceso viejo
cat /var/www/adminclub/api/.env            # variables y nombre de la base
ls -d /var/www/adminclub/api/uploads /var/www/adminclub/api/private_uploads
```

Si las carpetas de archivos están en otra ruta, anótala: va en el paso 7.

---

## El corte

### 1. Apagar la app vieja

Con el usuario que corre PM2:

```bash
pm2 stop <proceso-viejo>
```

### 2. Respaldar la base

```bash
sudo mysqldump --single-transaction --routines --triggers --events --hex-blob base_vieja > /root/miclub.sql
grep -c "CREATE TABLE" /root/miclub.sql
grep -m3 -E "CREATE DATABASE|^USE" /root/miclub.sql
```

El primer `grep` cuenta las tablas. El segundo no debe mostrar nada: así el respaldo se puede cargar en la base nueva.

### 3. Liberar el dominio

```bash
sudo mv /etc/nginx/sites-enabled/adminclub /root/adminclub.nginx.respaldo
sudo nginx -t && sudo systemctl reload nginx
```

Si lo que está en `sites-enabled` es un enlace, `mv` mueve solo el enlace. El original sigue en `sites-available`.

### 4. Crear el archivo de gzip

```bash
sudo tee /etc/hangar/nginx/miclub-gzip.conf >/dev/null <<'EOF'
gzip on;
gzip_vary on;
gzip_types text/plain text/css application/json application/javascript text/javascript application/xml image/svg+xml application/manifest+json;
EOF
```

### 5. Crear el proyecto (panel)

Apps → **Nueva app**.

**Paso «La app»:**
- **Proyecto web + API**.
- Nombre: `mi-club`.
- Repositorio de la API: `VictorFaun/adminclub-api`.
- Repositorio de la web: `VictorFaun/adminclub-app`.
- **¿Dónde responde la API?**: **Bajo /api de la web**.
- **Migraciones**: **Un comando propio**, `npm run db:migrate`.
- **Continuar**.

**Paso «Entornos y dominios»** (una sola fila):
- Entorno: `prod`.
- Web: `miclub.thedifference.pro`.
- Base de datos: deja el nombre sugerido.
- Rama: `main`.
- **Continuar**.

**Paso «Revisión»:**
- Comprueba que el dominio tenga ✓.
- Deja marcada **Aplicar ahora**.
- **Crear proyecto**.

Al crear, el panel te lleva a **Conectar repo**. Déjalo para el paso 9.

### 6. Completar el registro (panel)

Administrar → **Configuración** → editor del registro. Deja `schema_version` y `database` como los escribió el panel. Lo demás tiene que quedar así:

```yaml
schema_version: 1          # deja el número que trae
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
    public_config:
      apiUrl: ${api.url}
    nginx:
      cache_static: true
      max_body_size: 25m
      extra: miclub-gzip.conf
environments:
  prod:
    branch: main
    database: mi_club_prod     # deja el nombre que trae
    domains:
      web: miclub.thedifference.pro
```

**Ver cambios**: confirma que la API queda en `/api/v1`, `/uploads` y `/socket.io`. Luego **Guardar y aplicar**.

Hangar crea las carpetas `uploads` y `private_uploads`, donde se guardan los archivos entre deploys.

### 7. Cargar la base y los archivos

El nombre de la base nueva aparece en **Configuración**. En los comandos es `mi_club_prod`.

```bash
sudo mysql mi_club_prod < /root/miclub.sql
sudo rsync -a /var/www/adminclub/api/uploads/ /srv/hangar/apps/mi-club/prod/api/shared/uploads/
sudo rsync -a /var/www/adminclub/api/private_uploads/ /srv/hangar/apps/mi-club/prod/api/shared/private_uploads/
sudo chown -R hangar-apps:hangar-apps /srv/hangar/apps/mi-club/prod/api/shared
```

La base se carga antes del primer deploy. Así, las migraciones encuentran la tabla donde se anotan las ya aplicadas y solo corren las que falten.

### 8. Variables de la API (panel)

Administrar → entorno `prod` → componente **api** → **Variables** → **Agregar variable**.

Agrega una por cada variable del `.env` viejo (`JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `UPLOAD_MAX_MB`, `RESEND_API_KEY`, `VAPID_*`…). **No** agregues las `DB_*` ni `PORT`: Hangar ya las pone.

### 9. Conectar los repos (panel)

Botón **Conectar repo**.

1. **Generar llaves de mi-club** (pide TOTP) y copia las dos llaves. Se muestran una sola vez.
2. En **cada uno de los dos repos** de GitHub:
   - Settings → Environments:
     - `production`: con **Required reviewers**, agrégate y **Save protection rules**;
     - `auto`: sin reglas.
   - Settings → Secrets and variables → Actions:
     - `VPS1_HOST`, `VPS1_PORT`, `VPS1_KNOWN_HOSTS` y `VPS1_DEPLOY_KEY` (la llave *standard*) como secrets del repo;
     - `VPS1_DEPLOY_KEY_PROTECTED` (la llave *protected*) dentro del environment `production`.
3. Asistente de la **API**:
   - Ramas: `prod` = `main`.
   - Pruebas: `npm test --if-present`, carpeta del package.json `.`.
   - **Guardar y armar el archivo**. Guárdalo en el repo de la API con el nombre que indica (`.github/workflows/deploy-api.yml`), sin hacer push todavía: el push es el paso 10.
4. Asistente de la **web**:
   - Framework **Ionic**, carpeta resultante `www`, compilada **En GitHub**.
   - **Guardar y armar el archivo**. Guárdalo en el repo de la web (`.github/workflows/deploy-web.yml`), también sin push.

### 10. Primer deploy

1. **API**: haz push del workflow a `main`. En GitHub → Actions, aprueba el deploy (*Review deployments → Approve*). En el panel, **Deploys** tiene que decir OK. Si falla, revisa **Logs**.
2. **Web**: haz push del workflow a `main` y aprueba igual.

Desde aquí Mi Club vuelve a funcionar.

### 11. Probar

En `https://miclub.thedifference.pro`:
- login;
- ver y guardar datos;
- subir un archivo y ver los que ya había, públicos y privados;
- avisos en vivo (Socket.IO);
- en el celular, que la app instalada cargue la versión nueva.

En el servidor:

```bash
sudo hangar doctor
```

---

## Después

- Deja la app vieja **detenida, sin borrarla**, unos días. Cuando estés seguro, bórrala:
  - `pm2 delete <proceso-viejo>`;
  - después, si quieres, la base vieja y `/var/www/adminclub`.
- Respaldos: cada día se respaldan la base de prod y un `tar.gz` de `uploads` y `private_uploads`.
- Cada push a `main` despliega con tu aprobación. Si un deploy falla, la versión anterior sigue funcionando.
- Para sumar un entorno (por ejemplo `qa`):
  1. Crea el registro DNS, por ejemplo `qa-miclub.thedifference.pro`.
  2. Administrar → **Entornos** → **Nuevo entorno**: copia de `prod`, rama `qa` y ese dominio.
  3. Si quieres datos, marca **Copiar los datos de prod (anonimizados)**. Los archivos subidos no se copian.
  4. Completa las variables vacías. Mientras `RESEND_API_KEY` y `VAPID_*` estén vacías, qa no manda correos ni notificaciones.
  5. Vuelve a **Conectar repo** y reemplaza los dos workflows.
