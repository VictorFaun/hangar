# Proyectos de ejemplo

Sirven para probar Hangar en la VM y, en M9, con repos de GitHub reales.

| Carpeta | Qué prueba |
| --- | --- |
| `demo-api` | API sola con MySQL, migraciones SQL, `/health` que revisa la base y una ruta de subida (`/api/archivos`) |
| `demo-fallida` | `/health` que falla (rollback automático) y una migración con error |
| `demo-web-prebuilt` | Web con `www/` ya compilado (`build: false`) que lee `assets/config.json` |
| `registry/` | Registros de ejemplo para la VM. `{{ip}}` se reemplaza por la IP de la VM (dominios `*.sslip.io`) |

`demo-web` (Angular con `build: true`) se agrega junto con los workflows reutilizables.
