# Contrapropuesta: qué cambia en Hangar para recibir Mi Club

Respuesta a «Propuesta: lo que Hangar necesita para recibir Mi Club». Se revisó cada punto contra el código de Hangar 1.0.0-rc.4. Resultado:

- una parte **ya existe**, aunque no aparecía en el manual;
- otra parte **se va a agregar a Hangar**;
- unas pocas cosas **conviene hacerlas a mano o no hacen falta**.

---

## 1. Respuestas a las preguntas de la sección 4

**1. ¿Cómo es el modo «Bajo /api de la web»?**
- Monta la API en **una sola ruta**: `api_path` del proyecto (por defecto `/api`) o `path` del componente `api`.
- **Quita el prefijo**: `/api/x` llega a la API como `/x`. Por eso hoy no sirve para Mi Club, que espera `/api/v1/...` completo y además necesita `/uploads` y `/socket.io`.
- **WebSocket**: activo por defecto en todas las rutas que van a la API (`Upgrade` y `Connection` con un `map` global; se apaga con `nginx.websockets: false`).
- **Encabezados**: pasa siempre `Host`, `X-Real-IP`, `X-Forwarded-For` y `X-Forwarded-Proto`, y usa `proxy_http_version 1.1`.
- **Tiempo de espera**: `nginx.proxy_timeout` (por defecto `60s`), configurable también por ruta.

**2. ¿Carpetas persistentes o fragmentos propios de Nginx?**
- **Carpetas**: hoy solo `logs/` y `.env` son persistentes. Cada release tiene enlaces `logs → ../../shared/logs` y `.env → ../../shared/.env`, así que `logs/` ya sobrevive a los deploys. `uploads/` y `private_uploads/` **no**: se perderían. Es el bloqueante real.
- **Nginx propio**: existe `nginx.extra`, un archivo en `/etc/hangar/nginx/` que se incluye dentro del `server {}`. Se prueba con `nginx -t` junto con el vhost y, si falla, se restaura lo anterior. También existen `nginx.locations` (ajustes por ruta), `nginx.headers` y `nginx.template` (plantilla completa propia).

**3. ¿Dominios que redirigen, o alias?**
- Sí: `aliases: [...]`, que por defecto redirigen con 301 a `https://<dominio>$request_uri` (conservan ruta y parámetros). Tienen certificado, comprobación de DNS y renovación como cualquier dominio.
- Con `redirect_aliases: false`, en vez de redirigir sirven lo mismo que el dominio principal.
- **Lo que falta**: excepciones (redirigir todo salvo algunas rutas).

**4. ¿Qué hace `--takeover` con un archivo de Nginx de varios dominios?**
- Ya hace lo que pide la propuesta 2.4: lee todos los `server_name` del archivo antiguo y, si alguno no es de la app, **se detiene sin tocar nada** y lista esos dominios.
- Si todos los dominios del archivo están en el registro de la app (el dominio y sus `aliases`), quita el archivo de `sites-enabled` y guarda una copia en `/var/lib/hangar/legacy`.
- Por eso, con `adminclub` declarado como alias, el takeover de Mi Club funciona sin cambios.

**5. ¿Con qué variables, usuario y carpeta corre el comando de migración?**
- Ya hace lo que pide la propuesta 3.3:
  - recibe **el `.env` completo de la app** más las `vars` del registro;
  - encima van las `DB_*` del usuario de migraciones;
  - `NODE_ENV=production`;
  - corre como el usuario `hangar-apps`, con **la release nueva como carpeta de trabajo**.
- Así que `JWT_ACCESS_SECRET` y `JWT_REFRESH_SECRET` le llegan.
- El usuario de migraciones tiene `ALL PRIVILEGES` sobre `<base>.*` (sin `GRANT OPTION`). Eso incluye `CREATE` sobre esa base, así que `CREATE DATABASE IF NOT EXISTS` de la misma base no falla. Igual está bien hacer `migrate.js` más robusto, como planean.

**6. ¿PM2 en fork o cluster, y cómo es el reload?**
- Con `instances: 1` (el valor por defecto) corre en **fork**; con más de 1, en cluster.
- El deploy usa `pm2 startOrReload`, y en fork eso es un **restart**: se apaga el proceso viejo y se levanta el nuevo. **Los crons nunca corren dos veces.** El costo es un corte de 1 a 3 segundos al activar cada release (Socket.IO reconecta solo).
- No hay que agregar nada; solo no subir `instances`.

**7. ¿El healthcheck es configurable?**
- Sí: `healthcheck: /api/v1/health` en el componente `api` del registro (por defecto `/health`).
- El asistente no lo pregunta: se edita en Configuración. Se documentará en el manual.

---

## 2. Lo que no hace falta cambiar en Hangar

| Punto de la propuesta | Por qué no hace falta |
| --- | --- |
| 2.4 Takeover de un archivo con varios dominios | Ya se detiene y lista los dominios ajenos. Declarando `adminclub` como alias, el archivo es entero de la app. |
| 3.1 Una instancia y reload sin duplicar crons | Ya es así: `instances: 1` = fork, y el reload es un restart. |
| 3.2 Healthcheck configurable | Ya existe (`healthcheck`). |
| 3.3 Variables del comando de migración | Ya recibe el `.env` completo, `NODE_ENV` y la release como carpeta de trabajo. |
| 3.5 Dependencias nativas | `sharp`, `@napi-rs/canvas` y `bcrypt` traen binarios precompilados para Linux x64 y se instalan con `npm ci --omit=dev` sin compilar. Si alguna fallara, el deploy se detiene antes de activar y la versión anterior sigue funcionando; el primer deploy lo confirma. |
| 3.6 Avisos al crear entornos que no son prod | **Nuevo entorno** ya copia las variables **sin valor**: `RESEND_API_KEY` y `VAPID_*` quedan vacías en qa y la pantalla lista cuáles. No se envía nada real hasta que alguien las llene. |
| `client_max_body_size 25M` | Ya existe `nginx.max_body_size` (por defecto `10m`), por entorno o por ruta. |
| Caché larga e `immutable` en archivos estáticos | Ya existe `nginx.cache_static: true`. Cubre `js, mjs, css, woff/woff2, ttf, eot, otf, png, jpg/jpeg, gif, svg, webp, avif, ico, map`. |
| `no-cache` en `index.html` | Ya es así por defecto en todas las webs. |
| SPA con fallback a `index.html` | Ya es así por defecto (`spa: true`). |
| `proxy_read_timeout` largo para `/socket.io/` | Se configura por ruta: `nginx.locations: { /socket.io/: { proxy_timeout: 86400s } }`. |

---

## 3. Lo que se agregó a Hangar

**Estado: hecho**, con pruebas unitarias y de integración en la VM, `--dry-run` y documentación (decisiones D-117 a D-122). Llega en la próxima versión (`1.0.0-rc.5`). Son campos opcionales nuevos: lo que ya funciona no cambia.

### 3.1 Carpetas persistentes: `shared_dirs` (bloqueante)

Se adopta la propuesta casi tal cual:

```yaml
components:
  api:
    shared_dirs: [uploads, private_uploads]
```

- Viven en `/srv/hangar/apps/<app>/<env>/<componente>/shared/<dir>`, junto al `.env`, con dueño `hangar-apps`. `apply` las crea.
- Cada release recibe el enlace `<dir> → ../../shared/<dir>` **antes de instalar y migrar**, así las migraciones `.js` que mueven archivos trabajan sobre las carpetas reales.
- Si el paquete trae esa carpeta (por ejemplo con un `.gitkeep`), se reemplaza por el enlace y, si traía archivos, el deploy avisa.
- Rollback y promote no las tocan.
- `logs` no hace falta listarlo: ya es persistente.
- Solo para APIs; los nombres se validan (relativos, sin `..`).
- **Backups**: los respaldos diarios y semanales incluyen un `tar.gz` de las carpetas de `shared_dirs` de cada entorno con backup, con la misma retención que la base.
- **Copiar datos y Nuevo entorno con datos**: los archivos **no** se copian, porque no se pueden anonimizar y los comprobantes son datos personales. El panel y la terminal **avisan** que las fichas pueden apuntar a archivos que no existen en el entorno destino.
- **Restaurar la base**: el aviso dice que los archivos no vuelven atrás y cómo restaurarlos desde el backup.
- Visible en el panel (Configuración) y en `hangar show`.
- Los nombres `logs`, `node_modules`, `.env`, `.env.migrate` y `.hangar-node` no se aceptan (hangar ya los maneja), ni una carpeta dentro de otra. Se aceptan subcarpetas (`storage/privado`).

### 3.2 API bajo la web en varias rutas, sin quitar el prefijo (bloqueante)

```yaml
api_paths: [/api/v1, /uploads, /socket.io]   # nivel proyecto, con routing: same-domain
```

- Cada ruta va a la API **sin quitar el prefijo** (`proxy_pass http://127.0.0.1:PORT;`, sin URI). Express recibe `/api/v1/...`, `/uploads/...` y `/socket.io/...` tal cual.
- Usan los mismos ajustes de la API: WebSocket, encabezados, `max_body_size`, CORS y `nginx.locations`. Ahí va el `proxy_timeout` largo de `/socket.io/`.
- `api_path` (una ruta que quita el prefijo) sigue igual para quien ya lo usa. Los dos campos no se combinan, y con `api_paths` la API no lleva `path`.
- Solo con una API en el proyecto.
- Cada ruta atiende `/ruta` y `/ruta/...`, pero no `/ruta-otra`.
- Las `nginx.locations` de la API se escriben como rutas del dominio (`/socket.io/`) y tienen que estar dentro de alguna de `api_paths`.
- `${api.url}` es `https://<dominio de la web>`.

### 3.3 Alias que redirigen con excepciones (bloqueante)

```yaml
environments:
  prod:
    domains:
      web: miclub.thedifference.pro
    aliases:
      web: [adminclub.thedifference.pro]
    redirect_except:
      web: [/api/v1, /socket.io, /sw.js]
```

- En un proyecto, `redirect_except` va por componente, igual que `aliases`. En una app sola es una lista.
- El alias sigue redirigiendo con 301 a `https://miclub…$request_uri`, salvo esas rutas, que se atienden con **las mismas `location` del dominio principal**: proxy a la API o archivo estático.
- Mismo certificado, DNS y renovación que hoy tienen los alias.
- Visible y editable en el panel (Configuración).
- Sin alias que redirigen, `redirect_except` no hace nada y la validación lo avisa.
- Se usa `aliases`, que ya existe, en vez del `redirect_from` propuesto, para no tener dos formas de declarar lo mismo.

### 3.4 Webs que son PWA: valores por defecto mejores, sin campo nuevo

Para todas las webs estáticas, porque no perjudican a ninguna:

- `Cache-Control: no-cache` también en `/sw.js`, `/ngsw-worker.js`, `/ngsw.json` y `/manifest.webmanifest`.
- `.webmanifest` servido como `application/manifest+json` y `.mjs` como `application/javascript`, aunque el `mime.types` del servidor no los traiga.
- `location ~ /\.(?!well-known/) { return 404; }`: archivos ocultos bloqueados (404 en vez de 403, para no confirmar que existen).

Con esto no hace falta `pwa: true`.

### 3.5 Certificado para el dominio y el alias durante el takeover

Hoy el sitio antiguo tiene **dos certificados separados** (miclub y adminclub). Hangar necesita uno que cubra los dos, y no puede emitirlo con su método normal mientras el sitio antiguo atiende el puerto 80: hoy `apply --takeover` se detiene con un mensaje.

- Resuelto en el takeover: si no hay un certificado que cubra todos los dominios, pero sí uno del dominio principal (el de miclub), Hangar toma el sitio con ese certificado y enseguida pide uno que cubra los dos.
- `miclub` no se corta. `adminclub` puede mostrar unos segundos un aviso de certificado, entre la toma y la emisión.
- Si certbot falla (por ejemplo, porque `adminclub` no apunta al servidor), el sitio queda en Hangar con el certificado anterior y el error explica qué revisar. La configuración antigua queda en `/var/lib/hangar/legacy`.
- Salida a mano, si se prefiere: emitir el certificado combinado con certbot antes del corte. Hangar lo encuentra y lo reutiliza.

### 3.6 Documentación

- Manual del panel: `shared_dirs`, `api_paths`, `redirect_except`, `healthcheck`, migraciones (variables que reciben) y PM2 (fork y restart).
- Sección 9 del manual reescrita con el plan de Mi Club.

---

## 4. Lo que se deja para después: `hangar import` (3.4 de la propuesta)

Útil, pero no bloquea. El corte con los comandos de abajo son cinco líneas, y armar `import` bien (repetible, con respaldo previo y dueños) es más trabajo que hacerlo a mano una vez. Si después se pasan más apps a Hangar, se retoma.

Comandos del corte (con `shared_dirs` ya existiendo):

```bash
pm2 stop <proceso-viejo>                       # como el usuario que lo corre
sudo mysqldump --single-transaction --routines --triggers base_vieja | sudo mysql base_nueva
sudo rsync -a --delete /var/www/adminclub/api/uploads/ /srv/hangar/apps/mi-club/prod/api/shared/uploads/
sudo rsync -a --delete /var/www/adminclub/api/private_uploads/ /srv/hangar/apps/mi-club/prod/api/shared/private_uploads/
sudo chown -R hangar-apps:hangar-apps /srv/hangar/apps/mi-club/prod/api/shared/{uploads,private_uploads}
```

La primera copia (para probar) es igual, sin el `pm2 stop`.

---

## 5. Lo que tiene que hacer Mi Club

- `migrate.js` más robusto (como planean). No es obligatorio, porque ya recibe los JWT.
- `allowPublicKeyRetrieval: true` en `mysql2`.
- `environment.prod.ts` apuntando a la API del dominio provisorio mientras se prueba, y de vuelta a `miclub.thedifference.pro` en el corte. Con `api_paths`, la API queda en el mismo dominio que la web, así que la URL puede ser relativa (`/api/v1`) y no cambia nunca: ni recompilar en el corte.
- El repo de la API **no** debe traer `uploads/` ni `private_uploads/` con archivos, aunque puede traerlas vacías.
- Nada de `npm test`: el comando de pruebas por defecto (`npm test --if-present`) pasa sin pruebas.

---

## 6. Cómo quedaría el registro de Mi Club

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
      web: miclub-nuevo.thedifference.pro    # provisorio; en el corte: miclub.thedifference.pro
    # en el corte se agrega:
    # aliases:
    #   web: [adminclub.thedifference.pro]
    # redirect_except:
    #   web: [/api/v1, /socket.io, /sw.js]
```

En el asistente del workflow:
- **web**: Angular/Ionic, carpeta `www`;
- **api**: pruebas `npm test --if-present`, carpeta del package.json `.`.

---

## 7. Orden

1. Hangar: 3.1 `shared_dirs` → 3.2 `api_paths` → 3.3 `redirect_except` → 3.4 valores PWA → 3.5 certificado en el takeover → 3.6 manual.
2. Pruebas en la VM con un caso que imite Mi Club: web + API en un dominio, Socket.IO, archivos subidos, un sitio antiguo con dos dominios y dos certificados, y takeover.
3. Publicar `v1.0.0-rc.5` y actualizar el VPS (`sudo ./install.sh --upgrade`; desde rc.5 la actualización renueva el panel sola).
4. Mi Club: los cambios de la sección 5, y luego el camino A del manual.
