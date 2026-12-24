# Hangar

Hangar (by The Difference) es una herramienta para desplegar webs (Angular/Ionic) y APIs (Node + MySQL) en un VPS propio con Nginx, Certbot y PM2. Incluye CI/CD desde GitHub Actions, entornos por app (prod, qa, demo, dev…), proyectos con varios componentes (web + API), migraciones con backup previo, actualizaciones versionadas de la propia herramienta y, en la Etapa 2, un panel web privado.

## Modo de trabajo: autónomo

El usuario quiere que esta sesión **trabaje sin consultarle**. Toda la información está en los documentos. Cuando algo no está definido:

1. Busca la respuesta en este orden: `docs/especificacion.md`, `docs/plan.md`, `docs/guia-construccion.md`, `docs/decisiones.md`.
2. Si no está, decide tú con estos criterios, en orden de prioridad: seguridad, que no se corte el servicio de las apps, simplicidad, consistencia con lo ya construido.
3. Anota la decisión en `docs/decisiones.md` (formato abajo) y sigue trabajando.

Solo detente a preguntar al usuario en estos casos:

- Llegaste a **M9**, que necesita un VPS de prueba con IP pública y repos de GitHub del usuario.
- Una acción requiere sus credenciales o sus cuentas (GitHub, VPS, servicios externos).
- Encontraste una contradicción entre documentos que cambia el comportamiento visible para el usuario y que ninguna regla resuelve.
- Una herramienta de su PC no está disponible y no hay alternativa (por ejemplo, Multipass no instalado): en ese caso avanza con todo lo que no la necesita y avisa al final.

No pidas visto bueno para planes, nombres internos, estructura de archivos ni elección de librerías dentro del stack definido.

## Documentos

| Archivo | Qué contiene | Prioridad en conflictos |
| --- | --- | --- |
| `docs/especificacion.md` | Detalles exactos: rutas, nombres, protocolos, formatos, códigos de salida, valores por defecto | 1 |
| `docs/plan.md` | Qué hace el sistema y por qué. Secciones citadas como "1.2", "1.10" | 2 |
| `docs/guia-construccion.md` | Stack, estructura del repo, módulos, pruebas, hitos con tareas y criterios de "listo" | 3 |
| `docs/decisiones.md` | Decisiones tomadas durante la construcción | Complementa a los demás |

Los diagramas de los documentos no se exportaron (aparecen como `[embedded content: …]`); el texto alrededor describe lo mismo. Los mockups del panel (Etapa 2) se describen en el plan, sección 2.2.

## Estado actual

- Etapa 2 (panel) empezada antes de tiempo por pedido del usuario (D-067): P1 a P4 con el código terminado (panel-api, panel-web con tema claro y oscuro, módulo `panel`, `hangar panel user`, comandos `deploys`, `system`, `audit` y `backup list`, acciones del nivel 2, administración del nivel 3 y pruebas de seguridad P5); acceso por Tailscale o por IP específicas (D-098); probados en la VM de Multipass sin Tailscale conectado, modo IP incluido (`test/integration/p5-panel.test.ts`, 7 pruebas, 2026-12-17); falta la parte con Tailscale (`docs/pruebas-vps.md`, sección "Panel"). La Etapa 2 queda con el código terminado. `npm run panel:demo` abre el panel con datos de ejemplo
- Hito en curso: **M9 – Versión 1.0.0**. Hecho: `hangar new` y `edit`, modo VPS de las pruebas de integración, README, `docs/uso.md`, `docs/pruebas-vps.md`, `docs/m9-prueba.md` y versión 1.0.0 en `package.json`. `v1.0.0` publicada el 2026-12-24 por decisión del usuario, después de `rc.1` a `rc.5` en su VPS real. Queda sin marcar la checklist de `docs/m9-prueba.md`
- Medidas de seguridad opcionales (D-112) y apagadas por defecto (D-113): `server.yml` `security`, `hangar security`, página Seguridad del panel; hangar solo aplica lo elegido y recomienda el resto. La lógica vive en `core/src/security.ts` y el instalador la llama con `hangar internal security`
- Para migrar Mi Club (D-117 a D-122): `shared_dirs`, `api_paths`, `redirect_except`, valores PWA y de archivos ocultos en las webs, takeover con certificado parcial y `install.sh --upgrade` que renueva el panel. Probado en la VM (M2, P5 y M4, 2026-12-21). Contrapropuesta en `docs/contrapropuesta-miclub.md`, manual del panel en `docs/manual-panel.md`
- Eliminar respaldos y releases desde el panel con TOTP, o con `hangar backup delete` y `hangar release delete` (D-124, lógica en `core/src/delete.ts`); espera creciente entre reinicios de PM2 (D-123). Probado a mano en la VM (2026-12-24)
- `v1.0.1` (2026-12-24): botón Buscar ahora en Servidor y `hangar version --refresh`; el panel muestra la última búsqueda y si falló (D-125). La búsqueda automática sigue siendo diaria. Probado en la VM
- `v1.0.2` (2026-12-24): la salida de `status_command` se muestra en las listas de Migraciones si sigue el formato de Hangar, o como texto con saltos de línea (D-126)
- `v1.0.3` (2026-12-24): `self-update` renueva los permisos del panel (`regenerateAll`, D-127). Probado en la VM
- Usuarios del panel desde la web (D-114): página Usuarios (admin), lógica en `core/src/panel/users.ts`; panel-api usa la base del panel directamente, sin sudo
- Instalador sin modos (D-099): convive con Nginx, MySQL, PM2 y usuarios que ya hay en el servidor; `apply --takeover` para pasar apps existentes; un solo hangar por servidor (D-100); rutas y usuarios con prefijo hangar (`/srv/hangar/apps`, `hangar-apps`, `hangar-deploy`, D-101). Probado en la VM (M2, 2026-12-19)
- Hitos terminados: M0 a M8. Las pruebas de integración de M2 a M8 pasan completas en una VM de Multipass en Windows (37 pruebas, 2026-12-17; D-088 a D-094). M0 pendiente de confirmar `npm test` en GitHub tras el primer push

Al cerrar un hito: marca sus tareas con `[x]` en `docs/guia-construccion.md`, actualiza esta sección y haz commit.

## Cómo trabajar un hito

1. Lee el hito en la guía y las secciones del plan y de la especificación que toca.
2. Implementa con pruebas unitarias desde el principio. `--dry-run` primero en cada comando que cambie algo.
3. Corre las pruebas de integración en la VM cuando el hito lo pide.
4. Verifica el criterio de "listo" del hito. Si no se cumple, el hito no está terminado.
5. Marca las tareas, actualiza "Estado actual" y haz un commit por hito (o varios commits pequeños), con mensajes en español en formato `M3: descripción`.
6. Pasa al siguiente hito sin esperar confirmación.

Al terminar M8, detente y entrega al usuario: resumen de lo construido, decisiones registradas e instrucciones para M9.

## Reglas del proyecto

**Seguridad y sistema**

- **Nunca ejecutes `install.sh`, `hangar`, `ci-gate` ni comandos que cambien el sistema en el PC del usuario.** Solo dentro de la VM (`npm run vm -- exec …`).
- Los comandos del sistema se ejecutan con `execa` y lista de argumentos. Nunca se arma un string de shell con datos de entrada.
- Toda entrada (nombres de app, entorno, release, rama, repo) se valida con las expresiones de la especificación antes de usarse.
- Ningún secreto en git: ni en código, ni en fixtures, ni en ejemplos. Los secretos del servidor van en `/etc/hangar/secrets/`.
- Los paquetes de deploy se extraen rechazando rutas absolutas, `..` y enlaces que salgan de la release.

**Diseño**

- Toda la lógica vive en `packages/core`. `cli`, `ci-gate` y el panel solo parsean entradas y llaman a `core`.
- Todo comando que cambia algo es idempotente y tiene `--dry-run`.
- Los nombres, rutas y formatos salen del módulo `naming` según la especificación, sección 2. No se arman rutas a mano en otros módulos.
- Node 26 LTS para la herramienta. Valor por defecto de `node` para las apps: `24`.

**Compatibilidad entre versiones de hangar**

- Una actualización nunca exige redesplegar ni reiniciar apps.
- Todo cambio de formato en `server.yml`, registros o `state.json` sube `schema_version` e incluye su migración en `migrations/`, con pruebas.
- `install.sh --upgrade` nunca hace nada que corte el servicio.
- Una versión menor nunca rompe una configuración que funcionaba.

**Código y estilo**

- TypeScript estricto. Cada módulo de `core` tiene pruebas en Vitest. Los scripts Bash pasan ShellCheck. Los workflows pasan `actionlint`.
- Código, nombres de archivos e identificadores en inglés. Mensajes al usuario, documentación, commits y `docs/decisiones.md` en español.
- Las herramientas de desarrollo (`dev/`) se escriben en Node, para que funcionen en Windows, macOS y Linux.

## Registro de decisiones

Cada decisión que no estaba en los documentos se agrega al final de `docs/decisiones.md`:

```markdown
## D-001 – Título corto
- Fecha: AAAA-MM-DD
- Hito: M2
- Contexto: qué faltaba definir
- Decisión: qué se eligió
- Alternativas descartadas: cuáles y por qué
```

## Comandos

Se completan a medida que existan:

- `npm test`: pruebas unitarias
- `npm run test:integration`: pruebas contra la VM
- `npm run build`: empaqueta `hangar` y `ci-gate` en `dist/`
- `npm run package`: arma `dist/releases/hangar-<versión>.tar.gz` y `SHA256SUMS` (después de `build`)
- `npm run lint`: ESLint, ShellCheck y actionlint
- `npm run panel:demo`: panel en modo demo en http://127.0.0.1:3900 (usuario `demo`, contraseña `demo-demo-demo`; el código TOTP se imprime al arrancar). Necesita `npm ci --prefix packages/panel-web` y `npm run build`
- `npm run vm -- up | fresh | sync | install | snapshot | restore | destroy | ssh | exec <comando>`: servidor de pruebas. Por defecto una VM de Multipass; con `HANGAR_TEST_HOST=<ip>` (y `HANGAR_TEST_HOST2`), un VPS desechable por SSH (ver `docs/pruebas-vps.md`)
