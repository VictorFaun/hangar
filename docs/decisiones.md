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

## D-007 – Opciones de Nginx y migraciones que el plan no nombraba
- Fecha: 2026-12-13
- Hito: M1
- Contexto: la especificación dice que los entornos que no son prod llevan `noindex`, y la plantilla del plan usa `burst=20`, pero ninguno de los dos era un campo configurable. Tampoco estaba definida la carpeta del ejecutor SQL.
- Decisión: `nginx.noindex` (por defecto `true` salvo en `prod`), `nginx.rate_limit_burst` (por defecto `20`) y `migrations.dir` (por defecto `migrations`). Se agregan al schema como opcionales.
- Alternativas descartadas: dejarlos fijos en el código (no se podrían ajustar por entorno).

## D-008 – Campos nuevos de `server.yml`
- Fecha: 2026-12-13
- Hito: M1
- Contexto: la especificación usa `certs.mode`, `updates.source` y el push a `infra-<servidor>`, pero el ejemplo de `server.yml` del plan no los incluye; tampoco cómo se entrega la llave del admin ni la IP para revisar DNS.
- Decisión: `server.yml` acepta `certs.mode`, `dns.check` (por defecto `true`), `server.public_ip` (si no está, se usan las IPs de las interfaces del servidor), `server.admin_keys` (llaves públicas del admin), `schedules.reset`, `updates.source`, `infra.repo` e `infra.branch`. Todos opcionales.
- Alternativas descartadas: un archivo aparte para estos datos (dos lugares para lo mismo).

## D-009 – `same-domain` y APIs con dominio propio
- Fecha: 2026-12-13
- Hito: M1
- Contexto: con `routing: same-domain` una API puede tener además dominio propio (`domains.api`). No estaba claro qué devuelve `${api.url}` en ese caso.
- Decisión: con `same-domain` todas las APIs se montan bajo la web en su ruta, y `${api.url}` siempre es `https://<dominio web><ruta>` (sin CORS, que es el objetivo del modo). El dominio propio se sirve además con su vhost.
- Alternativas descartadas: usar el dominio propio en `${api.url}` (volvería a necesitar CORS).

## D-010 – `database` en proyectos y bases repetidas
- Fecha: 2026-12-13
- Hito: M1
- Contexto: el plan dice que en proyectos la `database` del entorno la usa el componente api. Con dos componentes api, ambos tendrían la misma base y competirían por la contraseña de sus usuarios.
- Decisión: la `database` del entorno se aplica solo a componentes `api`. Una base repetida entre unidades es un error de validación; si un proyecto tiene dos APIs, cada una fija su base en su bloque de componente.
- Alternativas descartadas: compartir la base y la contraseña entre componentes (acopla sus `.env` y sus migraciones).

## D-011 – `aliases` en entornos de proyecto
- Fecha: 2026-12-13
- Hito: M1
- Contexto: en un proyecto, `aliases` del entorno es por componente (`aliases: { web: [...] }`, ejemplo del plan), mientras que en una app sola es una lista.
- Decisión: en el bloque de entorno de un proyecto, `aliases` es un mapa por componente; dentro de `environments.<env>.<componente>` y en `components.<c>` es una lista.
- Alternativas descartadas: aceptar ambas formas en el mismo lugar (ambigua: no se sabe a qué componente se aplica una lista).

## D-012 – `HANGAR_ROOT` para pruebas del CLI
- Fecha: 2026-12-13
- Hito: M1
- Contexto: las pruebas necesitan correr `hangar` sobre una carpeta temporal en vez de `/`.
- Decisión: `hangar` lee la variable `HANGAR_ROOT` (por defecto `/`). `ci-gate` la ignora siempre: su entorno lo controla `sudo` y no debe poder cambiarse desde SSH.
- Alternativas descartadas: una opción `--root` visible (se vería como algo de uso normal).

## D-013 – `secrets/` con permiso 711 por `basic_auth`
- Fecha: 2026-12-13
- Hito: M2
- Contexto: la especificación pide `/etc/hangar/secrets` con permiso 700, pero los workers de Nginx (`www-data`) leen los `htpasswd/<vhost>` en cada petición y no podrían atravesar la carpeta.
- Decisión: `secrets/` queda en 711 (se puede atravesar, no listar), `secrets/htpasswd/` en 750 `root:www-data` y sus archivos en 640. Los demás secretos siguen en 600 `root`, así que nadie más que root puede leerlos.
- Alternativas descartadas: mover los htpasswd fuera de `secrets/` (contradice la tabla de secretos) o 755 (permitiría listar los nombres).

## D-014 – Map de WebSockets con nombre propio
- Fecha: 2026-12-13
- Hito: M2
- Contexto: la especificación pone `map $http_upgrade $connection_upgrade` en `conf.d/hangar.conf`. En servidores adoptados ese map suele existir ya, y un duplicado hace fallar `nginx -t`. Lo mismo pasa con `server_tokens` si `nginx.conf` ya lo fija.
- Decisión: la variable se llama `$hangar_connection_upgrade`, y `server_tokens off` se omite si `nginx.conf` ya lo define.
- Alternativas descartadas: el nombre de la especificación (rompe `--adopt` en servidores con WebSockets ya configurados).

## D-015 – `--adopt` y servicios en marcha
- Fecha: 2026-12-13
- Hito: M2
- Contexto: `--adopt` aplica el hardening sin cortar servicios. Algunos pasos del plan podrían cortarlos: `apt upgrade` y `needrestart` reinician servicios, cambiar `bind-address` exige reiniciar MySQL, UFW cerraría puertos que alguna app expone y `apt install mysql-server` reemplazaría a MariaDB.
- Decisión: `apt upgrade` solo en `--fresh`; apt corre siempre con `NEEDRESTART_MODE=l`; en `--adopt` el `bind-address` se escribe pero MySQL no se reinicia (se avisa, y UFW ya bloquea el 3306); los puertos públicos en uso (salvo MySQL) quedan abiertos en UFW con un aviso para cerrarlos al migrar; MySQL, MariaDB y Nginx se instalan solo si no existe el comando. El servidor por defecto de Nginx (cierra dominios desconocidos con 444) se instala solo en `--fresh`.
- Alternativas descartadas: aplicar todo igual que en `--fresh` (corta servicios) u omitir el firewall en `--adopt` (deja MySQL expuesto).

## D-016 – Endurecimiento de SSH solo con llaves del admin
- Fecha: 2026-12-13
- Hito: M2
- Contexto: el plan pide comprobar el acceso del admin antes de cerrar root, cosa que un instalador no interactivo no puede hacer.
- Decisión: si el admin no tiene llaves (de `server.admin_keys`, del usuario que corre `sudo` o de root), el instalador no endurece SSH y avisa. Se prueba con `sshd -t` antes de recargar. Un admin creado sin contraseña recibe `NOPASSWD` en `/etc/sudoers.d/hangar-admin`, porque si no, no podría usar sudo.
- Alternativas descartadas: endurecer siempre (puede dejar el servidor sin acceso).

## D-017 – Archivos del sistema generados por `hangar`, no por Bash
- Fecha: 2026-12-13
- Hito: M2
- Contexto: sudoers, cron, fail2ban, logrotate, snippets y `conf.d/hangar.conf` salen de `templates/` y también los regenera `apply` y `self-update`.
- Decisión: el instalador instala primero el runtime de Node y llama a `hangar internal system-files` del paquete, que usa las mismas plantillas (eta), valida sudoers con `visudo -c` y Nginx con `nginx -t` antes de aplicar. Bash solo hace lo que debe existir antes que Node: paquetes, usuarios, SSH, firewall, MySQL y PM2.
- Alternativas descartadas: duplicar las plantillas en Bash (dos fuentes de verdad).

## D-018 – Snapshots de migración escritos por `apps`
- Fecha: 2026-12-13
- Hito: M2
- Contexto: `/var/backups/hangar` es de root (700), pero el deploy corre como `apps` y debe tomar el snapshot previo a migrar.
- Decisión: `/var/backups/hangar` y las carpetas de unidad y entorno quedan `root:hangar` 750; `daily/`, `weekly/` y `env/` en `root` 700; `snapshots/` en `apps:apps` 700. `apps` ya tiene acceso a esas bases por su `.env`, así que no gana acceso nuevo.
- Alternativas descartadas: una regla de sudoers para que `apps` haga dumps como root (más superficie).

## D-019 – Permisos de las carpetas de entornos
- Fecha: 2026-12-14
- Hito: M3
- Contexto: la especificación fija `apps:apps 750` para el entorno y lectura de `www-data` en webs, pero no las carpetas intermedias (`/srv/apps/<app>`, `/srv/apps/<proyecto>/<entorno>`) ni `shared/`.
- Decisión: carpetas intermedias `apps:apps 711` (Nginx las atraviesa sin poder listarlas); entorno y `releases/` en `apps:apps 750` para APIs y `apps:www-data 750` para webs; `shared/` y `logs/` siempre `apps:apps 750`, también en webs.
- Alternativas descartadas: 755 en las intermedias (permite listar apps y entornos a cualquier usuario).

## D-020 – Certificado sin cortar el sitio
- Fecha: 2026-12-14
- Hito: M3
- Contexto: el paso "vhost solo HTTP → certificado → vhost HTTPS" del plan corta HTTPS si el entorno ya tenía un vhost completo (por ejemplo al agregar un alias) o si un vhost antiguo sirve hoy el dominio.
- Decisión: si ya hay un certificado que cubre todos los dominios (propio, el guardado en `state.json` o uno de `/etc/letsencrypt/live`), se escribe directamente el vhost final. Si hay que emitir y existe un certificado anterior propio, el paso intermedio mantiene el HTTPS con ese certificado. Si hay que emitir y un vhost antiguo (no de hangar) sirve el dominio, `apply` se detiene y explica cómo seguir. La verificación de DNS se hace solo cuando hay que emitir.
- Alternativas descartadas: cortar HTTPS unos segundos (va contra "no cortar el servicio").

## D-021 – Vhosts antiguos al migrar
- Fecha: 2026-12-14
- Hito: M3
- Contexto: el plan (1.8) dice que `apply` reemplaza el vhost antiguo y lo guarda en `legacy/`, sin decir cómo se reconoce.
- Decisión: se revisan las entradas de `sites-enabled` que no empiezan con `hangar-`; si alguna tiene en `server_name` un dominio o alias del entorno, se copia a `/var/lib/hangar/legacy/<archivo>` y se quita de `sites-enabled` en la misma transacción que activa el vhost nuevo (con `nginx -t` y restauración si falla). Si el archivo también sirve otros dominios, `apply` se detiene y pide separarlo, para no dejar sin servicio a otra app.
- Alternativas descartadas: editar el archivo antiguo para quitar solo un dominio (frágil).

## D-022 – Zonas `limit_req` que siguen en uso
- Fecha: 2026-12-14
- Hito: M3
- Contexto: `conf.d/hangar.conf` se arma con las zonas del registro. Si se quita un `rate_limit` del YAML y se aplica otra app, el vhost viejo seguiría usando una zona inexistente y `nginx -t` fallaría.
- Decisión: además de las zonas del registro, se conservan las que aún usa algún `hangar-*.conf`, con su tasa anterior, hasta que ese vhost se reaplique.
- Alternativas descartadas: regenerar todos los vhosts en cada `apply` (toca apps que no se pidieron).

## D-023 – Contraseñas de MySQL y bases adoptadas
- Fecha: 2026-12-14
- Hito: M3
- Contexto: el `.env` conserva `DB_PASSWORD` entre applies, pero puede faltar mientras los usuarios MySQL existen (por ejemplo, un `.env` borrado a mano).
- Decisión: si el `.env` (o `.env.migrate`) no tiene contraseña para la base actual, se genera una y se fija con `ALTER USER`. `state.json` guarda la base (`database`) y si ya existía la primera vez que hangar la vio (`db_adopted`); una base adoptada nunca se borra, aunque se eliminen el entorno o la app (sí sus usuarios).
- Alternativas descartadas: detectar la adopción en cada apply (después del primero, la base siempre "existe").

## D-024 – `env add`: valores que no se copian
- Fecha: 2026-12-14
- Hito: M3
- Contexto: el plan dice que `env add --from` copia la configuración; no dice qué pasa con lo que debe ser único ni con `--from` ausente.
- Decisión: sin `--from` se copia `prod` (o el primer entorno). No se copian `domain`, `domains`, `aliases`, `port`, `protected`, `branch`, `deploy` ni `database`. El dominio se deduce cambiando el prefijo del entorno (`qa-api.x` → `demo-api.x`, `qa.x` → `demo.x`; desde prod se antepone `<entorno>-` o `<entorno>.`); si no se puede, se exige `--domain`. La base se deduce cambiando el sufijo (`tienda_qa` → `tienda_demo`). El entorno nuevo queda `deploy: manual` salvo `--branch`. `env add` también corre `apply --no-nginx` para crear el `.env` con las claves del origen sin valor; el vhost se crea con `hangar apply`. `--copy-data` se agrega en M5, con `db clone`.
- Alternativas descartadas: copiar el bloque completo (dominios y bases repetidos, que la validación rechaza).

## D-025 – Borrar entornos y apps
- Fecha: 2026-12-14
- Hito: M3
- Contexto: "respalda y elimina" no dice dónde quedan los respaldos ni qué pasa con el certificado o los que no se pueden borrar.
- Decisión: antes de borrar se hace un dump a `/var/backups/hangar/<unidad>/<entorno>/removed-<fecha>.sql.gz` y una copia cifrada del `.env`; si el dump falla no se borra nada. Los respaldos se conservan. Se borran vhost (transacción con `nginx -t`), proceso PM2, certificado propio (no uno reutilizado de otra instalación), usuarios MySQL, base (salvo adoptada), `htpasswd`, carpetas y estado. `env remove` exige que quede al menos un entorno; para borrar todo está `remove`, que siempre exige `--confirm <app>` (o escribir el nombre).
- Alternativas descartadas: borrar también los respaldos (se pierde la única copia).

## D-026 – Pausar una API servida bajo la web
- Fecha: 2026-12-14
- Hito: M3
- Contexto: con `routing: same-domain` la API no tiene vhost propio; pausarla sola dejaría a Nginx respondiendo 502.
- Decisión: al pausar se reescribe el vhost de la web y la ruta de la API responde 503 con un JSON `{"error":"en mantenimiento"}` y `Retry-After`. `enabled: false` en el registro equivale a una pausa permanente. `apply` respeta la pausa.
- Alternativas descartadas: pausar siempre el proyecto completo.

## D-027 – `project merge` y `split`
- Fecha: 2026-12-14
- Hito: M3
- Contexto: el plan pide mover carpetas y renombrar procesos sin perder releases ni datos, sin más detalle.
- Decisión: `merge` exige que las apps tengan los mismos entornos; cada app pasa a un componente llamado `api` o `web` según su tipo (o el que se indique con `--component app=nombre`), con sus `defaults` como campos del componente y sus dominios en `domains`. `split` crea una app `<proyecto>-<componente>` por componente, con dominios, referencias (`${api.url}`) y `cors_origins: auto` ya resueltos; exige dominio propio en las APIs same-domain. En ambos: la carpeta se mueve con `rename` y queda un enlace temporal en la ruta antigua; los respaldos y `htpasswd` se mueven; `state.json` se renombra conservando puerto, releases e historial; el certificado se reutiliza (`cert_name`, `cert_owned`). Cada API se borra de PM2 y arranca con el nombre y la carpeta nuevos (corte de uno o dos segundos, por tener que liberar el puerto); el vhost antiguo se quita en la misma transacción en que entra el nuevo. Las bases no cambian. Para que los enlaces `current` sobrevivan al cambio de carpeta, en M4 apuntan a `releases/<release>` de forma relativa.
- Alternativas descartadas: un puerto temporal para la API durante el cambio (más pasos para ganar uno o dos segundos en una operación poco frecuente).

## D-028 – `apply` interactivo y `vars edit`
- Fecha: 2026-12-14
- Hito: M3
- Contexto: el plan dice que `apply` muestra el diff antes de aplicar, y que `vars edit` abre el archivo en el editor.
- Decisión: con terminal, `apply` primero calcula los cambios en modo `--dry-run`, los muestra y pide confirmación; `--yes`, `--json` o sin terminal aplica directo (no es destructivo). `vars edit` abre solo el bloque de variables propias en un archivo temporal 600 dentro de una carpeta 700 en `/var/lib/hangar/tmp`, valida cada línea al guardar y lo borra siempre. El editor es `$VISUAL`, `$EDITOR` o `nano`, sin pasar por un shell.
- Alternativas descartadas: editar el `.env` completo (se podría romper el bloque generado).

## D-029 – Dumps de MySQL por el ejecutor de comandos
- Fecha: 2026-12-14
- Hito: M3
- Contexto: el dump necesita una tubería `mysqldump | gzip` hacia un archivo.
- Decisión: se ejecuta `bash -c` con un script fijo y los datos (archivo, credenciales, base) como argumentos posicionales, con `pipefail`, `umask 077` y escritura a `.partial` + `mv`. Así pasa por el mismo ejecutor que el resto (y se puede probar), sin armar un string de shell con datos.
- Alternativas descartadas: tuberías de Node con execa directo (fuera del ejecutor común y sin pruebas).

## D-030 – Candado de entorno reentrante
- Fecha: 2026-12-14
- Hito: M3
- Contexto: `project merge` toma los candados de los entornos y dentro llama a `apply`, que también los toma.
- Decisión: `withEnvLock` es reentrante dentro del mismo proceso (recuerda los candados que ya tiene); entre procesos sigue bloqueando igual.
- Alternativas descartadas: pasar un indicador "ya tengo el candado" por todas las funciones.
