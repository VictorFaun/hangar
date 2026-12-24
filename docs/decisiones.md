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
- Decisión: `withEnvLock` es reentrante dentro de una misma operación (recuerda con `AsyncLocalStorage` los candados de la cadena de llamadas en curso); dos operaciones concurrentes, del mismo proceso o de otro, se siguen esperando.
- Alternativas descartadas: pasar un indicador "ya tengo el candado" por todas las funciones.

## D-031 – ci-gate activa la release en el mismo proceso
- Fecha: 2026-12-14
- Hito: M4
- Contexto: el plan (1.6) dice que ci-gate llama a `hangar deploy` mediante una regla de sudoers; la especificación dice que el deploy completo corre como `apps` y no necesita root.
- Decisión: ci-gate ya corre como `apps` y llama directamente a la misma función de `core` que usa `hangar deploy`. No hay una segunda regla de sudoers. `hangar deploy`, `rollback` y `promote` llamados como root se vuelven a ejecutar como `apps` con `runuser` (así las releases y PM2 son siempre de `apps`); el usuario original queda en la auditoría (`HANGAR_ACTOR`).
- Alternativas descartadas: sudoers de `apps` a root para `hangar deploy` (más superficie, y el deploy no necesita root).

## D-032 – Extracción de paquetes
- Fecha: 2026-12-14
- Hito: M4
- Contexto: la especificación pide rechazar rutas absolutas, `..`, enlaces que salgan de la release y dispositivos, sin decir cómo.
- Decisión: hangar lee el `.tar.gz` entrada por entrada (librería `tar`, sin extraer con ella) y escribe cada una tras validarla: rutas relativas sin `..`, sin `\` ni unidades de Windows; enlaces simbólicos relativos que resuelven dentro de la release; enlaces duros solo a archivos ya extraídos de la release; nunca se escribe a través de un enlace del mismo paquete; cualquier otro tipo (dispositivos, FIFO) se rechaza. Archivos 644 (755 si eran ejecutables, sin setuid), carpetas 755. Límites: 500 MB comprimido, 4 GB descomprimido, 300.000 entradas. Un paquete vacío o que no es `.tar.gz` se rechaza. Ante cualquier rechazo la release a medias se borra y el código es 2.
- Alternativas descartadas: `tar` del sistema con opciones de seguridad (difieren entre versiones y no validan enlaces duros ni la escritura a través de enlaces).

## D-033 – Entorno explícito con otra rama
- Fecha: 2026-12-14
- Hito: M4
- Contexto: con `entorno` explícito, su `branch` debe coincidir con la rama; no se dice qué código devolver si no coincide.
- Decisión: código 4 (prohibido), porque el pedido es válido pero no está permitido desde esa rama. Sin ningún destino por rama es 3.
- Alternativas descartadas: 2 (el pedido está bien formado) o 3 (sí hay un destino).

## D-034 – Estructura de la release y dependencias
- Fecha: 2026-12-14
- Hito: M4
- Contexto: faltaba fijar cómo se enlazan `shared/` y cuándo se reutiliza `node_modules`.
- Decisión: `current` apunta a `releases/<release>` y, en APIs, la release tiene `.env → ../../shared/.env` y `logs → ../../shared/logs`, todos relativos (sobreviven a `promote` y a `project merge/split`). `node_modules` se reutiliza con `cp -al` si `package-lock.json` y la versión de Node (guardada en `.hangar-node` dentro de la release) son iguales a los de la activa; si no, `npm ci --omit=dev`. Sin `package-lock.json` se usa `npm install --omit=dev` con un aviso.
- Alternativas descartadas: enlaces absolutos (se rompen al mover carpetas).

## D-035 – Healthchecks
- Fecha: 2026-12-14
- Hito: M4
- Contexto: el plan fija 30 segundos para APIs y "responde 200" para webs, sin cubrir `basic_auth`, `allow_ips`, entornos pausados o sin vhost.
- Decisión: APIs: hasta 30 intentos, uno por segundo, a `http://127.0.0.1:<puerto><healthcheck>`, exigiendo 200. Webs: hasta 5 intentos con `curl --resolve <dominio>:443:127.0.0.1 https://<dominio>/`, aceptando 200, más 401 con `basic_auth` y 403 con `allow_ips`. Un entorno pausado o sin vhost (`apply --no-nginx`) se activa sin comprobar, con un aviso. Si falla la primera release de un entorno (no hay anterior), se quita `current` y el proceso.
- Alternativas descartadas: exigir 200 siempre (las webs protegidas nunca pasarían).

## D-036 – promote y rollback
- Fecha: 2026-12-14
- Hito: M4
- Contexto: faltaba definir cómo llega la release al entorno destino y cómo se confirma un destino protegido desde la CLI.
- Decisión: `promote` copia la release completa (sin enlaces duros: cada entorno escribe su `config.json`) a `releases/<misma-release>.partial` y la renombra; si el destino ya la tiene, la reutiliza. Promover a un destino protegido exige confirmación interactiva o `--yes`. En proyectos va API por API y después las webs; si una falla, el resto no se toca. `rollback` sin release elige la anterior registrada en `state.json` o la más reciente anterior a la activa, y también pasa el healthcheck.
- Alternativas descartadas: `--confirm <app>` también en promote (es para operaciones destructivas).

## D-037 – Proyectos de ejemplo mínimos
- Fecha: 2026-12-14
- Hito: M4
- Contexto: la guía describe `demo-api` con Express; los ejemplos deben ser fáciles de mantener y desplegarse en la VM.
- Decisión: `demo-api` y `demo-fallida` usan `node:http` (la única dependencia es `mysql2`, para que `/health` revise la base y se pruebe `npm ci`). `demo-web-prebuilt` es HTML y JS sin framework. Los registros de ejemplo usan `{{ip}}`, que las pruebas reemplazan por la IP de la VM. `demo-web` con Angular llega en M7, con los workflows.
- Alternativas descartadas: Express (una dependencia más sin probar nada nuevo de Hangar).

## D-038 – `auto: false`: el deploy queda en espera
- Fecha: 2026-12-14
- Hito: M5
- Contexto: el plan dice que con `auto: false` "el deploy espera a que corras hangar migrate", sin decir qué pasa con la release.
- Decisión: si hay migraciones pendientes (o, con `tool: command`, si no se puede saber), la release queda subida sin activar y ci-gate termina con código 6 y las instrucciones. `hangar migrate <ref>` trabaja sobre la release más nueva subida (o `--release`): toma el snapshot, aplica y, si esa release no estaba activa, la activa con su healthcheck. `--status` muestra aplicadas y pendientes (con `tool: command`, la salida de `status_command`).
- Alternativas descartadas: activar el código sin migrar (el healthcheck fallaría o, peor, la app correría contra un esquema viejo).

## D-039 – Ejecutor SQL y comandos del registro
- Fecha: 2026-12-14
- Hito: M5
- Contexto: faltaba fijar el formato de `_hangar_migrations`, el orden y cómo se corren `command`, `sanitize` y `seed`.
- Decisión: `_hangar_migrations(name, checksum SHA-256, applied_at UTC)`; los `.sql` de `migrations.dir` se aplican en orden alfabético, uno por llamada a `mysql` con el usuario `_mig` (credenciales en un archivo temporal 600, SQL por stdin), y se registran después de aplicarse. Si una falla, el error dice cuáles alcanzaron a aplicarse y el comando para volver al snapshot. Los comandos del registro (`migrations.command`, `status_command`, `data.sanitize`, `data.seed`) corren como `apps` en la carpeta de la release con `bash -c` (el texto es configuración del administrador, nunca datos de CI), con el `.env` y las `vars` del entorno y las credenciales `DB_*` del usuario de migraciones. Con `tool: command` siempre se toma el snapshot, porque no se sabe si hay pendientes.
- Alternativas descartadas: un archivo SQL entero en una sola transacción (MySQL hace commit implícito con DDL, no protege nada).

## D-040 – Snapshots y respaldos manuales
- Fecha: 2026-12-14
- Hito: M5
- Contexto: "retención de los últimos 5" no dice si incluye otros dumps.
- Decisión: todos los dumps a demanda van a `snapshots/` con prefijo por tipo: `pre-<release>` (antes de migrar), `manual-<fecha>` (`db backup`), `pre-restore-<fecha>` y `pre-clone-<fecha>` (copias de seguridad automáticas). Se conservan los últimos 5 de cada prefijo. Como `apps` el dump usa el usuario `_mig`; como root, el socket.
- Alternativas descartadas: una sola cuenta de 5 para todo (un par de `db backup` borraría el snapshot previo a la última migración).

## D-041 – Reglas de `db clone`, `restore` y `reset`
- Fecha: 2026-12-14
- Hito: M5
- Contexto: el plan pide `sanitize` obligatorio desde entornos protegidos y doble confirmación hacia ellos.
- Decisión: escribir en un entorno protegido exige `--yes --confirm <app>` (o la pregunta y escribir el nombre). Desde un protegido sin `data.sanitize` se detiene salvo `--no-sanitize`. La anonimización corre en la release activa del destino o, si aún no tiene (`env add --copy-data`), en la del origen; si falla, la base destino se vacía para no dejar datos personales. Antes de restaurar o clonar se toma una copia del destino. `reset` (y `reset: daily|weekly` desde cron, que nunca toca entornos protegidos) vacía la base, aplica todas las migraciones de la release activa aunque tenga `auto: false` y corre `data.seed`.
- Alternativas descartadas: dejar la base destino con datos sin anonimizar y solo avisar.

## D-042 – Snippet `nginx.extra` con copia activa
- Fecha: 2026-12-14
- Hito: M6
- Contexto: el plan pide que un snippet propio con errores no deje Nginx caído, pero si el vhost incluye directamente el archivo que edita el usuario, cualquier `nginx -t` posterior (de otra app) fallaría por ese archivo.
- Decisión: el usuario edita `/etc/hangar/nginx/<archivo>` y `apply` lo copia a `/etc/hangar/snippets/extra/<vhost>.conf` dentro de la misma transacción del vhost. El vhost incluye solo la copia activa. Si `nginx -t` falla, se restauran la copia anterior y el vhost, y no se recarga. Si se quita `extra`, se borra la copia. Si el archivo no existe, `apply` se detiene antes de tocar Nginx.
- Alternativas descartadas: incluir el archivo del usuario directamente (un error bloquea los cambios de todas las apps) y validar el snippet por separado (Nginx no permite probar un fragmento suelto).

## D-043 – `basic-auth`: hash, contraseña y usuarios
- Fecha: 2026-12-14
- Hito: M6
- Contexto: la especificación nombra `hangar basic-auth set|remove` sin definir el hash, cómo se entrega la contraseña ni el formato del usuario.
- Decisión: el hash es SHA-512 crypt (`openssl passwd -6 -stdin`), con la contraseña por stdin y nunca en los argumentos. Mínimo 8 caracteres. Usuario `^[A-Za-z0-9._-]{1,64}$`. La CLI pide la contraseña sin mostrarla, la lee con `--password-stdin` o la genera con `--generate` (20 caracteres, se muestra una sola vez). También hay `basic-auth list`. El archivo `/etc/hangar/secrets/htpasswd/<vhost>` es root:www-data 640. No se recarga Nginx porque lee el archivo en cada petición. En un proyecto sin componente se aplica a cada vhost propio del entorno. Si el entorno no tiene `basic_auth`, se guarda el usuario con un aviso.
- Alternativas descartadas: `htpasswd` de apache2-utils (otro paquete más), bcrypt (que Nginx lo valide depende de la versión de libcrypt del sistema) y la contraseña como argumento (queda en `ps` y en el historial).

## D-044 – Subida grande del ejemplo
- Fecha: 2026-12-14
- Hito: M6
- Contexto: el criterio de M6 prueba una subida de 150 MB en `/api/archivos`, pero el registro de ejemplo tenía 50m.
- Decisión: `demo-api@qa` usa `max_body_size: 200m` en `/api/archivos`. El resto de las rutas queda con el valor por defecto y responde 413.
- Alternativas descartadas: subir el límite de todo el server (la prueba dejaría de mostrar el límite por ruta).

## D-045 – Prefijo de secrets con guiones
- Fecha: 2026-12-14
- Hito: M7
- Contexto: la especificación arma los secrets como `<SERVIDOR>_HOST` con `server` en mayúsculas, pero GitHub no acepta guiones en los nombres de secrets y un servidor puede llamarse `vps-1`.
- Decisión: el prefijo es el nombre del servidor en mayúsculas con todo lo que no sea letra, número o `_` cambiado por `_` (`vps-1` → `VPS_1_HOST`). El input `server` del workflow es ese prefijo en minúsculas (`server: vps_1`). `hangar ci setup` muestra el valor exacto. Para nombres sin guiones es igual a lo que dice la especificación.
- Alternativas descartadas: agregar ya el input `secret_prefix` (la especificación lo reserva para cuando falle lo de mayúsculas) y prohibir guiones en el nombre del servidor (rompería configuraciones válidas).

## D-046 – Detalles de los workflows reutilizables
- Fecha: 2026-12-14
- Hito: M7
- Contexto: la especificación define los tres jobs y los inputs, pero no cómo se pasan los datos, la concurrencia ni qué pasa sin destinos.
- Decisión:
  - `resolve` corre en paralelo con `build` y usa siempre la llave standard. `deploy` espera a los dos.
  - Los inputs y secrets llegan a los scripts solo por variables de entorno, nunca interpolados (evita inyección de comandos). Una prueba lo verifica.
  - SSH con `StrictHostKeyChecking=yes` y el known_hosts del secret. Si el puerto no es 22, `ci setup` da la línea `[host]:puerto`.
  - `concurrency` en el job `deploy` por servidor, app, componente y entornos, sin cancelar el que está en curso.
  - El paquete se pasa entre jobs como artefacto con 1 día de retención.
  - Sin entorno destino (código 3), el workflow termina en rojo con un mensaje claro.
  - El resultado `HANGAR_RESULT` se muestra en el resumen del job.
  - `resolve` y `deploy` son idénticos en los dos workflows, y una prueba lo verifica.
- Alternativas descartadas: una acción compuesta compartida (un workflow reutilizable no puede usar con certeza la misma versión de una acción local del repo hangar) y terminar en verde sin destinos (ocultaría errores de configuración).

## D-047 – `setup-github-repo.sh`: qué secrets carga
- Fecha: 2026-12-14
- Hito: M7
- Contexto: HOST, PORT, KNOWN_HOSTS y DEPLOY_KEY pueden ser secrets de organización. Además, los revisores obligatorios de un environment requieren plan pagado en repos privados.
- Decisión: el script siempre crea los environments `production` y `auto`, y carga cada secret solo si recibe su valor (`--host`, `--port`, `--known-hosts-file`, `--key-file`, `--protected-key-file`). Los valores entran por stdin a `gh secret set`. Al final lista lo que no cargó. Si GitHub no permite revisores, crea `production` sin ellos y avisa claramente que prod se desplegará sin aprobación. Tiene `--dry-run`.
- Alternativas descartadas: pedir los valores de forma interactiva (no sirve para automatizar) y fallar sin revisores (dejaría el repo a medio configurar).

## D-048 – `hangar ci rotate-keys`
- Fecha: 2026-12-14
- Hito: M7
- Contexto: hacía falta definir si la llave anterior sigue sirviendo durante un tiempo.
- Decisión: la llave anterior se reemplaza en el acto (si se rota es porque pudo filtrarse). Los deploys en curso terminan y los siguientes necesitan el secret nuevo. Exige `--yes` o confirmación interactiva, acepta `--scope standard|protected` y tiene `--dry-run`. El par se genera en `/var/lib/hangar/tmp` y se borra. La privada solo aparece en la salida, una vez.
- Alternativas descartadas: un período con las dos llaves válidas (deja abierta una llave posiblemente filtrada).

## D-049 – Paquete de release reproducible
- Fecha: 2026-12-14
- Hito: M7
- Contexto: `release.yml` debe publicar `hangar-<versión>.tar.gz` y `SHA256SUMS`, y mover `v1`.
- Decisión: `npm run package` (`dev/package.mjs`) arma el paquete en `dist/releases/` con la estructura que espera `installer/lib/tool.sh`: `bin/`, `templates/`, `schema/`, `installer/`, `migrations/`, `CHANGELOG.md` y `VERSION`. Los permisos, el dueño (0:0) y la fecha son fijos, así el checksum no depende del sistema donde se arma. `release.yml` corre lint y pruebas, publica con las notas del CHANGELOG y mueve `vX` solo si el tag es la versión estable más alta de esa mayor. Las versiones con sufijo (`-rc.1`) salen como prerelease y no mueven el tag.
- Alternativas descartadas: `tar` del sistema (en Windows no fija permisos) y mover siempre `v1` (un parche de una versión vieja haría retroceder a todos los proyectos).

## D-050 – Pruebas de los workflows
- Fecha: 2026-12-14
- Hito: M7
- Contexto: el criterio de M7 pide ejecutar localmente los pasos de empaquetado y envío.
- Decisión: las pruebas leen los scripts `run:` directamente del YAML y los ejecutan con el mismo shell que GitHub (`bash -eo pipefail`, Git Bash en Windows). Las pruebas unitarias usan `ssh` y `jq` falsos. La de M7 usa `ssh` real contra la VM con las llaves de `dev/keys`. Esto encontró un error: con `bash -e`, un `ssh` fallido cortaba el paso antes de mostrar el mensaje. Ahora esos pasos usan `set +e` explícito.
- Alternativas descartadas: `act` (requiere Docker) y copiar los scripts a archivos aparte (se desincronizan del workflow).

## D-051 – Ejemplo `demo-web`
- Fecha: 2026-12-14
- Hito: M7
- Contexto: la guía pide un Angular mínimo que lea `config.json`.
- Decisión: Angular 22, sin zone.js, un solo componente con signals que lee `assets/config.json` y llama a `apiUrl`. La salida es `dist/demo-web/browser`. En la VM se despliega como `demo-proyecto/web`. Incluye `package-lock.json` para `npm ci`.
- Alternativas descartadas: Ionic (más pesado y sin nada adicional que probar del lado de Hangar).

## D-052 – Alertas de `doctor --alert`: sin repetición y con aviso de solución
- Fecha: 2026-12-14
- Hito: M8
- Contexto: cron corre `hangar doctor --alert` cada hora. La especificación no dice qué hacer con un problema que sigue igual hora tras hora.
- Decisión: `/var/lib/hangar/doctor.json` guarda qué problemas ya se avisaron. Se alerta cuando aparece un problema nuevo, se manda un recordatorio cada 24 h mientras siga y un aviso cuando se resuelve. Un canal que falla no corta los demás ni hace fallar a doctor. `--dry-run` no envía. Límites: disco 80 % (aviso 70 %), RAM 90 % (80 %), certificado a menos de 7 días (21), más de 3 reinicios de PM2 desde la revisión anterior y backup de más de 26 h.
- Alternativas descartadas: alertar en cada ejecución (24 correos al día por el mismo problema) o una sola vez sin recordatorio (un problema largo se olvida).

## D-053 – Nombres de backup en UTC y copia externa por carpeta
- Fecha: 2026-12-14
- Hito: M8
- Contexto: faltaba definir el nombre de los archivos diarios y cómo se sube la copia externa sin borrar de más.
- Decisión: `daily/<AAAAMMDD>.sql.gz` con la fecha UTC; el domingo (UTC) se copia también a `weekly/`. Un segundo `backup run` el mismo día no repite el dump. La retención es por cantidad (`keep_daily`, `keep_weekly`). La copia externa usa `rclone sync` por carpeta (`daily`, `weekly`, `env`, `certs`) y solo para las que tienen archivos: una carpeta local vacía por error nunca vacía el remoto. Los snapshots previos a migraciones no se suben (son locales y de corta vida). El resultado queda en `/var/lib/hangar/backups.json` para `doctor`.
- Alternativas descartadas: hora local (se repite o salta un día con el cambio de horario) y `rclone sync` de toda la carpeta (podría borrar en el remoto lo que falta localmente).

## D-054 – Certificados en la copia externa
- Fecha: 2026-12-14
- Hito: M8
- Contexto: `backup restore --all` debe recuperar los certificados, pero la especificación no dice con qué frecuencia se copian.
- Decisión: una vez por semana, `/etc/letsencrypt` y `/etc/ssl/hangar` en `_system/certs/<AAAAMMDD>-certs.tar.gz.age`, cifrados con la misma clave age que los `.env`. Se guardan los 4 últimos.
- Alternativas descartadas: diario (cambian cada 60 días, no hace falta) y no copiarlos (Let's Encrypt limita las emisiones si se piden todos de nuevo de golpe).

## D-055 – `backup restore --all` nunca pisa datos
- Fecha: 2026-12-14
- Hito: M8
- Contexto: el comando se usa en un servidor nuevo, pero podría correrse por error en uno con datos.
- Decisión: exige `--yes`, `rclone.conf` y la clave age original. Restaura la base solo si no existe o no tiene tablas, el `.env` solo si no existe y los certificados solo si `live/` está vacío. Lo que salta se informa. Al final muestra los pasos siguientes (`apply --all`, DNS, secrets de GitHub, workflows).
- Alternativas descartadas: reemplazar siempre (un error de tipeo borraría producción).

## D-056 – `self-update`: el binario nuevo aplica, el viejo orquesta y revierte
- Fecha: 2026-12-14
- Hito: M8
- Contexto: las migraciones de configuración y las plantillas nuevas son de la versión nueva, pero si fallan hay que volver con la vieja.
- Decisión: el binario activo descarga el paquete y verifica el checksum, corre `install.sh --upgrade --no-activate` y después `/opt/hangar/<nueva>/bin/hangar internal upgrade-apply` (migra y regenera vhosts y archivos del sistema con sus plantillas). Recién entonces cambia `current` y corre el `doctor` de la versión nueva. Si aparece un error que no estaba antes (se comparan los ids), vuelve: `current` anterior, `/etc/hangar` al commit previo (`git read-tree`, como commit nuevo para no perder historial), `state.json` desde su copia solo si cambió de formato, y regenera con la versión vieja. Se guardan la activa, la anterior y una más. `--check` (y `--dry-run`) pide a la versión nueva su plan (`internal upgrade-plan`) sin aplicar nada.
- Alternativas descartadas: migrar con el binario viejo (no conoce las migraciones nuevas) y reemplazar el binario en el mismo lugar (no hay vuelta atrás).

## D-057 – `self-update --rollback` y la configuración migrada
- Fecha: 2026-12-14
- Hito: M8
- Contexto: la versión anterior no entiende un `schema_version` más nuevo.
- Decisión: si la actualización migró la configuración, el rollback deja `/etc/hangar` como antes de actualizar y restaura la copia de `state.json`. Como eso deshace también los cambios hechos después, muestra esos commits y exige `--yes`. Sin migraciones no pide confirmación. Regenera con el binario de la versión anterior (`internal regenerate`).
- Alternativas descartadas: migraciones "hacia abajo" (duplican el trabajo y casi nunca se prueban).

## D-058 – Migración de ejemplo solo en un build de prueba
- Fecha: 2026-12-14
- Hito: M8
- Contexto: la guía pide una migración de ejemplo probada, pero las versiones publicadas no deben cambiar el formato sin motivo.
- Decisión: `migrations/900-ejemplo-puertos.ts` (1 → 2: escribe `ports.range` si faltaba) se registra solo cuando el build se hace con `HANGAR_EXAMPLE_MIGRATION=1`. Se prueba en Vitest y en la VM (self-update de la versión base a una 99.0.0 con la migración). Los YAML se migran tocando solo los nodos que cambian, así se conservan los comentarios.
- Alternativas descartadas: una migración real sin necesidad (obligaría a todos a migrar) y probar solo con datos en memoria (no prueba el self-update completo).

## D-059 – Módulos: `module enable|disable` y el módulo `demo`
- Fecha: 2026-12-14
- Hito: M8
- Contexto: la guía pide un módulo de prueba.
- Decisión: cada módulo es `installer/modules/<módulo>.sh enable|disable` (con `DRY_RUN`). Al activar se corre el script y después se marca en `server.yml`; al desactivar, al revés; si el script falla, `server.yml` no cambia. Desactivar nunca borra datos. Se incluyen `mysql` y `demo` (deja una marca en `/var/lib/hangar/modules/demo`).
- Alternativas descartadas: un módulo real (el panel) para probar (no existe hasta la Etapa 2).

## D-060 – `config push` y `config restore`
- Fecha: 2026-12-14
- Hito: M8
- Contexto: faltaba definir cómo se autentica el push diario y qué trae el restore.
- Decisión: `config push` hace commit de lo pendiente y `git push` a `infra.repo` (rama `infra.branch`, por defecto `main`) con `secrets/infra-push.key` y un `known_hosts` propio (`accept-new`). Sin `infra.repo` no hace nada y no falla en cron. `config restore <repo>` clona en un temporal, valida la configuración completa y recién entonces copia `server.yml`, `apps/`, `nginx/` y `templates/`; nunca copia `secrets/`; si ya hay apps registradas exige `--yes`. Los repos se validan con una expresión (`git@host:owner/repo` o `https://host/owner/repo`).
- Alternativas descartadas: usar la llave del usuario root (mezcla permisos) y restaurar sin validar (dejaría un servidor a medias).

## D-061 – `apply --all`
- Fecha: 2026-12-14
- Hito: M8
- Contexto: el paso 4 de la recuperación (plan 1.9) aplica todo, y `apply` solo recibía una referencia.
- Decisión: `hangar apply --all` aplica cada entorno de cada app registrada, en orden alfabético, y se detiene en el primero que falla con su error (al corregirlo se vuelve a correr: es idempotente).
- Alternativas descartadas: un script que llame a `apply` por cada app (duplica la lectura del registro).

## D-062 – `cleanup`, `status` y `logs`
- Fecha: 2026-12-14
- Hito: M8
- Contexto: la especificación nombra los comandos, pero no los detalles.
- Decisión: `cleanup` borra temporales de hangar con más de 24 h y releases sobrantes según `keep_releases` (bajo el candado de cada entorno). `status` muestra por entorno: dominio, puerto, release activa, estado, CPU, memoria y reinicios de PM2, y el último deploy con su resultado. `logs <ref>` usa `tail` sobre los logs de PM2 y Nginx del entorno (`-f` para seguir, `-n` líneas, `--app`/`--nginx` para filtrar), siempre con lista de argumentos.
- Alternativas descartadas: `pm2 logs` (mezcla todas las apps y necesita el usuario `apps`).

## D-063 – Prueba de recuperación con dos VMs
- Fecha: 2026-12-14
- Hito: M8
- Contexto: el criterio de "listo" pide recuperar un servidor en una VM nueva solo con el repo infra y la copia externa, sin GitHub ni un servicio de almacenamiento.
- Decisión: la prueba usa la VM habitual como origen: un usuario `git` en ella hace de repo infra (`git@<ip>:infra/infra-dev.git`) y un remoto rclone crypt local hace de copia externa, que se copia a la segunda VM (`hangar-m8b`). A la VM nueva se le pasan solo los secretos que el usuario guarda aparte (clave age, `rclone.conf`, llave de infra). `dev/package.mjs` acepta `HANGAR_PACKAGE_BROKEN=1` para armar una versión con una plantilla de Nginx rota, y `SHA256SUMS` acumula una línea por paquete de la carpeta.
- Alternativas descartadas: un repo de GitHub real (necesita cuentas del usuario, queda para M9).

## D-064 – `hangar new` y `hangar edit`
- Fecha: 2026-12-16
- Hito: M9
- Contexto: la tabla de comandos del plan (1.3) incluye `hangar new <app>` y `hangar edit <app>`, pero ningún hito de la guía los listaba y no se habían construido. Hacen falta para la 1.0.0 y para la tabla de operación diaria.
- Decisión: `new` crea el registro de una app sola. Con terminal pregunta tipo, repo, entornos (dominio y rama; sin rama el entorno es de deploy manual) y migraciones; sin terminal usa `--type`, `--repo`, `--env <entorno>=<dominio>[:<rama>]` y `--migrations`. Las bases por defecto son `<app>` en prod y `<app>_<entorno>` en los demás, con `_` en vez de `-`. Valida todo junto con el resto del registro, nunca pisa un registro existente, hace commit y ofrece aplicar (`--apply`). Los proyectos se arman con `project merge` o editando el YAML. `edit` abre el registro en `$VISUAL`/`$EDITOR`/`nano` en una carpeta temporal propia; si no es válido muestra el error y ofrece volver a abrirlo sin guardar nada; si es válido lo guarda con commit y aplica la app con la misma vista previa de `apply` (`--no-apply` para solo guardar). No permite renombrar la app.
- Alternativas descartadas: un asistente también para proyectos (muchas preguntas para algo que se hace pocas veces) y guardar un registro inválido para corregirlo después (dejaría `apply` y los deploys fallando).

## D-065 – Pruebas de integración contra un VPS por SSH
- Fecha: 2026-12-16
- Hito: M9
- Contexto: el PC del usuario no tiene la virtualización activada, así que no puede usar Multipass ni ninguna otra VM local, y las pruebas de M2 a M8 no se habían podido correr.
- Decisión: `dev/vm.mjs` y `test/integration/helpers.ts` aceptan `HANGAR_TEST_HOST=<ip>` (y `HANGAR_TEST_HOST2` para el segundo servidor de M8). En ese modo los comandos van por `ssh` (como `ubuntu`, con comillas simples para el lado remoto), el repo se copia por SSH a `/home/ubuntu/hangar` en vez de montarse, y el usuario `ubuntu` se crea desde root si el proveedor solo da root. No hay snapshots: `restore` instala o actualiza si el servidor no tiene apps y, si tiene apps de una prueba anterior, se detiene y pide reinstalar el sistema desde el panel del proveedor; `fresh` exige un servidor sin hangar. Como el servidor se reinstala, la llave de host no se verifica (`StrictHostKeyChecking=no`), algo aceptable solo para un servidor de prueba desechable. Los pasos están en `docs/pruebas-vps.md`.
- Alternativas descartadas: integrar la API de un proveedor (Hetzner, DigitalOcean) para snapshots automáticos (ata las pruebas a un proveedor y necesita un token; se puede agregar después) y QEMU sin aceleración (demasiado lento para el instalador).

## D-066 – Probar M9 con una versión candidata
- Fecha: 2026-12-16
- Hito: M9
- Contexto: el criterio de M9 pide la checklist en verde "con la versión publicada, no con el código local", pero publicar `v1.0.0` antes de probarla movería el tag `v1` a una versión sin probar.
- Decisión: primero se publica `v1.0.0-rc.1` (`release.yml` la marca como prerelease y no mueve `v1`), se instala y se prueba en el VPS de prueba, y recién con todo en verde se publica `v1.0.0`. El paso de la rc a la 1.0.0 con `self-update` es a la vez la prueba de `self-update` y `--rollback` de la checklist. Los pasos están en `docs/m9-prueba.md`. Además, la instalación documentada es desde el paquete de release (descargar, verificar `SHA256SUMS`, extraer y correr su `installer/install.sh`), porque un `git clone` no trae `dist/` compilado.
- Alternativas descartadas: probar con `v1.0.0` directamente (si falla hay que publicar `v1.0.1` y `v1` ya apuntó a una versión rota) y probar con el código local (no prueba el paquete ni `release.yml`).

## D-067 – Empezar la Etapa 2 antes de instalar `v1.0.0`
- Fecha: 2026-12-16
- Hito: P1
- Contexto: la guía dice que la Etapa 2 empieza cuando `v1.0.0` está instalada y estable, pero el PC del usuario no tiene la virtualización activada y todavía no hay VPS de prueba. El usuario pidió empezar el panel igual.
- Decisión: se construye el panel con pruebas unitarias y un modo demo que corre en el PC sin servidor (D-072). Las pruebas que necesitan servidor (Tailscale, sudoers real, Nginx) quedan para cuando exista el VPS, junto con las de M2 a M9. Ningún criterio de "listo" de P1 o P2 se marca como cumplido hasta probarlo en el servidor.
- Alternativas descartadas: esperar al VPS (el usuario pidió avanzar) y probar el módulo en el PC (está prohibido cambiar su sistema).

## D-068 – SQLite y argon2 de Node, y TOTP propio
- Fecha: 2026-12-16
- Hito: P1
- Contexto: la guía sugiere `better-sqlite3`, `argon2` y `otplib`. Los dos primeros son módulos nativos que se compilan al instalar y complican el paquete de release.
- Decisión: Node 26 trae `node:sqlite` (`DatabaseSync`) y `crypto.argon2` (argon2id, m=19456 KiB, t=2, p=1, formato PHC). El TOTP (RFC 6238: SHA-1, 6 dígitos, 30 s, ±1 paso, código reusado rechazado) se implementa en `core/panel/crypto.ts`, con los vectores del RFC en las pruebas. El panel no tiene dependencias nativas y se empaqueta en un solo `panel/api.js` con esbuild.
- Alternativas descartadas: los módulos nativos (compilación en el servidor o binarios por plataforma) y `otplib` (una dependencia para unas 30 líneas).

## D-069 – El panel llama a hangar por sudo con subcomandos fijos
- Fecha: 2026-12-16
- Hito: P1
- Contexto: el plan 2.1 pide que `panel` solo ejecute `hangar` con subcomandos fijos y que la auditoría registre usuario e IP.
- Decisión: panel-api ejecuta `sudo -n /opt/hangar/current/bin/hangar <subcomando> … --json` con `execa`, lista de argumentos y entorno mínimo. Los argumentos se validan antes en `core` (`PanelHangar`). `/etc/sudoers.d/hangar-panel` (plantilla `templates/panel/sudoers`, validada con `visudo -c`) permite solo las lecturas del nivel 1 y deja pasar `HANGAR_ACTOR` y `HANGAR_ACTOR_IP`. hangar reconoce el panel por `SUDO_USER=panel`, registra el origen `panel`, el actor `panel:<usuario>` (validado) y la IP. Las acciones de los niveles 2 y 3 se agregan a la regla cuando existan sus rutas. Una prueba comprueba que cada llamada del panel calza con la regla y que otras no.
- Alternativas descartadas: que panel-api importe `core` y actúe como root (rompe el aislamiento del usuario `panel`) y un socket con un demonio root propio (más código con privilegios).

## D-070 – `panel.db` en `/var/lib/hangar/panel/`
- Fecha: 2026-12-16
- Hito: P1
- Contexto: la especificación pone `panel.db` en `/var/lib/hangar/` (root:hangar, 770). SQLite en modo WAL necesita crear `-wal` y `-shm` junto a la base, o sea escribir en la carpeta, y eso permitiría a `panel` borrar o reemplazar `state.json` y `audit.log`.
- Decisión: la base va en `/var/lib/hangar/panel/panel.db`, con la carpeta `panel:panel` 700. `panel` solo puede atravesar `/var/lib/hangar` (ACL `u:panel:--x`). `hangar panel user …` (root) deja la carpeta y los archivos a nombre de `panel`. Se actualizó la tabla de la especificación.
- Alternativas descartadas: dar a `panel` escritura en `/var/lib/hangar` (riesgo para el estado) y usar SQLite sin WAL (igual crea un `-journal` junto a la base).

## D-071 – Servicio, vhost y certificado del panel
- Fecha: 2026-12-16
- Hito: P1
- Contexto: faltaba definir cómo corre panel-api y cómo Nginx lo publica solo en Tailscale.
- Decisión: `installer/modules/panel.sh` instala Tailscale desde su repo oficial, crea el usuario de sistema `panel` (sin shell), escribe la regla de sudoers y la unidad `hangar-panel.service` (Node de la herramienta, `127.0.0.1:3900`). Si Tailscale ya está conectado, pide el certificado con `tailscale cert` a `/etc/hangar/secrets/panel/`, activa `net.ipv4.ip_nonlocal_bind` (Nginx puede arrancar antes que tailscaled) y crea el vhost que escucha solo en `<IP de Tailscale>:443`, con `allow` solo para `100.64.0.0/10` y `fd7a:115c:a1e0::/48`, y un cron mensual que renueva el certificado. Si Tailscale no está conectado, explica los pasos (`tailscale up`, MagicDNS y HTTPS) y se vuelve a correr `hangar module enable panel`, que es idempotente. Si `nginx -t` falla, quita el vhost y Nginx queda como estaba. La unidad no usa `NoNewPrivileges` ni `ProtectSystem`, porque el hangar que corre por sudo hereda el espacio de nombres del servicio y lo necesita para escribir.
- Alternativas descartadas: `tailscale serve` (deja fuera a Nginx y sus cabeceras) y escuchar en `0.0.0.0` con `allow` (expone el puerto en la IP pública aunque responda 403).

## D-072 – Modo demo y capturas del panel
- Fecha: 2026-12-16
- Hito: P2
- Contexto: sin servidor no hay forma de ver el panel, y el usuario pidió capturas mientras se desarrolla.
- Decisión: con `HANGAR_PANEL_DEMO=1`, panel-api responde con datos de ejemplo (`DemoHangarRunner`), crea el usuario `demo`, usa cookies sin `Secure` (http://127.0.0.1) y sirve panel-web compilado. Se niega a arrancar si corre como el usuario `panel`, y `main.ts` rechaza escuchar fuera de 127.0.0.1. Las capturas se toman con `playwright-core` y el Edge instalado, fuera del repo.
- Alternativas descartadas: un servidor de mocks aparte (duplica rutas) y datos de ejemplo dentro de panel-web (no ejercita la API real).

## D-073 – panel-web fuera de los workspaces
- Fecha: 2026-12-16
- Hito: P2
- Contexto: panel-web es Angular, con muchas dependencias de desarrollo que la herramienta no necesita.
- Decisión: `packages/panel-web` es un paquete aparte, con su propio `package-lock.json`, como `examples/demo-web`, excluido del `tsconfig` y del ESLint raíz. `npm run build` lo compila si tiene sus dependencias (`npm ci --prefix packages/panel-web`, agregado a `ci.yml` y `release.yml`) y lo deja en `dist/panel/web`. `npm run package` exige `dist/panel/` y lo copia a `panel/` del paquete. Angular 22 sin zone.js y con signals, sin fuentes ni recursos externos, y con `inlineCritical` apagado para cumplir la CSP (`script-src 'self'`).
- Alternativas descartadas: incluir Angular en los workspaces raíz (infla `npm ci` de la herramienta) y no compilar el panel en CI (el paquete saldría sin panel).

## D-074 – Comandos de lectura nuevos para el panel
- Fecha: 2026-12-16
- Hito: P2
- Contexto: el plan 2.3 pide rutas de historial de deploys, sistema, backups y auditoría, que no tenían comando con `--json`.
- Decisión: se agregan `hangar deploys <ref>`, `hangar system`, `hangar audit [--app --user --command --origin -n]` y `hangar backup list [app]`, de solo lectura, con su lógica en `core/insights.ts`. El panel solo los llama por sudo (D-069).
- Alternativas descartadas: que el panel lea `state.json` y `audit.log` directamente (necesitaría permisos sobre `/var/lib/hangar`).

## D-075 – Acciones del nivel 2 en el panel
- Fecha: 2026-12-16
- Hito: P3
- Contexto: el plan 2.3 lista las acciones de operación, pero no define cómo se autorizan en el servidor.
- Decisión: panel-api expone `POST` por acción (restart, pause, resume, rollback, promote, migrate, db reset, backup run) solo para `operador` y `admin`, y cada una llama a un método de `PanelHangar` que valida la entrada y arma la lista de argumentos. El sudoers agrega un alias `HANGAR_PANEL_OPERATE` con exactamente esos comandos. Quedan fuera `env remove`, `vars`, `db restore` y `self-update` (nivel 3 o solo por SSH). El actor que llega a `audit.log` es `HANGAR_ACTOR` también cuando hangar se re-ejecuta como `apps`.
- Alternativas descartadas: un solo endpoint genérico que recibe el comando (más superficie de ataque) y dar al usuario `panel` un sudo amplio sobre hangar.

## D-076 – El panel nunca reinicia la base de un entorno protegido
- Fecha: 2026-12-16
- Hito: P3
- Contexto: los comodines de sudoers permiten agregar `--confirm` a `db reset`, que es lo que permite resetear un entorno protegido.
- Decisión: panel-api responde 403 si el entorno es protegido, y además el CLI rechaza `db reset --confirm` cuando lo llama el usuario `panel` (`SUDO_USER=panel`). Hay dos barreras: la del panel y la del CLI, por si el panel se compromete.
- Alternativas descartadas: confiar solo en el chequeo de panel-api.

## D-077 – Reautenticación con TOTP y confirmaciones
- Fecha: 2026-12-16
- Hito: P3
- Contexto: el plan pide confirmación y reautenticación para acciones sensibles, sin decir cuáles en el nivel 2.
- Decisión: promover a un entorno protegido exige un código TOTP de los últimos 5 minutos (`POST /api/auth/reauth`; la API responde 428 si falta). El login ya no cuenta como reautenticación. En la interfaz toda acción pide confirmación con el comando de hangar a la vista. En un entorno protegido, para pausar, migrar o volver atrás hay que escribir el nombre de la app, y un reset de base siempre lo pide.
- Alternativas descartadas: pedir TOTP en toda acción (cansa y lleva a confirmar sin leer) y no pedirlo en ninguna (una sesión robada podría llevar código a prod).

## D-078 – Rediseño del panel con tema claro y oscuro
- Fecha: 2026-12-16
- Hito: P3
- Contexto: el usuario pidió mejorar el diseño del panel.
- Decisión: estilos propios con variables CSS para un tema claro y uno oscuro (se recuerda en `localStorage`), íconos SVG propios en línea, diálogos y avisos propios, sin librerías de componentes ni fuentes externas, para cumplir la CSP.
- Alternativas descartadas: Angular Material u otra librería de componentes (más peso y estilos en línea que choca con la CSP).

## D-079 – Secretos y registros por la entrada estándar
- Fecha: 2026-12-16
- Hito: P4
- Contexto: el panel tiene que fijar variables y guardar registros llamando a hangar por sudo, y sudo deja los argumentos en sus logs y en `ps`.
- Decisión: se agregan `hangar vars set <ref> <CLAVE> --stdin`, `hangar edit <app> --stdin (--preview | --yes)`, `hangar edit <app> --print` y `hangar new … --preview`. El panel manda el valor o el YAML por la entrada estándar. La regla de sudoers solo permite `vars set` con `--stdin`, y hangar rechaza `CLAVE=valor` junto con `--stdin`. Con `--json`, `hangar new --apply` devuelve un solo documento con el registro y el resultado de apply.
- Alternativas descartadas: pasar el valor en los argumentos (queda en los logs) y escribir un archivo temporal que hangar lea (más superficie y otra ruta que validar).

## D-080 – Permisos y confirmaciones del nivel 3
- Fecha: 2026-12-16
- Hito: P4
- Contexto: el plan 2.3 fija el rol y el TOTP de cada ruta, pero no el orden de las comprobaciones ni cómo se confirma en entornos protegidos.
- Decisión: todas las rutas del nivel 3 son solo para admin, con el alias `HANGAR_PANEL_ADMIN` en sudoers. Primero se validan los datos, después se pide el nombre escrito (cuando corresponde) y al final el código TOTP. Así nadie gasta su código en un formulario inválido. Fijar o quitar variables, restaurar, copiar datos, crear apps o entornos y quitarlos piden TOTP. Quitar un entorno o una app pide además el nombre. Restaurar o copiar datos hacia un entorno protegido pide el nombre. Editar el registro pide TOTP solo si cambian los dominios, lo que hangar informa en la vista previa (`domainsChanged`). Hangar rechaza `--no-sanitize` cuando lo llama el panel. Crear un entorno corre `env add` y luego `apply`: si apply falla (por ejemplo, por el DNS), el entorno queda en el registro y el panel lo informa.
- Alternativas descartadas: pedir TOTP para toda edición del registro (el plan lo limita a los dominios) y un endpoint genérico de comandos.

## D-081 – Vista previa con apply en seco y DNS aparte
- Fecha: 2026-12-16
- Hito: P4
- Contexto: el asistente debe mostrar qué se crea y validar el DNS, pero el `apply` en seco se corta si un dominio no apunta al servidor.
- Decisión: `core/preview.ts` arma el modelo con el registro nuevo, consulta el DNS por separado y corre `apply` en seco con la comprobación de DNS apagada, para mostrar todos los cambios junto con el estado de cada dominio y la IP del registro A. En el asistente, el botón Crear queda desactivado mientras un dominio no apunte, salvo que se desmarque "Aplicar ahora" (solo se escribe el registro).
- Alternativas descartadas: correr el apply en seco con DNS (no mostraría nada hasta que el DNS esté listo).

## D-082 – Diseño del panel con estilo de panel de hosting
- Fecha: 2026-12-16
- Hito: P4
- Contexto: el usuario pidió mejorar el diseño tomando como referencia el panel de Hostinger.
- Decisión: se toma la estructura de ese tipo de paneles, no su marca: barra superior blanca con buscador, barra lateral blanca, acento violeta propio, tarjetas redondeadas, una tarjeta por app en la lista y un menú lateral propio dentro de cada app (Resumen, Releases, Deploys, Migraciones, Logs, Base de datos, Variables, Configuración y Entornos). Se mantienen el tema oscuro, las fuentes del sistema y ningún recurso externo (CSP). Las páginas de administración son componentes propios en `pages/detail/`, y la restauración de respaldos vive en Base de datos de cada entorno.
- Alternativas descartadas: copiar colores, logo o textos de Hostinger (es otra marca) y una librería de componentes.

## D-083 – Pruebas de seguridad del panel y registro de rechazos
- Fecha: 2026-12-16
- Hito: P5
- Contexto: P5 pide que todo intento indebido falle y quede registrado. Hasta ahora solo quedaban los fallos de login y de TOTP. Las pruebas encontraron además que Fastify validaba el cuerpo antes de revisar la sesión, borraba en silencio los campos de más, convertía tipos y aceptaba `text/plain`, y que una rama podía empezar con guion.
- Decisión:
  - panel-api tiene una segunda barrera de red: solo responde a 100.64.0.0/10, fd7a:115c:a1e0::/48 y loopback, aunque Nginx ya filtra lo mismo. Solo confía en `X-Forwarded-For` si viene de 127.0.0.1.
  - Toda respuesta 400, 401, 403, 404, 405, 413, 415 o 429 de `/api/` queda en los eventos de acceso, con usuario, IP, ruta y motivo. Los eventos son "fuera-de-red", "sin-sesion", "sesion-vencida" y "rechazado".
  - Se omiten `/api/auth/me` sin cookie (es la app comprobando si hay sesión) y los 401 del login y del TOTP (ya los registra el store).
  - El registro tiene un tope de 30 eventos por IP y minuto, para que nadie llene la base insistiendo.
  - Sesión, CSRF y rol se revisan en `onRequest`, antes de leer el cuerpo.
  - AJV queda sin `removeAdditional` ni `coerceTypes`, y solo se acepta JSON.
  - Ramas (`naming`) y comandos de migración no pueden empezar con `-`: git no admite esas ramas y no deben parecer una opción de la línea de comandos.
  - Las pruebas están en `packages/panel-api/test/security.test.ts`. Las de red en un servidor real están en `docs/pruebas-vps.md`.
- Alternativas descartadas: registrar solo en el log de Fastify (no se ve en el panel) y confiar solo en Nginx para la red (una mala configuración dejaría el panel expuesto).

## D-084 – Color naranjo, fondo y animaciones del panel
- Fecha: 2026-12-16
- Hito: P5
- Contexto: el usuario pidió más elementos de diseño (un fondo, algo de animación) y cambiar el color principal de violeta a naranjo.
- Decisión:
  - El color principal es naranjo (#ea580c, con #f97316 en degradados), con grises cálidos en claro y oscuro.
  - La zona de trabajo tiene de fondo una retícula de puntos que se desvanece, arcos de hangar y manchas cálidas que derivan despacio.
  - Inicio tiene un banner con saludo, el estado general y una ilustración propia de un hangar con un avión que flota.
  - Animaciones: entrada en cascada de las páginas, tarjetas que se levantan al pasar el mouse, punto "en línea" que late, barras que se llenan, una línea de color que recorre la barra superior y tarjetas flotantes en el login.
  - Todo es CSS y SVG propio, sin recursos externos (CSP), y se desactiva con `prefers-reduced-motion`.
- Alternativas descartadas: una librería de animación (otra dependencia para efectos simples) e imágenes de fondo (más peso y fuera de la CSP sin cambios).

## D-085 – Proyectos desde hangar new, Restaurar en Backups y nombres reservados
- Fecha: 2026-12-17
- Hito: P5
- Contexto: el asistente solo creaba apps solas (un proyecto se armaba con `project merge`), Backups no permitía restaurar y un componente llamado `deploys`, `logs`, `vars` o `migrations` chocaba con las rutas del panel (`/api/apps/<app>/<env>/logs` gana sobre `/<env>/<componente>`). Además, en un entorno de proyecto las claves que son campos de entorno nunca se leen como bloque de componente.
- Decisión:
  - `hangar new --type project` crea un proyecto con componentes `api` y `web` (la web recibe `apiUrl: ${api.url}`; con subdomains la API lleva `cors_origins: auto`). Opciones `--web-repo` (por defecto el mismo repo) y `--routing`. En `--env`, `<entorno>=<web>[,<api>][:<rama>]`. El dominio de la API por defecto sigue la convención de `base_domain`: `api.<web>` en prod y `<env>-api.<resto>` si la web empieza con el entorno. Los dominios se escriben en `domains:` de cada entorno, sin `base_domain`, para que lo escrito en el asistente sea lo que queda.
  - El asistente del panel agrega la opción "Proyecto web + API" con los mismos datos; el sudoers no cambia (`new *`).
  - El botón Restaurar de Backups lleva a la pestaña Base de datos del entorno con el respaldo marcado; la restauración sigue confirmándose ahí, con TOTP. Los `.env` cifrados no tienen botón.
  - Los nombres reservados para componentes son los campos de entorno, `domains`, `deploys` y `logs`: es un error de validación del registro y `project merge --component` los rechaza. No rompe configuraciones que funcionaban: con esos nombres el componente ya quedaba mal leído.
- Alternativas descartadas: cambiar las rutas del panel a `/<env>/c/<componente>` (más cambios y no resolvía el choque con los campos de entorno) y abrir el diálogo de restaurar al llegar desde Backups (una acción destructiva no debería empezar sola).

## D-086 – Panel en el celular: lectura y operación, administración en el computador
- Fecha: 2026-12-17
- Hito: P5
- Contexto: el panel solo se adaptaba hasta unos 1100 px; en un celular el menú lateral ocupaba media pantalla. El usuario pidió una versión móvil y aceptó limitarla.
- Decisión:
  - Hasta 760 px de ancho: barra superior compacta (logo, buscar y avatar), barra de navegación inferior (Inicio, Apps, Backups y Más) y una hoja "Más" con Auditoría, Accesos, tema y cerrar sesión. Las tablas se ven como tarjetas, las pestañas del detalle son una fila deslizable que muestra siempre la activa, los diálogos suben desde abajo con botones grandes y los campos usan 16 px para que iOS no haga zoom.
  - En el celular se ve todo y se hacen las acciones del nivel 2 (reiniciar, pausar, reanudar, volver a una release, promover, migrar, backup y reiniciar una base no protegida). La administración del nivel 3 (nueva app, editar el registro, variables, entornos, restaurar y copiar bases) muestra un aviso de que se hace desde un computador.
  - El límite es solo de interfaz (servicio `Viewport` y las clases `desk`/`phone`). panel-api sigue exigiendo rol, CSRF y código TOTP igual que antes.
- Alternativas descartadas: dejar todo el panel igual en el celular (editar YAML o escribir nombres para confirmar en un teclado táctil invita a errores en las acciones más delicadas), bloquear el nivel 3 en panel-api según el dispositivo (el tamaño de pantalla no es un dato confiable ni una barrera de seguridad) y una app nativa (otra base de código para lo mismo).

## D-087 – Rediseño del panel: consola grafito
- Fecha: 2026-12-17
- Hito: P5
- Contexto: una crítica de diseño del panel (Impeccable, 25/40) encontró 13 problemas: movimiento decorativo permanente, un hero de marketing que repetía datos, contraste bajo del texto tenue, el naranjo de marca parecido al ámbar de advertencia, estados que se distinguían solo por color, sin atajos de teclado, barras de color a un lado de las cajas, columnas que desaparecían bajo 1250 px, "Reiniciar base" igual a las demás acciones y el resultado del deploy al final en el celular. El usuario pidió un rediseño completo y eligió la dirección "Consola grafito" entre tres propuestas.
- Decisión:
  - Mundo visual: fondo grafito, paneles separados por costuras de 1px sin sombras, colores de acento solo para estado (verde, ámbar, rojo, gris), violeta para cifras de datos y azul reservado a la acción principal, la selección y el foco. Sans del sistema con cifras tabulares; monoespaciada solo para comandos, refs y releases. Sin fuentes externas (CSP).
  - Tema oscuro por defecto; el claro queda a un clic y se recuerda. El oscuro es el tema base del mundo elegido y el uso típico en incidentes es de noche en el celular.
  - El estado se codifica por forma además de color: círculo lleno funciona, triángulo advierte, rombo cae o falla, círculo vacío en pausa. Hay leyenda bajo la matriz.
  - Inicio: titular de estado como h1, franja del servidor, panel "Necesita atención" (también para procesos caídos, no solo deploys fallidos) y matriz app × entorno. Apps conserva la lista completa con release, CPU y memoria hasta 1000 px.
  - Detalle de app: ficha en una franja, acciones como botones estándar con la costura de comando al pie (muestra el comando de la acción bajo el puntero o con el foco) y "Reiniciar base" en una zona peligrosa aparte, en contorno discontinuo. En el historial de deploys el resultado es la primera columna.
  - Atajos de teclado: `/` busca; `g` y luego `i`, `a`, `b` o `u` navega. No actúan dentro de campos ni con un diálogo abierto.
  - Movimiento: solo un panel que se abre en un eje (menús y diálogos) y la hoja del celular. Se quitan las manchas, el brillo, el avión, la barra animada y la entrada en cascada de cada página.
  - `DESIGN.md` y `PRODUCT.md` en `packages/panel-web/` describen el sistema y el producto para futuros cambios de diseño.
- Alternativas descartadas: "Señalética de seguridad" (la asignada por el sorteo de direcciones; el usuario prefirió la consola), "Mapa de metro" (la metáfora más usada para salud de servicios y se satura con muchas apps), el panel estándar con tarjetas blancas, y pulir el diseño naranjo (no resolvía los problemas de fondo).

## D-088 – El instalador instala libatomic1 y espera el candado de apt
- Fecha: 2026-12-17
- Hito: M2
- Contexto: en la imagen mínima de Ubuntu 24.04 de Multipass, el runtime oficial de Node no arrancaba porque le faltaba `libatomic.so.1`, y el error aparecía como "server.yml inválido". En un servidor recién creado, `unattended-upgrades` además puede tener tomado el candado de apt.
- Decisión: `install_runtime` instala `libatomic1` junto con `curl`, `ca-certificates` y `xz-utils`, y comprueba que `node -v` arranque antes de seguir. Si no arranca, el error lo dice tal cual. Todas las llamadas a `apt-get` usan `-o DPkg::Lock::Timeout=600`, así que esperan hasta 10 minutos a que se libere el candado en vez de fallar.
- Alternativas descartadas: usar el Node de los paquetes de Ubuntu (no es la versión 26 que exige el proyecto) y reintentar apt en un bucle propio (apt ya trae la espera).

## D-089 – pm2-apps lo levanta systemd, no el daemon que dejó la instalación
- Fecha: 2026-12-17
- Hito: M2
- Contexto: `pm2 install pm2-logrotate` dejaba un daemon de PM2 corriendo fuera de systemd. Al hacer `systemctl enable --now pm2-apps`, `pm2 resurrect` se conectaba a ese daemon y no se escribía el archivo de PID que systemd espera. El servicio quedaba fallido hasta reiniciar el servidor, y `hangar doctor` lo reportaba.
- Decisión: solo cuando se crea la unidad (`pm2 startup`, que pasa una sola vez y con PM2 todavía sin apps), el instalador hace `pm2 save` y `pm2 kill`, y después arranca el servicio. Antes de levantarlo hace `systemctl reset-failed`. Si la unidad ya existe, en `--adopt` y `--upgrade`, no se toca el daemon, así que nunca se cortan apps.
- Alternativas descartadas: cambiar la unidad a `Type=oneshot` (se aleja de lo que genera `pm2 startup` y de lo que los usuarios de PM2 conocen) y reiniciar el servidor al final (corta el servicio).

## D-090 – Las pruebas de integración envían los comandos a la VM en base64
- Fecha: 2026-12-17
- Hito: M2
- Contexto: en Windows, `multipass exec` pierde las comillas dobles de los argumentos, y a veces no vuelve aunque el comando ya haya terminado en la VM. ShellCheck nunca había corrido sobre el instalador, porque no está en el PATH del PC.
- Decisión: `test/integration/helpers.ts` y `npm run vm -- exec` arman la línea con cada argumento entre comillas simples, la codifican en base64 y la ejecutan con `dev/vm-run.sh`, que la decodifica en la VM. Cada comando de las pruebas tiene un límite de 8 minutos, menor que el de la prueba, para que el fallo diga qué comando se colgó. Se agrega `.shellcheckrc` con `source-path=SCRIPTDIR` para que ShellCheck siga los `source` de cada script. Las asignaciones `CHANGED=1` pasan a ser la función `mark_changed`, y se quita la variable `EMAIL`, que el instalador no usaba.
- Agregado (M8): la causa de los cuelgues era que `multipass exec`, en Windows, se queda detenido cuando el comando escribe más de 4 KB por la salida estándar: llegan exactamente 4096 bytes y el proceso no termina. En modo Multipass, `Vm.exec` redirige dentro de la VM la salida y los errores a `dev/.vm/io/<id>.out` y `.err`, y los lee desde el host. La entrada va a `dev/.vm/io/<id>.in`. Los tres archivos se borran al terminar. El límite de 8 minutos se mantiene como resguardo.
- Agregado (M3): `multipass exec` tampoco cierra la entrada estándar. Cuando una prueba le pasa datos a un comando (`input`), se guardan en `dev/.vm/stdin/`, que está en la carpeta montada y en `.gitignore`. El comando los lee con `<` y el archivo se borra al terminar. No van dentro de la línea porque Windows corta la línea de comando a los 32 KB, y la copia de backups de M8 es más grande. En un VPS por SSH, los datos siguen yendo por la entrada estándar.
- Alternativas descartadas: usar SSH con la llave de Multipass (leerla exige permisos de administrador en Windows) y escapar las comillas para Windows (depende de cómo cada versión de Multipass vuelve a armar la línea).

## D-091 – Apps con mysql2 y MySQL 8: allowPublicKeyRetrieval por 127.0.0.1
- Fecha: 2026-12-17
- Hito: M4
- Contexto: MySQL 8 crea los usuarios con `caching_sha2_password`. Después de cada reinicio de MySQL, el primer login de un usuario obliga a una autenticación completa. Por TCP sin TLS, las versiones recientes de `mysql2` la rechazan si no se les permite pedir la llave pública del servidor. En la VM, la app de ejemplo respondía 500 en el healthcheck y el deploy se revertía. El cliente `mysql` de hangar no tiene el problema, porque usa TLS automáticamente.
- Decisión: las apps se conectan a `127.0.0.1` con `allowPublicKeyRetrieval: true`, o con su equivalente en otros clientes. La conexión no sale del servidor, y para cambiar la llave en el camino hay que ser root. La app de ejemplo lo usa y `docs/uso.md` lo explica en "Base de datos".
- Alternativas descartadas: crear los usuarios con `mysql_native_password` (MySQL lo marca como obsoleto y en la 8.4 viene apagado), que hangar haga un login por usuario después de cada reinicio para llenar la caché (frágil: la caché también se borra con `FLUSH PRIVILEGES`) y exigir TLS con la CA de MySQL en cada app (más complejo y no protege más en una conexión local).

## D-092 – ci-gate se cambia al home de apps al arrancar
- Fecha: 2026-12-17
- Hito: M4
- Contexto: por SSH, `ci-gate` corre como `apps` con el directorio actual en `/home/deploy`, que `apps` no puede abrir. Execa lanza cada comando en el directorio actual del proceso, así que todo comando sin `cwd` (`mysql` en las migraciones) fallaba al arrancar. El mensaje solo decía "error de MySQL".
- Decisión: `ci-gate` hace `process.chdir(/home/apps)` al empezar, y `/` si no puede. Pasa lo mismo con `sudo hangar` desde el home del administrador. `deploy`, `promote`, `migrate` y `rollback` se vuelven a ejecutar como `apps` desde `/home/apps`; ninguno recibe rutas relativas. Cuando `RealRunner` lanza un comando como otro usuario (`runuser`) sin `cwd`, usa `/`. `runuser` se llama por su ruta completa (`/usr/sbin/runuser`), porque los comandos de las apps reciben un PATH propio sin `/usr/sbin` (con PATH corto, `db clone` y `db reset` no podían lanzar el sanitize ni el seed). Además, cuando un comando no arranca, `RealRunner` pone el motivo en `stderr` ("no se pudo ejecutar …"), para que el error diga qué pasó.
- Alternativas descartadas: pasar `cwd` en cada llamada (fácil de olvidar en llamadas nuevas) y dar a `apps` acceso al home de `deploy` (abre permisos sin necesidad).

## D-093 – infra.repo acepta cualquier servidor git, igual que config push
- Fecha: 2026-12-17
- Hito: M8
- Contexto: `schema/server.schema.json` solo aceptaba en `infra.repo` direcciones de GitHub o una ruta local. `config push` y `config restore` validan con otra expresión, que acepta `git@host:owner/repo` y `https://host/owner/repo` en cualquier servidor, como dice la decisión de M8 sobre el repo infra. Con un servidor git propio, como el de la prueba de recuperación en la VM, `server.yml` quedaba inválido, y `config push` respondía "server.yml no tiene infra.repo" sin subir nada.
- Decisión: el esquema usa la misma expresión que `INFRA_REPO` en `core/src/infra.ts`, y una prueba unitaria comprueba que coinciden. Solo se agregan formas válidas: las que se quitan (`ssh://` y rutas locales) ya las rechazaba `config push`, así que ninguna configuración que funcionaba deja de funcionar y no cambia `schema_version`.
- Alternativas descartadas: restringir `config push` a GitHub (impide un servidor git propio y la prueba de recuperación sin GitHub que pide M8).

## D-094 – hangar regenera infra-push.key.pub a partir de la llave privada
- Fecha: 2026-12-17
- Hito: M8
- Contexto: al recuperar un servidor, `install.sh --fresh` genera su propio par `infra-push.key` / `infra-push.key.pub`, y el usuario restaura solo la llave privada que guardó. Con `-i`, OpenSSH ofrece la llave pública del `.pub` si existe. Ofrecía la de la instalación nueva, que el repo infra no conoce, y `config restore` fallaba con "Permission denied (publickey)", sin ninguna pista de la causa.
- Decisión: antes de usar la llave de infra (`config push` y `config restore`), hangar calcula la pública con `ssh-keygen -y`. Si `infra-push.key.pub` no coincide, lo reescribe (600) y lo avisa. Si coincide, no lo toca. `docs/uso.md` aclara que basta con restaurar la llave privada.
- Alternativas descartadas: pedir al usuario que también restaure o borre el `.pub` (es fácil de olvidar y el error no lo explica) y no pasar la llave con `-i` (ssh usaría las llaves de root, que no corresponden).

## D-095 – Avisos de problemas conocidos de las apps (mysql2 con MySQL 8)
- Fecha: 2026-12-17
- Hito: M8 (pedido del usuario)
- Contexto: con D-091, una app con `mysql2` sin `allowPublicKeyRetrieval` deja de conectarse después de cada reinicio de MySQL. Hangar solo decía "el healthcheck falló (respondió 500)", y `doctor` no lo notaba, porque el proceso seguía `online` en PM2. El usuario puede no saber que su app usa `mysql2`.
- Decisión: nuevo módulo `core/src/hints.ts` con los problemas conocidos (patrón del mensaje y ayuda). Se usa en tres puntos:
  1. En el deploy de una API con base, si `package.json` depende de `mysql2` y el código (sin `node_modules`, hasta 3000 archivos) no menciona `allowPublicKeyRetrieval`, `serverPublicKey` ni `ssl`, se muestra un aviso que no bloquea.
  2. Si el healthcheck del deploy falla, se busca el patrón en el cuerpo de la respuesta y en los últimos 16 KB de `error.log`. Si aparece, la ayuda va en el mensaje, en el estado y en el panel.
  3. Nuevo chequeo `healthChecks` de `doctor`: un intento al healthcheck de cada API en línea. Si no responde 200 es un error (`health-<vhost>`); si el log de errores de las últimas 24 horas muestra un problema conocido, es un aviso. `self-update` no se revierte por los `health-*` nuevos, porque la actualización no toca las apps.
- Alternativas descartadas: revisar en la instalación (todavía no hay apps), bloquear el deploy (una app puede usar TLS u otra solución que la búsqueda no reconoce) y revisar solo los logs (la app de ejemplo, como muchas, devuelve el error en la respuesta y no lo escribe en el log).

## D-096 – Más problemas conocidos de las apps
- Fecha: 2026-12-17
- Hito: M8 (pedido del usuario)
- Contexto: D-095 solo reconocía `mysql2` sin `allowPublicKeyRetrieval`. Hay otros errores frecuentes al llevar una app a hangar que hoy terminan en "el healthcheck falló" sin explicación.
- Decisión: `hints.ts` pasa a una lista de problemas (`KNOWN_ISSUES`, cada uno con patrón y ayuda) y suma: paquete `mysql` antiguo, `ECONNREFUSED ::1:3306`, MySQL detenido, `ENOTFOUND`, acceso denegado, base inexistente, `Cannot find module` (paquete o archivo), `ERR_REQUIRE_ESM` y `EADDRINUSE`. En el deploy de toda API, `deployWarnings` revisa el código (sin `node_modules`) y avisa sin bloquear si usa `mysql`, si lee variables de base que el `.env` no define (`DATABASE_URL`, `MYSQL_*`…) y no usa `DB_HOST`, si llama a `listen(<número>)` sin leer `PORT`, y si `engines.node` no se cumple con la versión del entorno (comparador de rangos propio, sin agregar dependencias; un rango que no entiende no avisa). Si la API no responde, `diagnosePort` mira con `pm2 jlist` y `ss -Hltnp` si el proceso está caído o escucha en otro puerto; lo usan el deploy y `doctor`.
- Alternativas descartadas: la librería `semver` (una dependencia más para un caso acotado), bloquear el deploy por estos avisos (la búsqueda en el código puede equivocarse) y revisar el puerto siempre (solo hace falta cuando la API no responde).

## D-097 – Prueba de integración del panel sin Tailscale
- Fecha: 2026-12-17
- Hito: Etapa 2 (P5)
- Contexto: el panel solo tenía pruebas unitarias; la prueba en un servidor estaba pendiente de Tailscale, que necesita la cuenta del usuario.
- Decisión: nueva prueba `p5-panel.test.ts` en la VM. Activa el módulo (instala Tailscale pero no lo conecta), crea usuarios con `hangar panel user add --password-stdin --json` y recorre la API con un script de Node dentro de la VM que hace de navegador (cookies, CSRF y TOTP propios). Simula un cliente de Tailscale con `X-Forwarded-For: 100.x`, porque panel-api confía solo en el proxy de 127.0.0.1. Al correrla aparecieron dos errores, ya corregidos: instalar desde el repo no copiaba `dist/panel` a `/opt/hangar/<versión>/panel`, y `hangar module` descartaba los avisos (stderr) de un instalador que terminaba bien, así que no se veía "Tailscale no está conectado".
- Alternativas descartadas: conectar Tailscale en la VM (necesita la cuenta del usuario) y usar Playwright contra el panel en la VM (el vhost solo existe con Tailscale; la interfaz ya se probó con `panel:demo`).

## D-098 – Acceso al panel por IP específicas, además de Tailscale
- Fecha: 2026-12-17
- Hito: Etapa 2 (pedido del usuario)
- Contexto: el plan (2.4) deja el panel solo detrás de Tailscale. El usuario pidió que Tailscale sea opcional y que se pueda entrar desde una IP específica, con el mismo login con contraseña y TOTP.
- Decisión: bloque opcional `panel` en `server.yml` con `access` (`tailscale` por defecto o `ip`), `domain` y `allow_ips`. En modo ip:
  - hangar emite el certificado del dominio como el de una app (`--cert-name hangar_panel`, con `_` para que no choque con ningún vhost);
  - el vhost escucha en 80 (ACME y redirección) y en 443 con `allow` por cada red y `deny all`;
  - panel-api recibe las mismas redes por `HANGAR_PANEL_NETWORKS` y deja de aceptar Tailscale. Las dos barreras siguen usando la misma lista.

  Se rechazan rangos más amplios que /16 (IPv4) o /32 (IPv6), un dominio usado por una app y entradas inválidas. panel-api no arranca con una red inválida. Cambiar de modo es editar `server.yml` y volver a correr `hangar module enable panel`. Al volver a Tailscale sin conectarlo, el vhost público se quita. No sube `schema_version`: el campo es opcional y nuevo antes de publicar la 1.0.0, así que ninguna versión anterior lo lee. Al probarlo apareció un error previo, ya corregido: el vhost de Tailscale usaba `http2 on`, que el Nginx 1.24 de Ubuntu 24.04 no conoce, y habría fallado en `nginx -t` al activarlo en un servidor real.
- Alternativas descartadas:
  - Escuchar en la IP pública sin dominio: no hay certificado público para una IP, y uno autofirmado acostumbra a aceptar advertencias.
  - Aceptar cualquier rango: `0.0.0.0/0` dejaría el panel abierto con solo el login de por medio.
  - Permitir Tailscale e IP a la vez: más combinaciones que probar y más superficie. Se puede agregar después como un tercer valor de `access` sin romper nada.

## D-099 – El instalador y apply conviven con lo que ya hay en el servidor
- Fecha: 2026-12-19
- Hito: M9 (pedido del usuario)
- Contexto: el usuario quiere instalar hangar en un servidor que ya tiene apps, sin elegir entre `--fresh` y `--adopt`. Pidió que hangar revise lo que hay, diga qué falta y nunca afecte lo ajeno (sitios de Nginx, bases de MySQL, apps con PM2 u otro programa), ni al instalar ni después. Si un nombre choca, hangar debe usar otro. Al revisar el código aparecieron varios puntos que sí tocaban lo ajeno:
  - `apply` usaba sin avisar una base que ya existía con el nombre del registro y les cambiaba la contraseña a usuarios `<base>_app`/`<base>_mig` que ya existían;
  - reemplazaba cualquier vhost que sirviera el dominio;
  - tomaba una carpeta `/srv/apps/<app>` ajena;
  - el instalador tomaba usuarios `apps`/`deploy` existentes (y mataba el PM2 de `apps`);
  - en `--fresh` cambiaba la zona horaria del sistema, hacía `apt upgrade`, reiniciaba MySQL y quitaba el sitio `default` de Nginx aunque fuera del usuario;
  - en los dos modos borraba usuarios de MySQL (anónimos y root remoto) y la base `test`;
  - el endurecimiento de SSH dejaba fuera a toda cuenta que no estuviera en `AllowUsers`, a root y a quien entrara con contraseña. Además, el archivo `99-hardening.conf` perdía contra `50-cloud-init.conf`, que en muchos VPS deja la contraseña encendida.
- Decisión:
  - **Instalador sin modos.** `install.sh` hace siempre lo seguro. `--fresh` y `--adopt` se aceptan como alias. Con hangar ya instalado, revisa y agrega lo que falte, y conserva `server.yml`.
    - No hace `apt upgrade` (de eso se encarga unattended-upgrades).
    - No cambia la zona horaria del sistema: el cron de hangar convierte sus horas a la del sistema. Con horario de verano puede quedar corrido una hora hasta que se vuelvan a escribir los archivos del sistema.
    - Un MySQL que ya estaba no se reconfigura, no se reinicia y no se le borran usuarios: solo se avisa. Uno que instala hangar se endurece como antes.
    - El servidor por defecto de Nginx se instala solo si no hay otro `default_server`. El `default` de Ubuntu se reemplaza solo si su md5 coincide con el que registra dpkg.
    - `conf.d/hangar.conf` omite `server_tokens` y `limit_req_status` si otro archivo ya los fija.
    - UFW deja abiertos los puertos públicos en uso, salvo MySQL, que avisa.
    - Si existen usuarios `apps` o `deploy` que no están en el grupo `hangar`, se detiene antes de cambiar nada. Lo mismo hace el módulo del panel con un usuario `panel` ajeno.
  - **SSH.** El archivo pasa a `01-hangar.conf`, para ganarle a cloud-init, y se borra el `99-hardening.conf` anterior.
    - Ya no usa `AllowUsers`.
    - Root queda en `prohibit-password` si tiene llaves y en `no` si no las tiene.
    - La contraseña se apaga solo si ninguna cuenta con shell entra solo con contraseña.
    - Lo que no se aplica sale como aviso, para correr el instalador de nuevo cuando ya se pueda.
  - **apply.** Una base que existe y no figura en `state.json`, un vhost ajeno que sirve el dominio o una carpeta `/srv/apps/<app>` ajena detienen `apply`.
    - La carpeta cuenta como ajena si no está en `state.json` y su dueño no es `apps`. El mensaje sugiere otro nombre.
    - `--takeover` permite usar la base, que queda `db_adopted` y nunca se borra, y reemplazar el vhost, que se guarda en `legacy/`. Es el camino de la migración de 1.8.
    - Usuarios MySQL ajenos con los nombres de hangar detienen `apply` siempre.
    - Para que un `apply` cortado no deje recursos propios como ajenos, la base y la unidad se anotan en `state.json` apenas se crean. `backup restore --all` también anota las bases que recrea.
  - **hangar new** elige una base libre (`<base>_2`…) si la de por defecto ya existe o la usa otra app, y lo informa. La app no lo nota, porque lee `DB_NAME` del `.env`.
- Alternativas descartadas:
  - Renombrar solo la base dentro de `apply` (sin escribirlo en el registro): el registro dejaría de ser la fuente de verdad y la recuperación desde la copia crearía otra base.
  - Renombrar automáticamente la app o los usuarios del sistema (`hangar-apps`…): el nombre de la app aparece en dominios, workflows y comandos, y `apps`/`deploy` están en los workflows de todos los repos. Detenerse con una sugerencia es más claro.
  - Mantener `AllowUsers` agregando las cuentas existentes: dejaría fuera a las que se creen después para otras apps.
  - Seguir usando la base existente sin `--takeover`: es como hangar terminaría usando y escribiendo la base de otra app que se llama igual.

## D-100 – Un solo hangar por servidor
- Fecha: 2026-12-19
- Hito: M9 (pedido del usuario)
- Contexto: el usuario preguntó qué pasa si instala un segundo hangar en el mismo VPS.
- Decisión: un servidor tiene un solo hangar, que maneja todas las apps y entornos. Correr el instalador otra vez, con otra versión o con otro `server.yml`, no crea una segunda instancia ni rompe la primera: revisa la instalación, agrega lo que falte y conserva `/etc/hangar/server.yml`. Un `--config` distinto se ignora con un aviso. Para actualizar está `self-update`.
- Alternativas descartadas: instancias separadas con prefijo, como `/etc/hangar-<n>`, `/srv/apps-<n>`, usuarios `apps-<n>` y `deploy-<n>`, su propio sudoers, su propio cron y su propio PM2. Habría que cambiar todas las rutas de la especificación, los workflows (el usuario `deploy` está en cada repo) y el panel. Además, dos hangar competirían por los puertos 80 y 443, por los certificados y por MySQL, y no aporta nada que un solo hangar con varios entornos no haga.

## D-101 – Todo lo de hangar lleva "hangar" en la ruta o en el nombre
- Fecha: 2026-12-19
- Hito: M9 (pedido del usuario)
- Contexto: el usuario pidió que todo lo que usa hangar quede en rutas propias, no genéricas, para distinguirlo de lo que ya hay en el servidor. Varias rutas y nombres eran genéricos:
  - las apps en `/srv/apps`;
  - el webroot de Certbot en `/var/www/acme`;
  - los usuarios `apps`, `deploy` y `panel`, con sus homes `/home/apps` y `/home/deploy` y el servicio `pm2-apps`;
  - los certificados en `/etc/letsencrypt/live/<vhost>`;
  - los logs de Nginx en `/var/log/nginx/<vhost>.access.log`.
- Decisión:
  - **Rutas:** las apps van en `/srv/hangar/apps/<app>/<entorno>/` y el webroot de Certbot en `/var/www/hangar/acme/`.
  - **Usuarios:** pasan a `hangar-apps`, `hangar-deploy` y `hangar-panel`. Sus homes son `/home/hangar-apps` y `/home/hangar-deploy`, y el servicio de PM2 es `pm2-hangar-apps`. Los workflows reutilizables se conectan como `hangar-deploy@<servidor>`.
  - **Certificados y logs:** `--cert-name hangar-<vhost>` (por ejemplo `/etc/letsencrypt/live/hangar-api-tienda-prod`) y logs de Nginx `hangar-<vhost>.access.log` y `.error.log`.
  - **Dónde se definen:** los nombres de usuario salen de `naming` (`APPS_USER`, `DEPLOY_USER`, `PANEL_SYSTEM_USER`) y de `installer/lib/common.sh`.
  - **Lo que no cambia:** las rutas que ya tenían el nombre (`/opt/hangar`, `/etc/hangar`, `/var/lib/hangar`, `/var/backups/hangar`, `hangar-<vhost>.conf`, `/etc/ssl/hangar`). Tampoco cambian el nombre del proceso PM2 (`<unidad>-<entorno>`), porque vive en el PM2 propio de `hangar-apps`, ni las bases de MySQL, porque las define el registro.
  - **Sin migración:** todavía no hay ninguna instalación real (la 1.0.0 no se publicó). Las VM de prueba se reinstalan desde cero.
- Alternativas descartadas:
  - Mantener los nombres y solo detectar choques (D-099): funciona, pero no cumple el pedido de que lo de hangar se reconozca a simple vista.
  - Homes de los usuarios bajo `/var/lib/hangar`: rompería la convención de Ubuntu, y nvm y PM2 esperan un `$HOME` normal.

## D-102 – hangar new pide otro nombre de base en vez de elegirlo solo
- Fecha: 2026-12-19
- Hito: M9 (pedido del usuario)
- Contexto: con D-099, `hangar new` cambiaba por su cuenta una base que ya existía por `<base>_2` y solo lo informaba. El usuario prefiere que avise y que el nombre lo elija él.
- Decisión:
  - `hangar new` se detiene si la base de un entorno ya existe en MySQL (o sus usuarios), si la usa otra app del registro o si la usa otro entorno de la misma app. El mensaje lista cada entorno con el motivo y una sugerencia libre: `--database prod=tienda_2`.
  - El asistente lo pregunta en el momento, con la sugerencia como valor por defecto, hasta que el nombre esté libre.
  - Nueva opción `--database <entorno>=<base>` para elegirla sin asistente. `--preview` y el panel muestran el mismo error.
  - Al probarlo se corrigió `--env`, que con un solo valor no se leía como lista.
- Alternativas descartadas: seguir eligiendo el nombre sin preguntar, como pedía D-099. Funciona, pero el usuario quiere decidir el nombre de sus bases.


## D-103 – Base de datos en el asistente "Nueva app" del panel
- Fecha: 2026-12-19
- Hito: M9
- Contexto: con D-102, `hangar new` se detiene si la base por defecto ya existe, y el asistente del panel no tenía cómo elegir otra.
- Decisión: el paso de entornos tiene una columna "Base de datos" (solo en API y proyectos), que muestra como ejemplo la base por defecto. Si se deja vacía, se usa esa base. El panel valida el nombre con la misma expresión que core y lo pasa como `--database <entorno>=<base>`. Si hay conflicto, la revisión vuelve al paso 1 y muestra el motivo y un nombre sugerido. El modo demo simula el conflicto con las bases de las apps de ejemplo.
- Alternativas descartadas: que el panel elija solo otro nombre (el usuario pidió que se le avise, D-102); un diálogo aparte después del error (sería un paso más para lo mismo).

## D-104 – Primera instalación real con `v1.0.0-rc.1` y la etiqueta `v1`
- Fecha: 2026-12-19
- Hito: M9
- Contexto: el usuario quiere instalar directamente en su VPS real y desplegar una app de prueba. Los workflows de las apps usan `@v1`, y `release.yml` solo mueve `v1` en las versiones finales; con una candidata, `v1` no existiría y el deploy fallaría. El asistente del instalador tampoco preguntaba el repo de hangar, y sin él `hangar ci setup` deja un repo de ejemplo en el workflow.
- Decisión: se publica `v1.0.0-rc.1` y la etiqueta `v1` se crea a mano en el mismo commit. Cuando salga `v1.0.0`, `release.yml` la mueve sola. El asistente del instalador pregunta el repo (`owner/nombre`, opcional) y lo guarda como `updates.source`.
- Alternativas descartadas: publicar `v1.0.0` sin terminar la checklist de M9 (se perdería la versión candidata); que `release.yml` mueva `v1` también con candidatas (con varias candidatas, los proyectos recibirían código sin terminar).

## D-105 – Root con contraseña, puertos UDP y un dry-run más claro (primer servidor real)
- Fecha: 2026-12-19
- Hito: M9
- Contexto: el primer `--dry-run` en un VPS real (Hostinger, Ubuntu 24.04) mostró tres huecos:
  - root entraba por SSH con contraseña y sin llaves, y hangar le iba a cerrar el acceso (`PermitRootLogin no`) sin avisar, cortando también scripts o deploys de otras apps que entren así;
  - el firewall solo dejaba abiertos los puertos TCP que escuchan en todas las interfaces: los UDP y los atados a una IP concreta se cortaban;
  - en dry-run no se veía el archivo de SSH, el cron salía con la zona UTC (todavía no existía `/etc/hangar/server.yml`) y terminaba diciendo "Instalación terminada".
- Decisión:
  - si root tiene contraseña, no tiene llaves y hoy `sshd` lo deja entrar con ella, se mantienen `PermitRootLogin yes` y el acceso con contraseña, con un aviso de cómo cerrarlo. Es la misma regla que ya había para las otras cuentas que dependen de la contraseña;
  - con hangar instalado por root como admin, root queda en `prohibit-password` (antes quedaba en `no`);
  - el firewall deja abiertos los puertos TCP y UDP que escuchan fuera de loopback, salvo MySQL, DHCP y mDNS;
  - el dry-run muestra el `01-hangar.conf` que escribiría, usa el `server.yml` que se va a instalar y termina con "Fin del dry-run: no se cambió nada.".
- Alternativas descartadas: cerrar igual el acceso de root con contraseña (es más seguro, pero corta el acceso de hoy sin que el usuario lo haya pedido, contra D-099); preguntar en medio de la instalación (rompe `--config`, que no hace preguntas).

## D-106 – El paquete trae su origen (`SOURCE`)
- Fecha: 2026-12-19
- Hito: M9
- Contexto: el instalador preguntaba el repo de hangar (D-104) solo para guardarlo en `updates.source`. Es un dato que el usuario no tiene por qué saber, y si copia hangar a otro repo tendría que escribirlo a mano.
- Decisión: `npm run package` escribe `SOURCE` (`github:<owner>/<repo>`) junto a `VERSION`, tomado de `GITHUB_REPOSITORY` en `release.yml` (o de `HANGAR_PACKAGE_SOURCE`). El instalador lo usa como `updates.source` y solo pregunta si el paquete no lo trae. `self-update` y `doctor` usan `updates.source` si está y, si no, el `SOURCE` de la versión activa. Una copia del repo publica paquetes que apuntan a la copia, sin editar nada.
- Alternativas descartadas: dejar la pregunta (D-104); escribir el repo en el código (se rompe al copiar el repo).

## D-107 – Workflows de deploy autocontenidos
- Fecha: 2026-12-19
- Hito: M9
- Contexto: los repos de las apps llamaban a los workflows reutilizables del repo de hangar (`uses: …/hangar/.github/workflows/deploy-*.yml@v1`). Con hangar privado, GitHub solo lo permite a repos del mismo dueño, y el usuario quiere que el repo de hangar sea público y sirva solo para instalar y actualizar hangar. Las apps pueden estar en otras cuentas.
- Decisión:
  - `hangar ci setup` entrega un workflow completo, armado desde `templates/ci/deploy-api.yml` o `deploy-static.yml`, con el servidor, la app, las ramas y los secrets escritos. Los ajustes quedan en `env:` al principio del archivo;
  - los workflows reutilizables salen de `.github/workflows/` y `release.yml` deja de mover `v1`;
  - el workflow manda `--workflow=<revisión>` a `ci-gate`, que lo guarda en `/var/lib/hangar/workflows.json` (archivo nuevo, para no cambiar el formato de `state.json`). Sin el parámetro se anota la revisión 1. `doctor` avisa las apps con una revisión menor que la actual;
  - los workflows cortos ya instalados siguen funcionando mientras exista la etiqueta `v1` en GitHub (ver la nota final).
- Alternativas descartadas: una acción publicada (`uses: hangar/action@v1`), porque sigue dependiendo del repo de hangar; mantener los reutilizables (no sirve con repos de otras cuentas si hangar es privado).
- Nota: la etiqueta `v1` del repo se puede borrar cuando ningún repo use el workflow corto. `doctor` muestra cuáles faltan.

## D-108 – Secretos del servidor desde la CLI y el panel
- Fecha: 2026-12-19
- Hito: M9
- Contexto: el usuario quiere cargar desde el panel el token de GitHub (para buscar versiones con el repo privado) y los secretos de las alertas. Hasta ahora había que crearlos a mano con `install` y un editor.
- Decisión: comando nuevo `hangar secret list | set | unset`, limitado a `github.token`, `smtp.password` y `telegram.token`. El valor entra por la entrada estándar (o se pide sin mostrarlo), se escribe con 600 y queda en `audit.log` sin el valor; `list` solo dice si están cargados. En el panel, página Servidor, solo admin y con código TOTP reciente; sudoers permite `secret list`, `secret set * --stdin` y `secret unset *`. Cambiar `github.token` borra la última consulta de versión, para que `doctor` vuelva a buscar.
- Alternativas descartadas: dejar cargar cualquier archivo de `/etc/hangar/secrets` (las llaves, `rclone.conf` y `backup.age.key` permiten leer copias de todo el servidor y no deben poder cambiarse desde la web); mostrar los valores (un panel expuesto los filtraría).

## D-109 – Actualizar hangar desde el panel
- Fecha: 2026-12-19
- Hito: M9
- Contexto: el usuario quiere que el aviso de versión nueva tenga un botón que la aplique. `self-update` reinicia el panel al terminar, así que no puede correr dentro del proceso del panel, y una actualización equivocada afecta a todo el servidor.
- Decisión:
  - el aviso sale de la consulta diaria de `doctor` (`system --json` trae `update`), sin ir a la red al abrir el panel;
  - el botón está en la página Servidor (solo admin): "Ver cambios" corre `self-update <v> --check`, y "Actualizar" pide escribir la versión y el código TOTP;
  - `self-update <v> --background` lanza la actualización con `systemd-run` en una unidad aparte, con el usuario del panel para la auditoría, y vuelve enseguida. La página consulta el estado hasta ver la versión nueva o un error en `audit.log`, y retoma el seguimiento si se recarga;
  - el panel solo instala versiones finales, más nuevas y de la misma mayor (lo revisan el cliente del panel y `hangar`); desde el panel, `self-update` solo acepta `--check` o `--background`. No hay rollback desde el panel;
  - `self-update` deja en `audit.log` también las descargas fallidas, para que el panel no espere en vano.
- Alternativas descartadas: correr `self-update` directo por sudo desde panel-api (se cortaría a sí misma al reiniciar el panel); actualizar solo, sin botón (el usuario quiere decidir cuándo); permitir candidatas y versiones mayores (necesitan leer la guía de migración y probar antes).

## D-110 – Llaves de deploy propias de cada app y conectar el repo desde el panel
- Fecha: 2026-12-20
- Hito: M9
- Contexto: el usuario pidió conectar el repo desde el panel. Las llaves de deploy eran dos para todo el servidor y la privada se mostraba una sola vez, en el instalador: para conectar un repo nuevo había que tenerla guardada en otro lado, y si se perdía, `ci rotate-keys` cortaba los deploys de todos los repos a la vez. Una llave filtrada desde un repo servía para desplegar cualquier app.
- Decisión: `hangar ci keys <app>` crea un par `standard` y `protected` propio de la app, con `--app=<app>` en el comando forzado de `authorized_keys`; `ci-gate` rechaza con código 4 cualquier otra app. Reemplazarlas pide `--yes` (en el panel, el nombre escrito y TOTP) y solo afecta a ese repo; `hangar remove` las borra; `ci rotate-keys` cambia solo las del servidor, que siguen sirviendo para todas las apps (nada que ya funciona se rompe). Los nombres de los secrets no cambian. La página **Conectar repo** del panel (admin) muestra en pasos lo de `ci setup`, genera las llaves y muestra las privadas una sola vez (no se guardan), y confirma con `workflows.json` cuándo llegó el último deploy desde GitHub. Al crear una app desde el panel se llega a esa página. Sudoers del panel: `ci setup * --json` y `ci keys * --yes --json`.
- Alternativas descartadas: guardar las privadas en el servidor para mostrarlas de nuevo (quedarían en el disco y cualquiera con root o un backup las tendría); que hangar cargue los secrets en GitHub con la API (el token necesitaría escribir en los secrets de los repos, mucho más poder que el de solo lectura); una sola llave por servidor mostrada desde el panel (sigue sin poder mostrarse porque no se guarda, y una filtración seguiría abriendo todas las apps).

## D-111 – `hangar report` y la página Estado del panel
- Fecha: 2026-12-20
- Hito: M9
- Contexto: el usuario pidió un comando simple y otro detallado para saber si todo funciona, verlos en el panel y copiarlos para compartirlos.
- Decisión: `hangar doctor` queda como la revisión corta. `hangar report` arma un informe de texto plano con versiones, recursos, la revisión de doctor (problemas primero), cada app con su repo, llaves, conexión con GitHub y entornos, el último backup y los errores de `audit.log` de 7 días; sin secretos ni valores de `.env`, y sale con 0. El texto se arma en core, así la terminal y el panel muestran lo mismo. La página **Estado** del panel (todos los roles, por `report --json`) muestra el veredicto, los problemas, el informe y botones para copiar. Para que mirar el estado no le quite información a la alerta, solo `doctor --alert` guarda los reinicios vistos de los procesos.
- Alternativas descartadas: `doctor --full` (mezcla una revisión que sale con 1 si hay problemas con un informe que debe salir siempre); que el panel llame a `doctor` (sale con 1 cuando hay problemas y el panel lo tomaría como error); armar el texto en el panel (el de la terminal y el del panel terminarían distintos).

## D-112 – Medidas de seguridad opcionales, desde la CLI y el panel
- Fecha: 2026-12-21
- Hito: M9
- Contexto: el usuario pidió que todas las medidas de seguridad que recomienda hangar sean opcionales, que se vean en el panel con la opción de activarlas o no, y que se explique qué hace cada una. Hasta ahora el instalador aplicaba SSH, firewall, fail2ban y actualizaciones automáticas sin preguntar, con su lógica en bash, y `doctor` avisaba para siempre de lo que no se había podido aplicar.
- Decisión:
  - seis medidas en `server.yml`, sección `security` (`ssh_keys_only`, `ssh_root_key_only`, `ssh_max_tries`, `firewall`, `fail2ban`, `auto_updates`), cada una `true`, `false` o sin valor (auto: lo recomendado sin dejar a nadie fuera, igual que antes);
  - la lógica pasa de `installer/lib/ssh.sh` y `firewall.sh` a `core/src/security.ts`, con las mismas reglas (D-099, D-105). El instalador la llama con `hangar internal security`; así la terminal, el panel y el instalador aplican lo mismo. `packages.sh` ya no fuerza fail2ban ni `20auto-upgrades`;
  - `hangar security list | set <medida> on|off|auto [--check] [--yes] | apply`. Un cambio que dejaría al admin sin poder entrar por SSH no se aplica nunca. Lo que puede afectar a alguien (cuentas que pierden el acceso, root que deja de entrar, puertos expuestos) se muestra antes y pide confirmar;
  - página **Seguridad** del panel: cada medida con qué hace, por qué se recomienda y lo que conviene saber, y un interruptor. Todos la ven; cambiar es de admin, con TOTP, y con el nombre del servidor escrito si hay avisos. Si el admin no tiene llave, la página explica cómo agregarla;
  - `doctor` muestra lo apagado a propósito como bien; `report` agrega la sección `== Seguridad ==`;
  - no sube `schema_version`: la sección es opcional y nueva antes de publicar la 1.0.0 (como `panel.access`, D-098).
- Alternativas descartadas: dejar la lógica en bash y repetirla en TypeScript para el panel (dos versiones de reglas que pueden dejar a alguien fuera terminarían distintas); permitir apagar la contraseña sin llave del admin con `--force` (es la única forma de quedar fuera del servidor y se arregla agregando la llave); guardar lo elegido fuera de `server.yml` (no pasaría por el repo infra ni por la recuperación del servidor).

## D-113 – Medidas de seguridad apagadas por defecto: hangar recomienda y el usuario activa
- Fecha: 2026-12-21
- Hito: M9
- Contexto: con D-112, sin elegir nada (auto) hangar seguía activando lo recomendado: firewall, fail2ban, actualizaciones y, si se podía, SSH endurecido. El usuario pidió que por defecto venga todo desactivado, que hangar recomiende activarlo y que todo se pueda hacer por comandos.
- Decisión:
  - sin elegir (sin la clave en `security`), hangar no toca la medida: queda como la tenga el servidor. Si no está activa, se recomienda (`recommended` en `security list`) con el comando que la activa (`command`). Desaparece el valor `auto`: `hangar security set <medida> on|off`;
  - el instalador ya no instala fail2ban ni unattended-upgrades (instalar fail2ban lo enciende solo). Activarlos con `security set` instala el paquete si falta. ufw se sigue instalando porque instalarlo no lo enciende;
  - hangar no apaga lo que el servidor ya traía activo (Ubuntu suele traer las actualizaciones automáticas): "por defecto desactivado" es que hangar no activa nada, no que apague lo del sistema;
  - un servidor instalado con una versión anterior conserva lo que ya tenía: las líneas del `01-hangar.conf` anterior se mantienen en lo no elegido, y el firewall, fail2ban y las actualizaciones no se tocan. Así, actualizar no baja la seguridad ni corta nada;
  - `server.ssh_port` distinto de 22 se sigue escribiendo en `01-hangar.conf`, porque se eligió en `server.yml`;
  - `doctor`: una medida activada que no funciona es error; las recomendadas sin activar, un solo aviso (`seguridad: se recomienda activar …`); las apagadas a propósito, nada. Por eso, tras instalar, `doctor` termina con "Todo funciona, con avisos que revisar." hasta que se activen o se apaguen a propósito;
  - el panel muestra en cada medida la etiqueta "Recomendada" y el comando para copiar, y quita "Volver a lo recomendado".
- Alternativas descartadas: apagar activamente lo que el sistema trae (bajaría la seguridad de un servidor sin que nadie lo pida); mantener `auto` como tercer valor (con todo apagado por defecto, sería igual a no elegir); dejar fuera de `doctor` las recomendaciones (el usuario pidió que se recomienden, y `doctor` es lo que se corre para revisar el servidor).

## D-114 – Usuarios del panel desde la web
- Fecha: 2026-12-21
- Hito: M9
- Contexto: el usuario pidió ver en el panel la lista de usuarios y poder agregar nuevos. Hasta ahora solo se hacía con `sudo hangar panel user` en el servidor, y la regla era que el secreto TOTP nunca pasaba por la web.
- Decisión:
  - página **Usuarios**, solo admin, con la lista (rol, 2FA estrenado o no, último ingreso, bloqueo) y las acciones agregar, cambiar rol, contraseña nueva, 2FA nuevo y quitar. Todo lo que cambia pide TOTP reciente; quitar pide además escribir el nombre;
  - el secreto TOTP de un usuario nuevo (o de un 2FA nuevo) se entrega por la web una sola vez, como QR y como texto, solo al admin que lo creó, igual que la terminal se lo muestra a root. El login sigue sin entregarlo nunca: quien solo sabe la contraseña no puede inscribir su propio 2FA;
  - nadie cambia su propio rol ni su 2FA ni se quita a sí mismo desde la web, y siempre queda al menos un admin. Así, una sesión robada no puede cambiar el 2FA de su víctima ni dejar el panel sin admin; la recuperación sigue en `sudo hangar panel user`;
  - la lógica vive en `core/src/panel/users.ts`. panel-api la usa con la base del panel, que ya es suya, sin sudo ni comandos nuevos en sudoers. Los cambios quedan en los eventos de acceso (página Accesos), no en `audit.log`, porque panel-api no escribe ahí;
  - la contraseña la escribe o la genera el admin (20 caracteres, en el navegador) y se valida igual que en la CLI.
- Alternativas descartadas: que cada usuario inscriba su 2FA en el primer ingreso (con solo la contraseña alguien podría inscribir el suyo); pasar por `sudo hangar panel user add` (agrega reglas de sudoers con contraseñas y argumentos libres, y panel-api ya maneja la base); dejar que un admin cambie su propio 2FA desde la web (una sesión robada bastaría para quedarse con la cuenta).

## D-115 – Las IP del servidor dentro del servicio del panel
- Fecha: 2026-12-21
- Hito: M9
- Contexto: en el VPS del usuario, crear una app desde el panel falló con "uv_interface_addresses returned Unknown system error 97". El servicio `hangar-panel` tiene `RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6`; el hangar que el panel llama por sudo hereda ese filtro, y Node necesita netlink para leer las interfaces. Pasa al revisar el DNS de un dominio nuevo y al armar `<SERVIDOR>_HOST` en Conectar repo, si `server.public_ip` no está en `server.yml`. Las pruebas no lo vieron porque llamaban a hangar por sudo fuera del servicio.
- Decisión: `localAddresses` lee las IP de `/proc/net/fib_trie` y `/proc/net/if_inet6` si Node no puede (sin cambiar nada del servicio, así basta con actualizar hangar), y el servicio del panel permite `AF_NETLINK` desde la próxima vez que se active el módulo. Mientras tanto, `server.public_ip` en `server.yml` lo evita.
- Alternativas descartadas: quitar `RestrictAddressFamilies` (perder una restricción para leer una lista de IP); exigir `server.public_ip` (rompe configuraciones que funcionaban desde la terminal).

## D-116 – Asistente del workflow y sección `ci:` del registro
- Fecha: 2026-12-21
- Hito: M9
- Contexto: el usuario conectó un proyecto Vite y el workflow salió con `HANGAR_OUTPUT: www`. Pidió que el deploy.yml no se arme "así nada más", sino con una secuencia de pasos que pregunte la rama, la carpeta resultante y lo que haga falta según el tipo. Hasta ahora esos valores estaban fijos en la plantilla y se editaban a mano en el repo, y regenerar el archivo los perdía.
- Decisión:
  - sección opcional `ci:` en el registro, en la app o en cada componente: `build`, `build_command`, `output`, `working_directory` (webs) y `working_directory`, `test_command` (APIs). `ci setup` arma el `env:` del workflow con esos valores, entre comillas de JSON. Es un campo opcional nuevo antes de la 1.0.0 final: sin cambio de `schema_version` (como D-098). La revisión del workflow no sube: los archivos ya entregados hacen lo mismo;
  - `hangar ci config <unidad>` muestra y cambia esos valores, la rama de cada entorno (en la capa más específica de la unidad) y la versión de Node de una web. Valida carpetas (relativas, sin `..`) y comandos (una línea, sin `${{`, para que GitHub no los lea como expresión). No necesita `apply`;
  - en el panel, el paso 4 de Conectar repo es un asistente de tres pasos (Ramas, Proyecto o Pruebas, Revisar) que muestra el comando equivalente. Hasta que se responde, no muestra el archivo; después lo muestra con un botón "Cambiar respuestas". El panel manda las respuestas en JSON por la entrada estándar (`ci config * --stdin --json` en sudoers). Cambiar una rama pide el código TOTP, porque cambia qué código llega a ese entorno;
  - en una API no se cambia Node desde el asistente: es también la versión con que corre en el servidor.
- Alternativas descartadas: armar el YAML solo en el navegador (las respuestas se perderían y la terminal no tendría lo mismo); detectar el framework leyendo el repo (el servidor no tiene acceso al repo privado); una opción de sudoers por campo (más reglas con argumentos libres que una sola entrada con JSON validado por hangar).


## D-117 – Carpetas que se conservan entre releases (`shared_dirs`)
- Fecha: 2026-12-21
- Hito: M9
- Contexto: el usuario migra una API (Mi Club) que guarda archivos subidos en `uploads/` y `private_uploads/` dentro de su carpeta. Cada deploy de hangar es una release nueva: esos archivos se perderían en el primer deploy.
- Decisión: campo opcional `shared_dirs` (lista de rutas relativas) en APIs, en la app o en el componente, sin cambio de `schema_version` (campo opcional nuevo antes de la 1.0.0 final, como D-098). `apply` crea `shared/<carpeta>` (hangar-apps, 750); cada release enlaza `<release>/<carpeta>` → `../../shared/<carpeta>` (con más `../` si la ruta tiene subcarpetas) antes de `npm ci` y de las migraciones. Si el paquete trae la carpeta, se reemplaza por el enlace, con un aviso si tenía archivos. No se permiten los nombres que hangar ya maneja (`logs`, `node_modules`, `.env`, `.env.migrate`, `.hangar-node`) ni una carpeta dentro de otra. El backup diario guarda `daily/<fecha>.files.tar.gz` (y `weekly/` los domingos), con la misma retención que el dump; la copia externa ya sube `daily/`. `db clone`, `env add --copy-data` y `db restore` no copian ni devuelven archivos y lo avisan (`files_note`).
- Alternativas descartadas: en webs (se sirven tal como vienen en cada release); copiar los archivos al clonar datos (pueden ser datos personales y pesar mucho); un respaldo cifrado aparte (el dump de la base tampoco va cifrado en el servidor; el remoto ya es `crypt`).

## D-118 – `api_paths`: rutas que van a la API sin quitarles el prefijo
- Fecha: 2026-12-21
- Hito: M9
- Contexto: con `routing: same-domain`, la API se monta en un prefijo que se le quita (`/api/x` → `/x`). Mi Club ya responde en `/api/v1`, `/uploads` y `/socket.io` con las rutas completas, y cambiar su código no es una opción.
- Decisión: campo opcional de proyecto `api_paths` (lista), solo con una API y sin `api_path` ni `path` en la API. Cada ruta lleva `location = <ruta>` y `location ^~ <ruta>/` con `proxy_pass` sin barra final (la ruta llega tal cual); `/uploads-viejo` no cae en `/uploads`. Las `nginx.locations` de la API pasan a ser rutas del dominio y tienen que caer dentro de alguna de `api_paths` (si no, error). `${api.url}` es la raíz del dominio de la web. Una API pausada responde 503 en esas rutas.
- Alternativas descartadas: una opción `strip_prefix: false` con un solo prefijo (no cubre tres rutas sueltas); varias APIs con `api_paths` (habría que decir qué ruta va a cuál; para eso está `path`).

## D-119 – `redirect_except`: rutas que el dominio viejo sigue sirviendo
- Fecha: 2026-12-21
- Hito: M9
- Contexto: Mi Club cambia de dominio y el viejo queda como alias que redirige. La app instalada como PWA y los clientes de Socket.IO no siguen bien un 301 (un POST se convierte en GET, el service worker queda atado al dominio viejo).
- Decisión: campo de entorno `redirect_except` (en proyectos, mapa por componente como `aliases`). Con alias que redirigen, el server de los alias deja de ser un `return 301` y lleva las locations del dominio principal que corresponden a cada ruta (las exactas, las de la misma ruta y las que están dentro), o la que la contiene, y termina en `location / { return 301 … }`. No copia locations con expresiones regulares, para que ninguna le gane a la redirección. Sin alias que redirigen, avisa y no hace nada.
- Alternativas descartadas: `redirect_aliases: false` (sirve todo el sitio dos veces y los buscadores ven contenido duplicado); un snippet `nginx.extra` (no llega al server de los alias y obliga a repetir lo que hangar ya arma).

## D-120 – Valores por defecto de una web: PWA y archivos ocultos
- Fecha: 2026-12-21
- Hito: M9
- Contexto: la propuesta de Mi Club pedía cabeceras para su PWA y bloquear archivos ocultos. Son cosas que cualquier web estática necesita.
- Decisión: para todas las webs estáticas, `no-cache` en `/sw.js`, `/ngsw-worker.js`, `/ngsw.json` y `/manifest.webmanifest` (como ya pasaba con `index.html` y el `config.json`); `.mjs` como `application/javascript` y `.webmanifest` como `application/manifest+json`, con `types {}` en su location (algunas versiones del `mime.types` de Nginx no los traen, y un `types` global repetiría extensiones); y `location ~ /\.(?!well-known/) { return 404; }` como primera regex. No es configurable: no hay razón para servir `.git`, y un service worker en caché rompe las actualizaciones.
- Alternativas descartadas: dejarlo para `nginx.extra` (cada app lo tendría que saber); responder 403 a los archivos ocultos (confirma que existen).

## D-121 – Takeover cuando el certificado no cubre un alias nuevo
- Fecha: 2026-12-21
- Hito: M9
- Contexto: al pasar una app a hangar con un alias que el certificado actual no cubre, `apply --takeover` se detenía y pedía correr certbot a mano con el vhost anterior. El sitio anterior es de otra herramienta: hangar no lo puede usar para el desafío de Let's Encrypt.
- Decisión: si hay un certificado en `/etc/letsencrypt/live` que cubre el dominio principal, hangar toma el sitio con ese certificado (su vhost ya incluye `acme.conf` en el puerto 80), pide el certificado completo y deja el vhost final. El dominio principal no se corta; solo el alias puede mostrar unos segundos un aviso de certificado. Si certbot falla, el sitio queda en hangar con el certificado anterior y el error lo explica. Sin ningún certificado del dominio principal, se detiene como antes, sin tocar nada.
- Alternativas descartadas: `certbot --nginx` sobre el sitio anterior (cambia un archivo que no es de hangar); emitir con DNS-01 (necesita credenciales del proveedor de DNS).

## D-122 – La actualización renueva el panel
- Fecha: 2026-12-21
- Hito: M9
- Contexto: `install.sh --upgrade` no tocaba la regla de sudoers ni el servicio del panel. En el VPS del usuario, después de actualizar, el panel pedía comandos que su sudoers viejo no permitía hasta correr `hangar module enable panel` a mano.
- Decisión: al actualizar, si el servicio del panel existe y la versión se activa, el instalador corre `hangar module enable panel` (idempotente): renueva sudoers y servicio y reinicia panel-api, que si no seguiría con el código anterior. No toca las apps. Si falla, la actualización sigue y queda un aviso con el comando.
- Alternativas descartadas: copiar solo el sudoers desde `install.sh` (duplicaría la lógica del módulo, y el panel seguiría con el código viejo).

## D-123 – Espera creciente entre reinicios de PM2
- Fecha: 2026-12-24
- Hito: M9
- Contexto: en el VPS del usuario, una actualización automática de `libc6` reinició MySQL y PM2 a la vez. MySQL tardó 45 segundos y Mi Club se cayó al arrancar 19 veces hasta que volvió. Con los valores por defecto de PM2, una app que se cae en menos de un segundo agota 16 reintentos y queda detenida (`errored`) aunque MySQL vuelva.
- Decisión: `exp_backoff_restart_delay: 100` en el ecosystem de todas las APIs: espera 0,1 s, ×1,5 en cada caída, con tope de 15 s. PM2 solo cuenta como inestables las caídas de los primeros 16 segundos, y con estas esperas caben unas 11 (menos que 16), así que sigue intentando. No es configurable. Cada API lo toma en su próximo deploy, `restart` o `apply`; actualizar hangar no reinicia nada.
- Alternativas descartadas: subir `max_restarts` (reinicia sin pausa y llena los logs); `After=mysql.service` en el servicio de PM2 (detendría también las apps que no usan MySQL mientras MySQL se reinicia); un `restart_delay` fijo (retrasa todos los reinicios, también el primero).

## D-124 – Eliminar respaldos y releases a mano
- Fecha: 2026-12-24
- Hito: M9
- Contexto: el usuario pidió un botón para eliminar respaldos, y después lo mismo para releases, con confirmación por código.
- Decisión: `hangar backup delete <ref> <tipo> <archivo>` (`daily`, `weekly`, `snapshot`, `env`) y `hangar release delete <ref> <release>`, con su lógica en `core/delete.ts`. En el panel son de admin, piden TOTP reciente (vale 5 minutos, como las demás acciones) y, en un entorno protegido, el nombre de la app. Toman el candado del entorno. La release activa se rechaza siempre. Al borrar el diario más nuevo, `backups.json` pasa al anterior o queda sin ninguno, para que doctor avise. La copia externa es un espejo: pierde el archivo en el siguiente `backup run`, salvo que la carpeta local haya quedado vacía. El panel avisa de eso y de si es el único respaldo de la base.
- También: `db restore` y `db clone` hacia un entorno protegido aceptan `--confirm <app>` sin `--yes`, como dice la especificación 11; el panel ya lo mandaba así y fallaba.
- Alternativas descartadas: impedir borrar el último respaldo (es decisión del usuario; se avisa); una papelera (no libera espacio, que es la razón habitual para borrar); borrar de inmediato en la copia externa (necesita red y puede dejar el borrado a medias).

## D-125 – Buscar versiones nuevas a pedido
- Fecha: 2026-12-24
- Hito: M9
- Contexto: doctor consulta las versiones una vez al día y guarda el resultado. El usuario publicó la 1.0.0 después de la consulta del día, y el panel siguió diciendo "al día". También lo decía cuando la consulta fallaba (repo privado sin token).
- Decisión: `hangar version --refresh` consulta siempre y guarda el resultado en `doctor.json`; el botón **Buscar ahora** de Servidor (admin, sin TOTP porque no cambia nada) lo llama. Un fallo queda en `version_error` sin borrar la última consulta buena, y el panel lo muestra. La búsqueda automática sigue siendo diaria, por decisión del usuario: con el botón basta.
- Alternativas descartadas: consultar más seguido (el usuario no lo quiso); consultar al abrir la página (la haría lenta y gastaría el límite de GitHub sin token).

## D-126 – Formato de la salida de status_command
- Fecha: 2026-12-24
- Hito: M9
- Contexto: con `tool: command` y `status_command`, el panel mostraba la salida completa como un párrafo dentro de "Pendientes".
- Decisión: si la salida trae `Pendientes: N` y `Aplicadas: N` con N líneas `- nombre (fecha)` cada una, se convierte en listas. Si no cuadra, se muestra como texto con sus saltos de línea. Las listas son para mostrar: con `auto: false` el deploy sigue esperando siempre, y con `auto: true` el comando corre siempre.
- Alternativas descartadas: exigir JSON (obligaría a cambiar las apps y se lee mal en la terminal); reconocer la salida de cada herramienta (cambia entre versiones).

## D-127 – self-update renueva los permisos del panel
- Fecha: 2026-12-24
- Hito: M9
- Contexto: D-122 renueva el panel en `install.sh --upgrade`, pero `self-update` lo llama con `--no-activate`, que salta ese paso. En el VPS del usuario el botón Buscar ahora falló con "hangar falló": sudo rechazaba el comando.
- Decisión: `regenerateAll` reescribe `/etc/sudoers.d/hangar-panel` si ya existe, con visudo antes. Lo corre el binario nuevo en `upgrade-apply`, así que también arregla las actualizaciones que lanza una versión anterior, y cada versión deja su propia regla al volver atrás. El rechazo de sudo se muestra con el comando que lo arregla.
- Alternativas descartadas: correr `module enable panel` al final de self-update (pide certificados y toca Nginx, y no arregla las actualizaciones lanzadas por versiones viejas). La unidad de systemd no se renueva por este camino: si una versión la cambia, tiene que agregarse aquí.
