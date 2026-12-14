# Cambios de Hangar

Formato: una sección por versión, de la más nueva a la más antigua. `hangar self-update --check`
muestra las secciones entre la versión activa y la nueva.

## 0.1.0 – sin publicar

- Primera versión de la Etapa 1: instalador, registro de apps, `apply`, deploy con `ci-gate`,
  migraciones, Nginx avanzado y workflows reutilizables.
- Operación: backups diarios con copia externa cifrada, `doctor --alert` por email y Telegram,
  `status`, `logs`, `cleanup`, `module`, `config push|restore`, `backup restore --all`,
  `self-update` con `--check` y `--rollback`, y migraciones de configuración.
