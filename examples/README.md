# Proyectos de ejemplo

Sirven para probar Hangar en la VM y, en M9, con repos de GitHub reales.

| Carpeta | Qué prueba |
| --- | --- |
| `demo-api` | API sola con MySQL, migraciones SQL, `/health` que revisa la base y una ruta de subida (`/api/archivos`) |
| `demo-fallida` | `/health` que falla (rollback automático) y una migración con error |
| `demo-web` | Angular 22 mínimo (`build: true`, salida `dist/demo-web/browser`) que lee `assets/config.json` y llama a la API |
| `demo-web-prebuilt` | Web con `www/` ya compilado (`build: false`) que lee `assets/config.json` |
| `registry/` | Registros de ejemplo para la VM. `{{ip}}` se reemplaza por la IP de la VM (dominios `*.sslip.io`) |

En M9 cada carpeta se copia a un repo propio de GitHub con el workflow que muestra `hangar ci setup`.
