---
version: 1
slug: "src-app-app-ts"
primary_target: "src/app/app.ts"
related_targets: ["src/styles.css","src/app/pages/home.ts","src/app/pages/app-detail.ts"]
---

# Panel de Hangar: shell, Inicio, Apps y detalle

- Scope: todo packages/panel-web (shell, Inicio, Apps, detalle de app, Backups, Auditoría, Accesos, Nueva app, login), escritorio y celular, tema oscuro y claro.
- Mode: Operate.
- Audience and job: una sola persona, el admin del VPS. Revisión rutinaria e incidentes por igual; saber en 2 segundos si algo falla y actuar sin terminal.
- Constraints: Angular 22 sin librerías de UI; CSP solo 'self' (sin fuentes ni scripts externos); límites del celular D-086; reduced-motion; textos en español.
- Fixes owed: hallazgos F1-F13 de la crítica del 2026-12-17.

## Direction contract

THESIS: El panel es una consola de trabajo grafito donde el estado manda: nada se mueve si no cambió algo, y lo peligroso queda aislado. Rechaza el dashboard de tarjetas con hero de marketing y degradados.

OWN-WORLD: Fondo grafito (#0f1215), paneles un escalón más claros, divididos por costuras de 1px en vez de sombras. Acentos tomados de colores de sintaxis y usados solo para estado: verde funcionando, ámbar advertencia, rojo caído o destructivo, violeta para cifras de datos, azul reservado a la acción principal, la selección y el foco. Sans del sistema compacta con cifras tabulares; monoespaciada solo para comandos, refs y releases. Encabezados de panel en mayúsculas pequeñas. El tema claro es la misma escala en papel gris claro.

STORY: El admin abre el panel, lee el titular de estado (todo funciona o N entornos con problemas), ve en la matriz app × entorno qué celda falla por su forma y color, entra, ve el comando exacto y actúa; las acciones destructivas están separadas y en contorno.

FIRST VIEWPORT: Barra lateral grafito con navegación estándar; arriba de la zona de trabajo el titular de estado como h1 con servidor y hora de revisión; debajo una franja de un solo panel con CPU, RAM, disco y versiones separada por costuras; luego los incidentes con sus acciones; luego la matriz de entornos con búsqueda y filtros en su cabecera. Acción principal: abrir el entorno con problema desde el incidente.

FORM: Consola grafito (challenger digital-design-canon-dark-first-developer-console elegido por el usuario sobre la asignada, posición 4 de los challengers); seed:6f9906cb5f3ad5c5. Movimiento distintivo: la matriz de entornos con glifos de estado codificados por forma (círculo lleno funcionando, triángulo advertencia, rombo caído, círculo vacío en pausa) y la costura de comando: cada panel de acción muestra en su pie el comando hangar exacto. Movimiento: un panel se expande en un solo eje.

FINISH: "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
