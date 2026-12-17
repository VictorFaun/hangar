# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Una sola persona: quien administra el VPS donde Hangar despliega las apps (webs Angular/Ionic y APIs Node con MySQL) de The Difference. Es técnica: conoce Git, CI, Nginx, PM2 y la línea de comandos, y el panel es su herramienta personal. Lo abre tanto en la revisión de rutina (ver que todo esté en línea, revisar deploys y backups) como ante un incidente (una alerta de `doctor`, un deploy revertido), muchas veces desde el celular.

## Product Purpose

Ver y operar el servidor sin abrir una terminal: el estado de cada app y entorno, releases, deploys, migraciones, logs en vivo, backups y auditoría, y las acciones del día a día (reiniciar, pausar, volver a una release, promover, migrar, backup). En el computador también administra: crear apps y proyectos, editar el registro, variables, entornos, restaurar y copiar bases. Éxito: en dos segundos se sabe si algo está mal, y en pocos clics se arregla con la misma seguridad que en la terminal.

## Positioning

No es un PaaS ni un panel genérico de hosting: es la cara visual de la CLI `hangar`. Cada acción muestra el comando exacto que va a correr, todo queda en la auditoría con usuario e IP, y el panel nunca hace nada que `hangar` no haga. Vive solo dentro de Tailscale.

## Operating Context

- Escritorio (revisión y administración) y celular (operación ante incidentes; la administración queda para el computador, D-086).
- Llega desde alertas por email o Telegram de `hangar doctor --alert`, o desde los workflows de GitHub Actions.
- Convive con la terminal: los mismos nombres (`app@entorno`, `proyecto/componente@entorno`), releases `YYYYMMDD-HHMMSS-<sha7>` y comandos.

## Capabilities and Constraints

- Angular 22 (zoneless, signals, componentes standalone), sin librerías de UI ni de animación; CSS propio.
- CSP estricta: solo recursos propios (sin fuentes, scripts ni imágenes externas).
- Roles lector, operador y admin; acciones delicadas piden código TOTP (válido 5 minutos) y escribir el nombre en entornos protegidos.
- Tema claro y oscuro (respeta la preferencia del sistema), `prefers-reduced-motion`.
- Términos del producto: app, proyecto, componente, entorno (prod, qa, demo, dev), release, deploy, promover, rollback, migración, snapshot, backup, registro, protegido.
- Textos al usuario en español.

## Brand Commitments

Nombre: Hangar (by The Difference). No hay guía de marca: la identidad visual de Hangar es libre, incluido el color.

## Evidence on Hand

Modo demo con datos de ejemplo (`npm run panel:demo`, `packages/panel-api/src/demo.ts`). No hay métricas de uso ni usuarios externos: no inventar testimonios ni cifras.

## Product Principles

1. El estado primero: lo que está mal se ve antes que lo que está bien.
2. Nada oculto: cada acción dice qué comando corre y queda registrada.
3. Seguro por defecto: lo destructivo cuesta un paso más y nunca pesa lo mismo que lo inocuo.
4. Una herramienta, no una vitrina: la interfaz desaparece detrás de la tarea.

## Accessibility & Inclusion

WCAG 2.2 AA como piso: contraste de texto 4,5:1, foco visible, todo operable con teclado y estado nunca comunicado solo por color.
