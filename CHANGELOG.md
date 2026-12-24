# Cambios de Hangar

Formato: una sección por versión, de la más nueva a la más antigua. `hangar self-update --check`
muestra las secciones entre la versión activa y la nueva.

## 1.0.3 – 2026-12-24

- Corregido: `hangar self-update` no renovaba los permisos del panel, y los botones nuevos (Buscar
  ahora, eliminar respaldos y releases) fallaban con "hangar falló" hasta correr
  `hangar module enable panel` (D-127).
- Si al panel le falta un permiso, ahora lo dice y muestra el comando que lo arregla.

## 1.0.2 – 2026-12-24

- Migraciones del panel con `status_command`: las pendientes y las aplicadas salen en sus listas si el
  comando imprime el formato del manual (sección 13); si no, su texto se ve con saltos de línea (D-126).

## 1.0.1 – 2026-12-24

- Botón **Buscar ahora** en Servidor: consulta en el momento si hay una versión nueva, sin esperar la
  búsqueda diaria. Por comando: `hangar version --refresh` (D-125).
- Servidor muestra cuándo fue la última búsqueda y, si falló, el motivo, en vez de decir que hangar
  está al día.

## 1.0.0 – 2026-12-24

- Eliminar respaldos y releases guardadas desde el panel (admin, con código TOTP; en prod, también el
  nombre de la app) o con `hangar backup delete` y `hangar release delete`. La release activa nunca
  se borra (D-124).
- PM2 espera cada vez más entre reinicios de una app que se cae al arrancar, hasta 15 segundos. Si
  MySQL tarda en volver, la app ya no se queda detenida. Se aplica a cada API en su próximo deploy,
  `restart` o `apply` (D-123).
- Corrige restaurar y copiar datos hacia un entorno protegido desde el panel: fallaba pidiendo
  `--yes` aunque se hubiera escrito el nombre de la app.
- La pestaña Migraciones explica que, con un comando propio, hangar no ve cuáles se aplicaron.
- `shared_dirs` en APIs: carpetas que se conservan entre deploys (los archivos que sube la app).
  Viven en `shared/`, cada release las enlaza antes de instalar y migrar, y entran en el backup
  diario (D-117).
- `api_paths` en proyectos same-domain: rutas que van a la API sin quitarles el prefijo, para APIs
  que ya esperan `/api/v1`, `/uploads` o `/socket.io` (D-118).
- `redirect_except`: rutas que un dominio viejo (alias) sigue sirviendo mientras lo demás redirige
  al nuevo (D-119).
- Las webs no guardan en caché el service worker ni el manifiesto de una PWA, sirven `.mjs` y
  `.webmanifest` con su tipo, y nunca sirven archivos ocultos como `.git` o `.env` (D-120).
- `apply --takeover` ya no se detiene cuando el certificado actual no cubre un alias nuevo: toma el
  sitio con el certificado del dominio principal y pide uno completo (D-121).
- `install.sh --upgrade` renueva la regla de sudoers y el servicio del panel, y lo reinicia con la
  versión nueva; ya no hace falta `hangar module enable panel` después de actualizar (D-122).
- El workflow de Conectar repo se arma con un asistente: pregunta la rama de cada entorno y cómo
  se compila la app (Vite, Angular, Ionic, Create React App u otro; carpeta resultante, comando de
  build, carpeta del package.json y versión de Node; en APIs, el comando de pruebas). Las respuestas
  quedan en la sección `ci:` del registro, así que regenerar el archivo no las pierde. Por comando:
  `hangar ci config` (D-116).
- Corrige el error "uv_interface_addresses returned Unknown system error 97" al crear una app o
  conectar un repo desde el panel, cuando `server.public_ip` no está en `server.yml` (D-115).
- Página **Usuarios** en el panel (admin): la lista de usuarios y agregar, cambiar el rol, dar una
  contraseña o un 2FA nuevos y quitar, con tu código TOTP. El QR del usuario nuevo se muestra una
  sola vez. Tu propio usuario y el último admin se cambian desde el servidor (D-114).
- Las medidas de seguridad son opcionales: entrar por SSH solo con llave, root sin contraseña,
  límite de intentos de SSH, firewall, fail2ban y actualizaciones automáticas. Se ven y se cambian
  en la página **Seguridad** del panel o con `hangar security`, que explica qué hace cada una,
  muestra a quién afecta antes de cambiarla y nunca deja al admin sin poder entrar. hangar no
  activa ninguna si no se lo pides: el instalador deja el servidor como estaba y recomienda las que
  faltan, cada una con su comando (`sudo hangar security set <medida> on`). `doctor` las recomienda
  y no avisa de lo que apagaste a propósito (D-112, D-113).
- Conectar el repo de una app desde el panel (**Conectar repo**): los cuatro pasos con todo listo
  para copiar y la confirmación del primer deploy. Cada app tiene sus propias llaves de deploy
  (`hangar ci keys <app>`), que solo sirven para desplegar esa app: cambiarlas no toca los otros
  repos (D-110).
- `hangar report` y la página **Estado** del panel: un informe completo del servidor para revisar
  o compartir, sin secretos, con botones para copiarlo. `hangar doctor` sigue siendo la revisión
  corta (D-111).
- El panel avisa cuando hay una versión nueva de hangar y la instala con un botón, en la página
  Servidor: muestra los cambios, pide la versión escrita y el código TOTP, y sigue el avance. Solo
  versiones finales de la misma mayor (D-109). También avisa las apps con un workflow antiguo.
- `hangar secret list|set|unset` y la página Servidor del panel cargan `github.token`,
  `smtp.password` y `telegram.token` sin mostrarlos (D-108).
- Los workflows de deploy son autocontenidos: `hangar ci setup` entrega el archivo completo para el
  repo de la app, sin `uses:` al repo de hangar, que sirve solo para instalar y actualizar hangar.
  Las apps pueden estar en cualquier cuenta u organización de GitHub. `doctor` avisa las apps que
  despliegan con un workflow antiguo, que sigue funcionando (D-107).
- El paquete trae su origen (`SOURCE`): el instalador ya no pregunta el repo de hangar y
  `self-update` sabe de dónde actualizar aunque `server.yml` no lo diga (D-106).
- Todo lo de hangar se reconoce por su nombre: las apps en `/srv/hangar/apps`, el webroot de
  Certbot en `/var/www/hangar/acme`, los usuarios `hangar-apps`, `hangar-deploy` y `hangar-panel`,
  los certificados `hangar-<vhost>` y los logs de Nginx `hangar-<vhost>.*.log` (D-101). Los
  workflows se conectan como `hangar-deploy`.
- El instalador ya no pide modo: `install.sh` sirve igual en un servidor vacío o con otras apps
  y nunca toca lo que no creó: sitios de Nginx, bases y usuarios de MySQL, la zona horaria, otros
  usuarios de SSH y puertos en uso. `--fresh` y `--adopt` se siguen aceptando.
  `apply` se detiene ante una base, un sitio o una carpeta que ya existían fuera de hangar.
  `--takeover` los usa al pasar una app a hangar. `hangar new` avisa si la base ya existe y pide
  otro nombre (`--database <entorno>=<base>`, D-102). SSH ya no limita qué cuentas entran y su configuración gana a la de cloud-init (D-099).
- Instalador probado en una VM con Ubuntu 24.04 mínimo: instala `libatomic1`, espera el candado de apt
  y `pm2-apps` queda activo desde la primera instalación sin reiniciar.
- Los deploys desde GitHub y `sudo hangar` desde el home del administrador ya pueden correr
  migraciones: los comandos que se lanzan como `apps` parten de un directorio accesible. Los errores
  de un comando que no arranca dicen por qué. La guía explica cómo conectar `mysql2` a MySQL 8.
- Recuperación de un servidor: `infra.repo` acepta cualquier servidor git (no solo GitHub), y
  hangar regenera `infra-push.key.pub` si no corresponde a la llave privada restaurada.
- `doctor` consulta el healthcheck de cada API. Los problemas conocidos (como `mysql2` con MySQL 8
  sin `allowPublicKeyRetrieval`) se avisan en el deploy y en `doctor`, con la forma de arreglarlos.
  También reconoce el paquete `mysql` antiguo, variables de base con otros nombres, `localhost`
  resuelto como `::1`, puertos fijos u ocupados, paquetes en `devDependencies` y `engines.node`.
- El panel puede usarse sin Tailscale: con `panel.access: ip` en `server.yml` tiene su propio dominio
  y solo responde a las IP de `panel.allow_ips`. Tailscale sigue siendo el modo por defecto. El vhost
  de Tailscale ya funciona con el Nginx 1.24 de Ubuntu 24.04.
- `hangar module enable` muestra los avisos del instalador del módulo (por ejemplo, que Tailscale
  todavía no está conectado). Instalar desde el repo incluye el panel.
- Primera versión de la Etapa 1: instalador, registro de apps, `apply`, deploy con `ci-gate`,
  migraciones, Nginx avanzado y workflows reutilizables.
- Operación: backups diarios con copia externa cifrada, `doctor --alert` por email y Telegram,
  `status`, `logs`, `cleanup`, `module`, `config push|restore`, `backup restore --all`,
  `self-update` con `--check` y `--rollback`, y migraciones de configuración.
- `hangar new` (asistente que crea el registro de una app) y `hangar edit` (edita, valida y aplica).
- Documentación: `README.md`, guía de uso (`docs/uso.md`) y pruebas en un VPS (`docs/pruebas-vps.md`).
- Comandos de lectura `deploys`, `system`, `audit` y `backup list`, con `--json`.
- Vista previa del panel (Etapa 2, solo lectura): módulo opcional `panel` (Tailscale, usuario `panel`,
  sudoers y vhost privado), `hangar panel user` con 2FA, y el panel en `/opt/hangar/<versión>/panel/`.
  Viene apagado y no cambia nada si no se activa.
- Acciones en el panel (rol operador): reiniciar, pausar, reanudar, volver a una release, promover,
  migrar, backup inmediato y reset de bases no protegidas, con confirmación, código TOTP para
  promover a un entorno protegido, y tema claro u oscuro.
- Administración en el panel (rol admin, con código TOTP): asistente de nueva app con revisión de
  DNS y vista previa, edición del registro con diff, variables de solo escritura, restaurar y
  copiar bases, y crear o quitar entornos y apps. Nuevo diseño del panel.
- Pruebas de seguridad del panel. Todo intento rechazado queda en Accesos (con filtro Rechazos). Hay
  una segunda barrera de red en panel-api: solo responde a Tailscale y al propio servidor. La sesión,
  CSRF y el rol se revisan antes de leer el cuerpo, y un campo de más o de otro tipo se rechaza.
- Rediseño del panel, "consola grafito": tema oscuro por defecto (el claro sigue disponible), Inicio
  con el estado como titular, franja del servidor, incidentes con sus acciones y una matriz app ×
  entorno. El estado se lee por la forma (círculo, triángulo, rombo, círculo vacío) además del
  color, cada panel de acciones muestra el comando `hangar` exacto, "Reiniciar base" va aparte en
  una zona peligrosa y hay atajos de teclado (`/` busca; `g` y luego `i`, `a`, `b` o `u` navega).
  Sin fondos decorativos ni animaciones permanentes.
- `hangar new --type project` y el asistente del panel crean proyectos web + API de una vez
  (`--web-repo`, `--routing same-domain`, `--env prod=tienda.cl,api.tienda.cl:main`).
- Panel para celular: barra de navegación inferior, tablas como tarjetas, confirmaciones como hoja
  inferior y logs a lo alto de la pantalla. En el celular se ve todo y se opera (nivel 2); la
  administración (nivel 3) queda para el computador.
- Backups del panel: botón Restaurar que abre la base de datos del entorno con el respaldo marcado.
- Un componente no puede llamarse como un campo de entorno (`vars`, `migrations`, `database`…) ni
  `deploys` o `logs`: chocaba con el registro o con las rutas del panel.
- `hangar new --preview`, `hangar edit --print | --stdin` y `hangar vars set --stdin`, para usar
  sin terminal.
