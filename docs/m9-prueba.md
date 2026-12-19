# M9: prueba de la versión 1.0.0 en un VPS de prueba

Pasos para publicar la versión 1.0.0 y comprobarla de punta a punta con GitHub real, antes de instalarla en tu servidor de verdad. La checklist es la de `docs/guia-construccion.md` ("Checklist de pruebas antes de instalar en el VPS"); aquí está cómo correr cada punto.

La prueba se hace con una versión publicada, no con el código local: primero se publica `v1.0.0-rc.1` y se prueba esa. Si todo queda en verde, se publica `v1.0.0` y el VPS de prueba se actualiza a ella con `self-update`, que también queda probado.

En los ejemplos: `mi-org` es tu cuenta u organización de GitHub, `prueba` es el nombre del servidor de prueba y `prueba.tudominio.cl` el subdominio de prueba.

## 0. Antes de empezar

Lo que tienes que tener o crear tú:

- [ ] **VPS de prueba** desechable: Ubuntu 24.04, IP pública, 2 CPU, 2–4 GB de RAM, tu llave SSH. No uses tu servidor real.
- [ ] **Un segundo VPS** igual, solo para la prueba de recuperación (paso 6). Puede crearse en ese momento y borrarse al terminar.
- [ ] **DNS de prueba:** un registro `A` comodín `*.prueba.tudominio.cl` apuntando a la IP del VPS de prueba. Así cada entorno tiene su dominio y su certificado real de Let's Encrypt.
- [ ] **GitHub:** la organización o cuenta, y la CLI `gh` autenticada en tu PC.
- [ ] **Canal de alertas:** un bot de Telegram (token y `chat_id`) o una cuenta SMTP.
- [ ] **Copia externa:** un remoto de rclone (Backblaze B2, Google Drive, otro servidor por SFTP…). Lo ideal es un remoto `crypt` encima.

Recomendado: corre antes las pruebas de integración en el VPS (`docs/pruebas-vps.md`). Encuentran casi todo en menos tiempo y sin GitHub.

## 1. Publicar `v1.0.0-rc.1`

1. Crea el repo `mi-org/hangar` (privado o público; no tiene secretos) y sube este repo.
2. Comprueba que el workflow `ci.yml` termina en verde (pruebas, lint, ShellCheck y actionlint). Eso cierra el pendiente de M0.
3. Publica la versión candidata:

   ```bash
   git tag v1.0.0-rc.1 && git push origin v1.0.0-rc.1
   ```

   `release.yml` corre las pruebas, arma el paquete y lo publica como prerelease en GitHub Releases. Comprueba que la release tiene `hangar-1.0.0-rc.1.tar.gz` y `SHA256SUMS`.

## 2. Repos de ejemplo

Crea estos repos y copia en cada uno la carpeta de `examples/` que se indica (la raíz del repo es el contenido de la carpeta):

| Repo | Carpeta | Ramas |
| --- | --- | --- |
| `mi-org/demo-api` | `examples/demo-api` | `main`, `qa`, `develop` |
| `mi-org/demo-web` | `examples/demo-web` | `main`, `qa` |
| `mi-org/demo-web-prebuilt` | `examples/demo-web-prebuilt` | `main` |
| `mi-org/demo-fallida` | `examples/demo-fallida` | `qa` |
| `mi-org/infra-prueba` | vacío | — |

El workflow de cada uno lo da `hangar ci setup <app>` en el paso 4.

## 3. Instalar en el VPS de prueba

En el VPS, como tu usuario administrador:

```bash
V=1.0.0-rc.1
curl -fLO https://github.com/mi-org/hangar/releases/download/v$V/hangar-$V.tar.gz
curl -fLO https://github.com/mi-org/hangar/releases/download/v$V/SHA256SUMS
sha256sum -c SHA256SUMS --ignore-missing
tar -xzf hangar-$V.tar.gz
nano server.yml          # ver abajo
sudo ./hangar-$V/installer/install.sh --config server.yml
```

`server.yml` del servidor de prueba:

```yaml
schema_version: 1
server:
  name: prueba
  admin_user: <tu usuario>
  email: <tu correo>
  timezone: America/Santiago
certs:
  mode: letsencrypt
alerts:
  channel: telegram          # o email
  telegram:
    chat_id: "<chat_id>"
backups:
  remote: <remoto>:backups/prueba
infra:
  repo: git@github.com:mi-org/infra-prueba.git
updates:
  source: github:mi-org/hangar
modules:
  mysql: true
```

**Copia las dos llaves privadas que muestra el instalador** (`standard` y `protected`) a archivos de tu PC; las necesitas en el paso 4.

Después, los secretos del servidor (como root, con permisos 600, en `/etc/hangar/secrets/`):

- `telegram.token` (o `smtp.password`)
- `rclone.conf`
- `backup.age.key`: `age-keygen -o /etc/hangar/secrets/backup.age.key` (guarda una copia fuera del servidor)
- `infra-push.key`: `ssh-keygen -t ed25519 -N "" -f /etc/hangar/secrets/infra-push.key`, y agrega `infra-push.key.pub` como *deploy key* con escritura en `mi-org/infra-prueba`
- `github.token`, solo si `mi-org/hangar` es privado

Checklist de **Instalación**:

- [ ] `install.sh` termina con `doctor` en verde.
- [ ] Una segunda ejecución del mismo comando no cambia nada.
- [ ] Desde tu PC, `nmap -Pn <ip>` muestra solo 22, 80 y 443, y `nmap -Pn -p 3306 <ip>` muestra MySQL cerrado o filtrado.
- [ ] `install.sh` sobre un servidor con otras apps no las interrumpe: lo cubre la prueba de integración de M2 (`docs/pruebas-vps.md`, paso 2). Si quieres hacerlo también con la versión publicada, usa el segundo VPS antes del paso 6: instala a mano Nginx, MySQL con una base y una app Node con systemd, corre `install.sh` y comprueba que la app sigue respondiendo con el mismo PID y la base intacta.

## 4. Registrar las apps y conectar los repos

En el VPS:

```bash
sudo hangar new demo-api --type api --repo mi-org/demo-api --migrations sql \
  --env prod=api.prueba.tudominio.cl:main --env qa=qa-api.prueba.tudominio.cl:qa \
  --env dev=dev-api.prueba.tudominio.cl:develop --env demo=demo-api.prueba.tudominio.cl
sudo hangar edit demo-api      # agrega data.sanitize, data.seed, reset: daily en demo y la ruta /api/archivos (ver examples/registry/demo-api.yml)
sudo hangar new demo-web --type static --repo mi-org/demo-web \
  --env prod=web.prueba.tudominio.cl:main --env qa=qa-web.prueba.tudominio.cl:qa
sudo hangar edit demo-web      # public_config.apiUrl de cada entorno
sudo hangar new demo-web-prebuilt --type static --repo mi-org/demo-web-prebuilt --env prod=prebuilt.prueba.tudominio.cl:main
sudo hangar new demo-fallida --type api --repo mi-org/demo-fallida --env qa=fallida.prueba.tudominio.cl:qa
sudo hangar apply --all
```

Para cada repo de ejemplo, en el VPS `sudo hangar ci setup <app>` muestra qué hacer. En tu PC, con las llaves del paso 3:

```bash
scripts/setup-github-repo.sh mi-org/demo-api prueba \
  --host <ip> --port 22 --known-hosts-file known_hosts \
  --key-file deploy-standard --protected-key-file deploy-protected
```

`known_hosts` se obtiene con `ssh-keyscan -t ed25519 <ip> > known_hosts` (compara la huella con la que muestra el instalador). Agrega a cada repo el workflow que muestra `ci setup`, con `uses: mi-org/hangar/.github/workflows/…@v1.0.0-rc.1` mientras pruebas (el tag `v1` aparece recién al publicar la 1.0.0). En `demo-web`, `output: dist/demo-web/browser`; en `demo-web-prebuilt`, `build: false` y `output: www`.

## 5. Checklist de deploy, base de datos y configuración

**Deploy**

- [ ] Push a `develop`, `qa` y `main` de `demo-api` despliega en dev, qa y prod; prod espera tu aprobación en GitHub.
- [ ] *Run workflow* con `environment: demo` despliega en demo.
- [ ] `sudo hangar promote demo-api --from qa --to prod` activa la misma release (compara con `hangar releases`).
- [ ] Promoción de un proyecto: `sudo hangar project merge demo-web demo-api --as demo-proyecto`, luego `hangar promote demo-proyecto --from qa --to prod`: primero la API, después la web. (Después puedes deshacerlo con `project split`.)
- [ ] Rollback manual: `sudo hangar rollback demo-api@qa` y la API responde con la versión anterior.
- [ ] Rollback automático: un push a `qa` de `demo-fallida` termina en rojo con código 5 y la release anterior sigue activa.
- [ ] La llave `standard` no puede desplegar en prod: con la llave `standard` en el secret protegido de `demo-api`, el deploy a prod se rechaza (código 4). Vuelve a poner la llave correcta.
- [ ] `demo-web` (con build) y `demo-web-prebuilt` (sin build) quedan en línea con HTTPS y leen su `config.json`.

**Base de datos**

- [ ] Un deploy con una migración nueva deja un snapshot previo en `/var/backups/hangar/demo-api/qa/snapshots/`.
- [ ] Migración fallida (la de `demo-fallida`, o una SQL con error en `demo-api@qa`): la versión activa sigue respondiendo y el mensaje muestra el comando de restauración.
- [ ] `sudo hangar db clone demo-api --from prod --to qa` deja los datos anonimizados.
- [ ] `sudo hangar db reset --scheduled` (lo que corre cron) deja demo con los datos de ejemplo.
- [ ] Restauración desde la copia externa: `sudo hangar backup run`, borra la base de qa a propósito y recupérala con `sudo hangar db restore demo-api@qa --snapshot <archivo de daily/>`. La recuperación completa desde el remoto se prueba en el paso 6.

**Configuración**

- [ ] `sudo hangar env add demo-api staging --from qa --branch staging --domain staging-api.prueba.tudominio.cl` crea el entorno completo; `sudo hangar env remove demo-api@staging` lo quita y deja un backup final.
- [ ] `project merge` y `split` no pierden releases ni datos (`hangar releases` y los datos de la base antes y después).
- [ ] Una subida de 150 MB funciona en `/api/archivos` de `demo-api@qa` y da 413 en otra ruta.
- [ ] Un snippet con error en `extra` no se activa y el sitio sigue funcionando.

## 6. Checklist de mantenimiento

- [ ] `sudo hangar alert test` llega por el canal elegido.
- [ ] `sudo hangar config push` sube la configuración a `mi-org/infra-prueba`, sin la carpeta `secrets/`.
- [ ] **Recuperación completa** en el segundo VPS, solo con el repo infra y la copia externa:
  1. Instala `v1.0.0-rc.1` con `install.sh` (puede ser con otro `server.yml` mínimo; se reemplaza).
  2. Copia `backup.age.key`, `rclone.conf` e `infra-push.key` a `/etc/hangar/secrets/`.
  3. `sudo hangar config restore git@github.com:mi-org/infra-prueba.git --yes`
  4. `sudo hangar backup restore --all --yes`
  5. `sudo hangar apply --all --yes`
  6. Cambia el DNS comodín a la IP nueva, actualiza `PRUEBA_HOST` y `PRUEBA_KNOWN_HOSTS` en GitHub y vuelve a correr el último workflow de cada repo.
  7. Las apps responden con sus datos (por ejemplo, las notas de `demo-api` en prod).
- [ ] **`self-update` y `--rollback`:** cuando publiques `v1.0.0` (paso 7), en el VPS de prueba: `sudo hangar self-update 1.0.0 --check`, `sudo hangar self-update 1.0.0` (las apps no se reinician: compara los PID con `hangar status` antes y después), `sudo hangar self-update --rollback` y otra vez `sudo hangar self-update 1.0.0`.

## 7. Publicar `v1.0.0`

Con toda la checklist en verde:

1. En `CHANGELOG.md`, cambia `## 1.0.0 – sin publicar` por `## 1.0.0 – <fecha>`.
2. `git tag v1.0.0 && git push origin v1.0.0`. `release.yml` publica la versión y crea el tag `v1`.
3. Haz la prueba de `self-update` del paso 6 en el VPS de prueba.
4. Cambia los workflows de los repos de ejemplo a `@v1` y haz un push para confirmar que siguen funcionando.
5. Marca las tareas de M9 en `docs/guia-construccion.md`.
6. Borra los VPS de prueba.

Para instalar en tu servidor real sigue "Publicar una versión e instalar en el VPS" en `docs/guia-construccion.md`: snapshot desde el panel del proveedor, `install.sh` y migrar las apps una por una (`apply --takeover`).
