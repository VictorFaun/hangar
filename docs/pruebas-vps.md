# Pruebas de integración en un VPS

Las pruebas de `test/integration/` (M2 a M8) instalan Hangar en un Ubuntu real y comprueban el criterio de "listo" de cada hito. Normalmente corren en una VM local con Multipass. Si tu PC no puede usar virtualización, corren igual en un VPS por SSH. Esta guía explica cómo.

Las pruebas solo ejecutan comandos en el VPS. En tu PC se compila, se arman los paquetes y se envían por `ssh`, igual que lo hará GitHub Actions.

## Qué necesitas

- **Un VPS desechable** con Ubuntu 24.04, IP pública, 2 CPU, 2 GB de RAM (4 GB va más holgado) y 20 GB de disco. Uno que se cobre por hora sale barato y lo borras al terminar.
  - Las pruebas instalan Nginx y MySQL, endurecen SSH y cambian usuarios. **No uses un servidor que tenga otra cosa.**
  - Tiene que tener tu llave SSH, como `root` o como `ubuntu`. Si solo hay `root`, las pruebas crean el usuario `ubuntu` con `sudo` y tus mismas llaves. Después del endurecimiento de SSH, `root` ya no puede entrar y `ubuntu` sí.
- **Opcional, para la prueba de recuperación de M8:** un segundo VPS igual. Sin él, esa prueba se salta.
- En tu PC: Node 26, `ssh` en el PATH y las dependencias instaladas (`npm ci`). Para M7, Git Bash en Windows.

No hace falta DNS: los dominios de prueba son `*.<ip>.sslip.io`, que resuelven a la IP del VPS, y los certificados son autofirmados.

## Configurar la sesión

Las pruebas usan el modo VPS cuando existe `HANGAR_TEST_HOST`.

PowerShell:

```powershell
$env:HANGAR_TEST_HOST = "203.0.113.10"       # IP del VPS
$env:HANGAR_TEST_HOST2 = "203.0.113.11"      # opcional: segundo VPS (recuperación de M8)
$env:HANGAR_TEST_KEY = "$HOME\.ssh\id_ed25519"  # opcional: si tu llave no es la de siempre
```

Bash (macOS o Linux):

```bash
export HANGAR_TEST_HOST=203.0.113.10
export HANGAR_TEST_HOST2=203.0.113.11
export HANGAR_TEST_KEY=~/.ssh/id_ed25519
```

Comprueba el acceso:

```bash
npm run vm -- up          # crea el usuario ubuntu si hace falta y copia el repo
npm run vm -- exec uname -a
```

## Cómo funciona sin snapshots

Con Multipass, M2 guarda un snapshot "instalado" y cada prueba siguiente vuelve a él. En un VPS no hay snapshots, así que:

- Una prueba que necesita **un servidor limpio** (las dos de M2 y el segundo servidor de M8) exige que el VPS no tenga Hangar instalado.
- Las demás parten de un servidor **sin apps**. Si el VPS está limpio o solo tiene Hangar, la prueba instala o actualiza Hangar con el código actual y sigue.
- Si el VPS tiene apps de una prueba anterior, la prueba se detiene con un mensaje como este:

  ```
  203.0.113.10 tiene apps de una prueba anterior (3): reinstala Ubuntu 24.04 desde el panel del proveedor…
  ```

  En ese caso reinstala el sistema desde el panel del proveedor (opción "Rebuild" o "Reinstalar", con Ubuntu 24.04 y tu llave SSH) y vuelve a correr ese mismo archivo.

## Orden

Corre los archivos uno por uno, en este orden. **Antes de cada paso marcado con ⟳, reinstala Ubuntu 24.04 en el VPS.** Cada paso tarda entre 5 y 20 minutos.

| Paso | Comando | Qué comprueba |
| --- | --- | --- |
| ⟳ 1 | `npm run test:integration -- test/integration/m2-installer.test.ts -t "install.sh --fresh"` | Instalador desde cero, idempotencia, `--dry-run`, permisos, SSH y MySQL, ShellCheck. Guarda las llaves de deploy en `dev/keys/` |
| ⟳ 2 | `npm run test:integration -- test/integration/m2-installer.test.ts -t "otras apps"` | El instalador sobre un servidor con Nginx, MySQL y una app propios no los toca; `hangar new` elige otra base y `apply` no reemplaza un sitio ajeno sin `--takeover` |
| ⟳ 3 | `npm run test:integration -- test/integration/m3-provision.test.ts` | `apply`, entornos, variables, pausa y borrado sin restos |
| ⟳ 4 | `npm run test:integration -- test/integration/m4-deploy.test.ts` | Deploy por `ci-gate`, rollback automático, deploys simultáneos, llaves, `promote` |
| ⟳ 5 | `npm run test:integration -- test/integration/m5-data.test.ts` | Migraciones con snapshot, migración fallida, clon anonimizado, reset de demo |
| ⟳ 6 | `npm run test:integration -- test/integration/m6-nginx.test.ts` | Subida grande por ruta, snippet con error, basic-auth |
| ⟳ 7 | `npm run test:integration -- test/integration/m7-workflows.test.ts` | Los pasos reales de los workflows de GitHub contra el VPS |
| ⟳ 8 | `npm run test:integration -- test/integration/m8-ops.test.ts` | Módulos, `status`/`logs`, `self-update` con migración, versión rota que se revierte, `--rollback` y, con `HANGAR_TEST_HOST2`, la recuperación completa en el segundo VPS (que también debe estar recién reinstalado) |

El paso 1 tiene que ir primero: las pruebas de M4 en adelante necesitan las llaves que el paso 1 guarda en `dev/keys/hangar/` (cada servidor de prueba tiene su carpeta en `dev/keys/`). Las llaves se regeneran en cada instalación, así que una llave de un servidor ya reinstalado no sirve para nada.

Después del paso 3 el VPS queda sin apps, así que el paso 4 puede ir sin reinstalar. Si no estás seguro, reinstala: así nunca falla por restos.

## Si algo falla

- El mensaje de la prueba incluye la salida del comando que falló. Para mirar el servidor: `npm run vm -- ssh`.
- `npm run vm -- exec sudo hangar doctor` muestra el estado.
- Puedes repetir un archivo después de reinstalar. Una prueba fallida puede dejar apps a medias, y por eso la siguiente pedirá reinstalar.

## Al terminar

1. Borra los VPS desde el panel del proveedor.
2. Borra `dev/keys/`: son llaves de servidores que ya no existen (la carpeta está en `.gitignore`).
3. Quita las variables `HANGAR_TEST_HOST*` de la sesión para volver al modo Multipass.

## Panel

`test/integration/p5-panel.test.ts` prueba en la VM (o el VPS) todo lo que no necesita Tailscale conectado: el módulo, el usuario `hangar-panel`, la regla de sudoers, que panel-api escuche solo en 127.0.0.1, el login con contraseña y TOTP, las acciones por rol, CSRF, la reautenticación, los rechazos y la auditoría. También prueba el modo de acceso por IP: permite solo la IP de la VM, entra desde ella y comprueba que desde el PC Nginx responde 403.

Lo demás se prueba a mano, con el módulo del panel activo y Tailscale instalado en el VPS y en tu PC:

1. Desde tu PC **sin** Tailscale, `curl -k https://<ip-pública>/api/auth/me` y `curl -k https://<ip-pública>:3900/` no responden. El panel no escucha en la IP pública.
2. Con Tailscale, `https://<nombre>.ts.net` abre el login.
3. Desde el VPS, `curl -H 'X-Forwarded-For: 203.0.113.9' http://127.0.0.1:3900/api/apps` responde 403 "el panel solo responde por Tailscale". En el panel, Accesos → Rechazos muestra el intento como "fuera de Tailscale".
4. Con un usuario `lector`, intentar reiniciar una app responde 403 y queda en Rechazos.

## Seguridad

- Las pruebas no verifican la llave de host del VPS (`StrictHostKeyChecking=no`), porque cambia en cada reinstalación. Por eso el servidor tiene que ser de prueba y desechable: nunca apuntes `HANGAR_TEST_HOST` a un servidor real.
- El remoto de backups de M8 es una carpeta del mismo VPS, cifrada con una clave aleatoria que no queda en ningún archivo del repo.
- M8 agrega un usuario `git` al VPS (hace de repo `infra-<servidor>`). Es solo para la prueba.
