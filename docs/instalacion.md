# Instalar hangar en tu VPS

Guía corta para instalar hangar en un servidor, tenga o no otras apps corriendo, y desplegar una primera app. El detalle de cada comando está en [uso.md](uso.md).

## Qué necesitas

- Un VPS con **Ubuntu 22.04 o 24.04** y un usuario con `sudo` (o root) al que entres con **llave SSH**.
- Un **subdominio** que apunte a la IP del VPS (registro `A`), para la app de prueba.
- Acceso al repo de hangar en GitHub y un repo con la app que quieres desplegar.

Hangar convive con lo que ya hay en el servidor: no toca tus sitios de Nginx, tus bases de MySQL, tu Node ni tu PM2. Si un nombre ya está en uso, se detiene y te pide otro.

## 1. Antes de empezar

1. **Saca un snapshot o backup del VPS** en tu proveedor. Es tu forma de volver atrás.
2. Abre **dos sesiones SSH** y deja una sin tocar hasta el final. Si el cambio de SSH te deja fuera, esa sesión te deja arreglarlo.
3. Si te conectas a MySQL **desde fuera** (tu PC con Workbench o DBeaver, u otro servidor), anótalo: el firewall cierra el puerto 3306 hacia fuera (paso 4).

## 2. Descargar hangar

1. En GitHub, en el repo de hangar, entra a **Releases** y descarga `hangar-<versión>.tar.gz` y `SHA256SUMS`.
2. Cópialos al VPS desde tu PC:

   ```bash
   scp hangar-<versión>.tar.gz SHA256SUMS tu-usuario@IP-DEL-VPS:~
   ```

3. En el VPS, comprueba el archivo y descomprímelo:

   ```bash
   sha256sum -c SHA256SUMS --ignore-missing      # debe decir: OK
   tar -xzf hangar-<versión>.tar.gz
   ```

## 3. Ver qué haría, sin cambiar nada

```bash
sudo ./hangar-<versión>/installer/install.sh --dry-run
```

Lee lo que muestra: lista lo que instalaría, crearía y cambiaría. Si algo no te convence, detente aquí; no se ha cambiado nada.

> Para poder mostrarte todo, el `--dry-run` descarga el Node de hangar en una carpeta temporal y la borra al terminar. No instala nada.

Revisa en especial la sección **SSH**: muestra el archivo que escribiría, o avisa que no toca SSH si tu usuario no tiene llave SSH (así no te deja fuera).

## 4. Instalar

```bash
sudo ./hangar-<versión>/installer/install.sh
```

Te pregunta:

| Pregunta | Qué responder |
| --- | --- |
| Nombre corto del servidor | Un nombre para reconocerlo, por ejemplo `vps1` |
| Usuario administrador | **El usuario con el que ya entras**. Si escribes uno nuevo, se crea con tus llaves |
| Email | Tu correo: lo usa Let's Encrypt para los certificados |
| Zona horaria | Enter para `America/Santiago` |
| Repo de hangar en GitHub | `owner/nombre` del repo de hangar, por ejemplo `VictorFaun/hangar` |

Mientras instala, **copia y guarda en un lugar seguro** lo que el instalador muestra una sola vez:

- Las dos **llaves privadas de deploy** (`standard` y `protected`). Van como secrets en GitHub (paso 6). Si las pierdes: `sudo hangar ci rotate-keys`.
- El valor de **`KNOWN_HOSTS`**, también para GitHub.

Al final corre `hangar doctor`, que revisa todo. Lo que aparezca con ✗ te dice qué falta y cómo arreglarlo.

Qué cambia en el servidor, además de agregar lo suyo:

- **SSH**: solo si tu usuario administrador entra con llave. Las contraseñas se apagan solo si ninguna cuenta depende de ellas, y si root entra hoy con contraseña, sigue igual. Si no tienes llave, SSH no se toca.
- **Firewall (UFW)**: quedan abiertos 22, 80, 443 y los puertos (TCP y UDP) que hoy usan tus apps. MySQL (3306) queda cerrado hacia fuera. Para abrir otro: `sudo ufw allow <puerto>/tcp` (o `/udp`).
- **Nginx** se recarga, sin cortar lo que ya sirve.

Puedes correr el instalador las veces que quieras: si todo está bien, dice "Sin cambios".

### Si el repo de hangar es privado

- Guarda un token de GitHub de solo lectura (permiso *Contents: read* sobre el repo de hangar) para que funcionen las actualizaciones:

  ```bash
  sudo install -m 600 /dev/null /etc/hangar/secrets/github.token
  sudo nano /etc/hangar/secrets/github.token      # pega el token
  ```

- En GitHub, en el repo de hangar: **Settings → Actions → General → Access**, elige "Accessible from repositories owned by the user". Sin esto, los repos de tus apps no pueden usar los workflows de hangar.

## 5. Crear la app

Una web estática:

```bash
sudo hangar new prueba --type static --repo tu-usuario/tu-repo \
  --env prod=prueba.tudominio.cl:main --apply
```

Una API con base de datos:

```bash
sudo hangar new mi-api --type api --repo tu-usuario/mi-api --migrations sql \
  --env prod=api.tudominio.cl:main --apply
```

Si la base de datos ya existe en el servidor, hangar te avisa y sugiere otro nombre. Agrégalo con `--database prod=<nombre>`.

Sin opciones (`sudo hangar new prueba`), hangar te hace las preguntas una por una. `--apply` crea la carpeta, el sitio de Nginx y el certificado HTTPS.

## 6. Conectar GitHub

```bash
sudo hangar ci setup prueba
```

Muestra dos cosas:

1. El **workflow**: cópialo en el repo de la app, en `.github/workflows/`.
2. Los **secrets** que van en GitHub (repo de la app → Settings → Secrets and variables → Actions): la IP, el puerto, `KNOWN_HOSTS` y la llave de deploy del paso 4.

Haz un push a la rama `main`: GitHub Actions compila y despliega. Puedes seguirlo con:

```bash
sudo hangar status
sudo hangar logs prueba@prod
```

## Si algo sale mal

- **El instalador se detuvo**: el mensaje dice qué encontró y qué hacer. Corrige y vuelve a correrlo; retoma donde quedó.
- **Te quedaste sin SSH**: usa la sesión que dejaste abierta, o la consola web de tu proveedor.
- **Quieres deshacer todo**: restaura el snapshot del paso 1.
- **Revisión general**: `sudo hangar doctor`.
