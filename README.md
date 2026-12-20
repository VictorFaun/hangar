# Hangar

Hangar (by The Difference) despliega webs (Angular, Ionic) y APIs (Node + MySQL) en un VPS propio con Nginx, Certbot y PM2.

- **Entornos por app:** prod, qa, demo, dev o los que necesites, cada uno con su dominio, su base y su `.env`.
- **CI/CD desde GitHub Actions** con un workflow completo en el repo de cada app: un push a la rama despliega en su entorno, y prod pide aprobación.
- **Deploys seguros:** cada release se prueba con un healthcheck y, si falla, vuelve sola a la anterior. Las migraciones de base se hacen con un backup previo.
- **Proyectos** con varios componentes (web + API) que se despliegan y promueven juntos.
- **Operación:** backups diarios con copia externa cifrada, alertas por Telegram o email, `status`, `logs` y `doctor`.
- **Actualizaciones versionadas** de la propia herramienta, sin reiniciar las apps y con vuelta atrás automática si algo falla.

Toda la configuración vive en el servidor, en `/etc/hangar` (versionada con git y respaldada en un repo `infra-<servidor>`). Los secretos nunca salen del servidor.

## Instalar

Requisitos: Ubuntu 22.04 o 24.04, acceso root y un usuario administrador con tu llave SSH.

```bash
# En el servidor, con la versión que quieras instalar:
V=1.0.0
curl -fLO https://github.com/mi-org/hangar/releases/download/v$V/hangar-$V.tar.gz
curl -fLO https://github.com/mi-org/hangar/releases/download/v$V/SHA256SUMS
sha256sum -c SHA256SUMS --ignore-missing
tar -xzf hangar-$V.tar.gz
sudo ./hangar-$V/installer/install.sh --config server.yml   # igual si el servidor ya tiene otras apps
```

El instalador muestra una sola vez las llaves privadas de deploy para copiarlas a GitHub, y termina con `hangar doctor`. El paso a paso corto está en [docs/instalacion.md](docs/instalacion.md) y la guía completa en [docs/uso.md](docs/uso.md).

## Uso en 30 segundos

```bash
hangar new api-tienda          # pregunta tipo, repo, entornos y dominios
hangar apply api-tienda        # carpetas, base, .env, vhost, certificado y PM2
hangar ci setup api-tienda     # qué crear en GitHub y el workflow para el repo
# push a main → despliega en prod tras tu aprobación
hangar status
hangar logs api-tienda@prod --follow
hangar rollback api-tienda@prod
```

## Documentación

| Documento | Para qué |
| --- | --- |
| [docs/instalacion.md](docs/instalacion.md) | Manual corto: instalar en tu VPS y desplegar la primera app |
| [docs/uso.md](docs/uso.md) | Guía de uso: instalar, agregar apps, desplegar, operar y actualizar |
| [docs/plan.md](docs/plan.md) | Qué hace el sistema y por qué |
| [docs/especificacion.md](docs/especificacion.md) | Detalles exactos: rutas, nombres, protocolos y formatos |
| [docs/decisiones.md](docs/decisiones.md) | Decisiones tomadas durante la construcción |
| [docs/guia-construccion.md](docs/guia-construccion.md) | Cómo se construye: stack, estructura, hitos y pruebas |
| [docs/pruebas-vps.md](docs/pruebas-vps.md) | Correr las pruebas de integración en un VPS en vez de una VM |
| [CHANGELOG.md](CHANGELOG.md) | Cambios por versión |

## Desarrollo

Necesitas Node 26. Las herramientas de `dev/` están escritas en Node y funcionan en Windows, macOS y Linux.

```bash
npm ci
npm test                    # pruebas unitarias (Vitest)
npm run lint                # ESLint, TypeScript, ShellCheck y actionlint
npm run build               # dist/hangar.js y dist/ci-gate.js
npm run package             # dist/releases/hangar-<versión>.tar.gz y SHA256SUMS
npm run test:integration    # pruebas contra una VM de Multipass o un VPS (docs/pruebas-vps.md)
```

Estructura: `packages/core` tiene toda la lógica; `packages/cli` (`hangar`) y `packages/ci-gate` solo leen la entrada y llaman a `core`. El instalador está en `installer/`, las plantillas en `templates/`, las plantillas de los workflows de deploy en `templates/ci/` y los proyectos de ejemplo en `examples/`.

Nunca corras `install.sh`, `hangar` ni `ci-gate` en tu PC: solo en la VM o el servidor de prueba (`npm run vm -- exec …`).

Para publicar una versión: actualiza `CHANGELOG.md` y `package.json`, crea el tag `vX.Y.Z` y súbelo. `release.yml` corre las pruebas y publica el paquete en GitHub Releases.
