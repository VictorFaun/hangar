---
name: Hangar · panel
description: Consola grafito para ver y operar las apps de un VPS sin abrir la terminal.
colors:
  graphite-ground: "#0f1215"
  graphite-panel: "#161a1f"
  graphite-raised: "#1b2027"
  graphite-rail: "#12161a"
  seam: "#262c35"
  seam-strong: "#353d48"
  ink: "#e4e8ec"
  ink-2: "#c3cad2"
  ink-muted: "#959eaa"
  ink-faint: "#838c98"
  action-blue: "#4d8ff0"
  action-blue-hover: "#66a0f5"
  data-violet: "#c9a2ff"
  state-ok: "#5fd38a"
  state-warn: "#e8b64c"
  state-bad: "#ff6b62"
  state-idle: "#7c8592"
  paper-ground: "#f3f4f6"
  paper-panel: "#ffffff"
  paper-ink: "#15191d"
  paper-action-blue: "#1f63d6"
  paper-data-violet: "#7442c8"
typography:
  headline:
    fontFamily: "system-ui, -apple-system, 'Segoe UI Variable Text', 'Segoe UI', Roboto, sans-serif"
    fontSize: "24px"
    fontWeight: 650
    lineHeight: 1.2
    letterSpacing: "-0.015em"
  title:
    fontFamily: "system-ui, -apple-system, 'Segoe UI Variable Text', 'Segoe UI', Roboto, sans-serif"
    fontSize: "22px"
    fontWeight: 650
    lineHeight: 1.2
    letterSpacing: "-0.015em"
  panel-label:
    fontFamily: "system-ui, -apple-system, 'Segoe UI Variable Text', 'Segoe UI', Roboto, sans-serif"
    fontSize: "11.5px"
    fontWeight: 650
    letterSpacing: "0.07em"
  body:
    fontFamily: "system-ui, -apple-system, 'Segoe UI Variable Text', 'Segoe UI', Roboto, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
    fontFeature: "tnum"
  figure:
    fontFamily: "system-ui, -apple-system, 'Segoe UI Variable Text', 'Segoe UI', Roboto, sans-serif"
    fontSize: "22px"
    fontWeight: 600
    lineHeight: 1.2
    fontFeature: "tnum"
  code:
    fontFamily: "ui-monospace, 'Cascadia Mono', 'SF Mono', Menlo, Consolas, monospace"
    fontSize: "12.5px"
    fontWeight: 400
    lineHeight: 1.5
rounded:
  sm: "6px"
  md: "8px"
spacing:
  cell-y: "10px"
  cell-x: "16px"
  gap: "16px"
  page-x: "32px"
components:
  button:
    backgroundColor: "{colors.graphite-raised}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    padding: "7px 13px"
  button-primary:
    backgroundColor: "{colors.action-blue}"
    textColor: "#ffffff"
    rounded: "{rounded.sm}"
    padding: "7px 13px"
  button-primary-hover:
    backgroundColor: "{colors.action-blue-hover}"
  button-danger-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.state-bad}"
    rounded: "{rounded.sm}"
    padding: "7px 13px"
  panel:
    backgroundColor: "{colors.graphite-panel}"
    rounded: "{rounded.md}"
  command-seam:
    backgroundColor: "{colors.graphite-raised}"
    textColor: "{colors.ink-muted}"
    typography: "{typography.code}"
    padding: "9px 16px"
---

# Design System: Hangar · panel

## Overview

Consola grafito: el panel es la cara visual de la CLI `hangar`, y el estado manda. El fondo es grafito, los paneles van un escalón más claros y se separan con costuras de 1px, no con sombras. Nada se mueve si no cambió algo. El primer pantallazo responde en dos segundos si algo falla: el titular de Inicio es el estado ("Todo funciona" o "N entornos necesitan atención"), seguido de la franja del servidor, los incidentes con sus acciones y la matriz app × entorno.

Movimiento distintivo: la **matriz de entornos**, donde cada celda lleva un glifo de estado codificado por forma, y la **costura de comando**, donde cada panel que actúa muestra en su pie el comando `hangar` exacto.

El oscuro es el tema base; el claro (`paper-*`) es la misma escala sobre papel gris claro y se elige desde la barra lateral.

## Colors

### Primary

- **action-blue**: solo la acción principal de un panel, la selección activa y el foco. Nunca decora.

### Neutral

- **graphite-ground / graphite-panel / graphite-raised / graphite-rail**: suelo, panel, elementos elevados (botones, pie de panel) y barra lateral.
- **seam / seam-strong**: costuras entre paneles y celdas; bordes de controles.
- **ink, ink-2, ink-muted, ink-faint**: texto principal, secundario, etiquetas y ayudas. `ink-faint` cumple 4.5:1 sobre el suelo.

### Named Rules

**The State-Only Accent Rule.** Verde, ámbar, rojo y gris significan solo estado: funciona, advierte, cae o destruye, en pausa. Ningún adorno los usa.

**The Data Violet Rule.** El violeta marca cifras de datos: porcentajes del servidor, ids de release y commits.

**The Quiet Success Rule.** Lo que funciona no grita: el texto de un estado correcto va en tinta neutra y solo el glifo es verde, para que lo que falla resalte.

## Typography

Sans del sistema compacta con cifras tabulares en todo el panel; monoespaciada solo para comandos, refs (`app@env`), releases, versiones y nombres de entorno.

### Hierarchy

- **headline**: el titular de estado de Inicio y el nombre de la app en su detalle.
- **title**: h1 de las demás páginas.
- **panel-label**: título de cada panel y de las columnas, en mayúsculas pequeñas. Es el título del panel, nunca una etiqueta encima de otro título.
- **figure**: valores de la franja del servidor y de la ficha de la app.
- **body**, **code**.

## Layout

Barra lateral fija de 232px con marca, búsqueda (`/`), navegación, "Nueva app" y abajo el servidor y la cuenta. La zona de trabajo se arma con paneles que ocupan el ancho; dentro de un panel, las cifras se separan en celdas con costuras. En el celular (≤760px) la barra lateral se vuelve barra superior y barra de pestañas inferior, las tablas se vuelven tarjetas, la matriz se vuelve una lista por app y los diálogos son hojas que suben desde abajo (D-086).

## Elevation & Depth

Plano por defecto: la profundidad viene del escalón de color y de la costura. Solo lo que flota sobre la página (menús, diálogos, avisos) lleva sombra con desplazamiento y desenfoque suave.

## Shapes

Radios de 6px en controles y 8px en paneles. Estados por forma: círculo lleno (funciona), triángulo (advertencia), rombo (caído o error), círculo vacío (en pausa o detenido).

## Components

- **Panel** (`.card` + `.card-head`): fondo de panel, borde de costura, título en `panel-label`.
- **Costura de comando** (`.cmdline`): pie de panel en monoespaciada con `$`; en Acciones muestra el comando de la acción bajo el puntero o con el foco.
- **Botón**: elevado con borde; `primary` en azul de acción, uno por panel como máximo.
- **Destructivo** (`.danger-ghost` dentro de `.danger-zone`): contorno rojo discontinuo que se vuelve sólido al pasar o enfocar, aislado al final de la página en su propia zona; el relleno rojo solo aparece en la confirmación final.
- **Glifo de estado** (`.pill`, `.dot`): forma más color, con texto al lado.
- **Etiqueta de entorno** (`.tag.env-*`): monoespaciada con borde; `prod` va invertida.

## Do's and Don'ts

- Do mostrar el comando `hangar` de cada acción antes de correrla.
- Do separar las acciones destructivas con espacio y contorno.
- Do poner el estado primero: titular, incidentes, matriz.
- Don't usar degradados, manchas, patrones de fondo ni animaciones permanentes.
- Don't usar el azul de acción para decorar ni los colores de estado fuera de su significado.
- Don't poner una barra de color en un lado de una caja: usa tinte, borde completo o glifo.
- Don't animar la entrada de cada página; el único movimiento propio es un panel que se abre en un solo eje.
