// Servidor de pruebas. Uso: npm run vm -- <comando> [args]
//
// Dos modos:
//   - Multipass (por defecto): una VM Ubuntu 24.04 local con el repo montado.
//   - VPS por SSH: si existe HANGAR_TEST_HOST=<ip>. Para un VPS desechable con Ubuntu 24.04 y acceso
//     por llave como root o ubuntu. El repo se copia por SSH en vez de montarse y no hay snapshots:
//     cuando una prueba necesita un servidor limpio, hay que reinstalar el sistema desde el panel
//     del proveedor (ver docs/pruebas-vps.md). HANGAR_TEST_HOST2 es el segundo servidor (M8).
//     HANGAR_TEST_KEY indica la llave privada si no es la de siempre.
//
//   up                 crea o arranca la VM (VPS: prepara el usuario ubuntu y copia el repo)
//   fresh              servidor limpio (Multipass: VM nueva; VPS: comprueba que no tenga hangar)
//   sync               VPS: vuelve a copiar el repo (Multipass: no hace nada, está montado)
//   install [modo]     compila y ejecuta installer/install.sh (por defecto --fresh)
//   snapshot [nombre]  guarda un snapshot (por defecto "instalado"; VPS: no hace nada)
//   restore [nombre]   vuelve al snapshot (VPS: instala si hace falta; exige que no haya apps)
//   destroy            borra la VM (VPS: no hace nada; se borra desde el proveedor)
//   ssh                abre una shell
//   exec <comando...>  ejecuta un comando en la carpeta del repo
//   ip                 muestra la IP
//
// Escrito en Node para que funcione igual en Windows, macOS y Linux.
import { Buffer } from 'node:buffer';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { create } from 'tar';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VM = process.env.HANGAR_VM_NAME ?? 'hangar';
const VM2 = process.env.HANGAR_VM2_NAME ?? 'hangar-m8b';
const MOUNT = '/home/ubuntu/hangar';
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

// ---------------------------------------------------------------------------- modo VPS (SSH)

const SSH_MODE = Boolean(process.env.HANGAR_TEST_HOST);
const HOST = VM === VM2 ? process.env.HANGAR_TEST_HOST2 : process.env.HANGAR_TEST_HOST;

function fail(message, code = 1) {
  console.error(message);
  process.exit(code);
}

if (SSH_MODE) {
  if (!HOST) fail(`Modo VPS: falta HANGAR_TEST_HOST2 con la IP del segundo servidor (para ${VM}).`, 2);
  const m = IPV4.exec(HOST);
  if (!m || m.slice(1).some((n) => Number(n) > 255)) fail(`HANGAR_TEST_HOST debe ser una IPv4 (los dominios de prueba usan sslip.io): "${HOST}"`, 2);
}

/** Comillas simples de shell para el lado remoto (ssh une los argumentos en una sola línea). */
const shq = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;

function sshArgs(user, extra = []) {
  const key = process.env.HANGAR_TEST_KEY;
  return [
    '-o', 'BatchMode=yes',
    // Servidor desechable que se reinstala: su llave de host cambia cada vez.
    '-o', 'StrictHostKeyChecking=no',
    '-o', 'UserKnownHostsFile=/dev/null',
    '-o', 'LogLevel=ERROR',
    '-o', 'ConnectTimeout=15',
    ...(key ? ['-i', key, '-o', 'IdentitiesOnly=yes'] : []),
    ...extra,
    `${user}@${HOST}`,
  ];
}

/** Línea remota: entra a la carpeta del repo (si existe) y ejecuta los argumentos tal cual. */
function remoteLine(args, cwd = MOUNT) {
  return `cd ${shq(cwd)} 2>/dev/null || cd ~; ${args.map(shq).join(' ')}`;
}

function ssh(args, { user = 'ubuntu', input, capture = false } = {}) {
  const r = spawnSync('ssh', [...sshArgs(user), remoteLine(args)], {
    input,
    stdio: [input === undefined ? 'ignore' : 'pipe', capture ? 'pipe' : 'inherit', capture ? 'pipe' : 'inherit'],
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error && r.error.code === 'ENOENT') fail('No se encontró el cliente ssh en el PATH.', 127);
  return r;
}

/** Asegura el usuario ubuntu con sudo y las mismas llaves que root (como en Multipass). */
function bootstrap() {
  if (ssh(['true'], { capture: true }).status === 0) return;
  console.log(`Preparando ${HOST}: usuario ubuntu con sudo y las llaves de root…`);
  const script = [
    'set -eu',
    'id ubuntu >/dev/null 2>&1 || useradd -m -s /bin/bash -G sudo ubuntu',
    'install -d -m 700 -o ubuntu -g ubuntu /home/ubuntu/.ssh',
    'install -m 600 -o ubuntu -g ubuntu /root/.ssh/authorized_keys /home/ubuntu/.ssh/authorized_keys',
    "printf 'ubuntu ALL=(ALL) NOPASSWD:ALL\\n' > /etc/sudoers.d/90-hangar-test",
    'chmod 440 /etc/sudoers.d/90-hangar-test',
    'visudo -cq',
  ].join('\n');
  const r = ssh(['bash', '-s'], { user: 'root', input: script, capture: true });
  if (r.status !== 0) fail(`No se pudo entrar como root ni como ubuntu a ${HOST}:\n${r.stderr}`);
  if (ssh(['true'], { capture: true }).status !== 0) fail(`El usuario ubuntu de ${HOST} sigue sin acceso por SSH.`);
}

const SKIP = new Set(['node_modules', '.git', 'coverage']);
const SKIP_PATHS = new Set(['dev/keys', 'dev/.vm']);

/** Copia el repo (con dist/) a /home/ubuntu/hangar por SSH. */
async function sync() {
  const chunks = [];
  const filter = (p) => {
    const rel = p.replaceAll('\\', '/').replace(/^\.\//, '');
    if (rel.split('/').some((part) => SKIP.has(part))) return false;
    return ![...SKIP_PATHS].some((s) => rel === s || rel.startsWith(`${s}/`));
  };
  for await (const c of create({ gzip: true, cwd: root, portable: true, filter }, ['.'])) chunks.push(Buffer.from(c));
  const line = [
    'set -e',
    `sudo rm -rf ${shq(`${MOUNT}.new`)}`,
    `mkdir -p ${shq(`${MOUNT}.new`)}`,
    `tar -xzf - -C ${shq(`${MOUNT}.new`)} 2>/dev/null`,
    `sudo rm -rf ${shq(MOUNT)}`,
    `mv ${shq(`${MOUNT}.new`)} ${shq(MOUNT)}`,
  ].join(' && ');
  const r = spawnSync('ssh', [...sshArgs('ubuntu'), line], { input: Buffer.concat(chunks), stdio: ['pipe', 'inherit', 'inherit'], maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) fail(`No se pudo copiar el repo a ${HOST}.`);
  console.log(`Repo copiado a ${HOST}:${MOUNT} (${Math.round(Buffer.concat(chunks).length / 1024)} KB).`);
}

/** Estado del VPS: si tiene hangar y si quedaron apps de una prueba anterior. */
function remoteState() {
  const r = ssh(['bash', '-c', 'test -e /opt/hangar/current && echo instalado || echo limpio; sudo ls /etc/hangar/apps 2>/dev/null | grep -c "\\.yml$" || true; sudo ls /srv/hangar/apps 2>/dev/null | wc -l'], {
    capture: true,
  });
  if (r.status !== 0) fail(`No se pudo consultar ${HOST}:\n${r.stderr}`);
  const [installed, apps, dirs] = r.stdout.trim().split('\n');
  return { installed: installed === 'instalado', apps: Number(apps) + Number(dirs) };
}

const REINSTALL = (what) =>
  `${HOST} ${what}: reinstala Ubuntu 24.04 desde el panel del proveedor (con tu llave SSH) y vuelve a correr la prueba. Ver docs/pruebas-vps.md.`;

// ---------------------------------------------------------------------------- modo Multipass

function multipass(args, { capture = false, allowFail = false } = {}) {
  const r = spawnSync('multipass', args, { stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit', encoding: 'utf8' });
  if (r.error && r.error.code === 'ENOENT') {
    fail('Multipass no está instalado. Instálalo desde https://multipass.run, o usa un VPS de prueba con HANGAR_TEST_HOST=<ip> (ver docs/pruebas-vps.md).', 127);
  }
  if (r.status !== 0 && !allowFail) {
    if (capture) process.stderr.write(r.stderr ?? '');
    fail(`multipass ${args.join(' ')} falló (código ${r.status})`, r.status ?? 1);
  }
  return r;
}

function info() {
  const r = multipass(['info', VM, '--format', 'json'], { capture: true, allowFail: true });
  if (r.status !== 0) return null;
  const data = JSON.parse(r.stdout);
  return data.info?.[VM] ?? null;
}

function vmIp() {
  if (SSH_MODE) return HOST;
  const i = info();
  const ip = i?.ipv4?.[0];
  if (!ip) fail(`La VM ${VM} no está corriendo o no tiene IP.`);
  return ip;
}

function hasMount(i) {
  return Object.values(i?.mounts ?? {}).length > 0;
}

/** El repo se ve dentro de la VM (Multipass a veces no reactiva el montaje al arrancar). */
function mountWorks() {
  return multipass(['exec', VM, '--', 'test', '-f', `${MOUNT}/package.json`], { capture: true, allowFail: true }).status === 0;
}

/** Arranca la VM y deja el repo montado: si el montaje quedó roto, lo vuelve a hacer. */
function startVm() {
  const r = multipass(['start', VM], { allowFail: true });
  if (r.status !== 0 && info()?.state !== 'Running') fail(`multipass start ${VM} falló (código ${r.status})`, r.status ?? 1);
  if (mountWorks()) return;
  console.log(`El repo no se ve en ${VM}:${MOUNT}: se vuelve a montar.`);
  multipass(['umount', `${VM}:${MOUNT}`], { capture: true, allowFail: true });
  const m = multipass(['mount', root, `${VM}:${MOUNT}`], { allowFail: true });
  if (m.status !== 0 || !mountWorks()) fail('No se pudo montar el repo. En Windows ejecuta antes: multipass set local.privileged-mounts=true', m.status || 1);
}

async function up() {
  if (SSH_MODE) {
    bootstrap();
    await sync();
    console.log(`VPS listo. IP: ${HOST}. Repo en ${MOUNT}.`);
    return;
  }
  let i = info();
  if (!i) {
    console.log(`Creando la VM ${VM} (Ubuntu 24.04, 2 CPU, 4 GB, 20 GB)…`);
    multipass(['launch', '24.04', '--name', VM, '--cpus', '2', '--memory', '4G', '--disk', '20G']);
    i = info();
  } else if (i.state !== 'Running') {
    startVm();
    i = info();
  }
  if (!hasMount(i)) {
    console.log(`Montando ${root} en ${VM}:${MOUNT}…`);
    const r = multipass(['mount', root, `${VM}:${MOUNT}`], { allowFail: true });
    if (r.status !== 0) fail('No se pudo montar el repo. En Windows ejecuta antes: multipass set local.privileged-mounts=true', r.status ?? 1);
  }
  console.log(`VM lista. IP: ${vmIp()}. Repo en ${MOUNT}.`);
}

async function fresh() {
  if (SSH_MODE) {
    bootstrap();
    if (remoteState().installed) fail(REINSTALL('ya tiene hangar instalado y esta prueba necesita un servidor limpio'));
    await sync();
    console.log(`VPS limpio. IP: ${HOST}.`);
    return;
  }
  multipass(['delete', '--purge', VM], { allowFail: true });
  await up();
}

function build() {
  const r = spawnSync(process.execPath, [path.join(root, 'dev', 'build.mjs')], { stdio: 'inherit', cwd: root });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

/** Ejecuta el instalador y guarda en dev/keys/<vm>/ las llaves privadas que muestra una sola vez. */
async function install(args) {
  build();
  if (SSH_MODE) {
    bootstrap();
    await sync();
  }
  const ip = vmIp();
  const mode = args.find((a) => a.startsWith('--')) ? args : ['--fresh', ...args];
  const remote = ['sudo', 'bash', `${MOUNT}/installer/install.sh`, ...mode];
  if (!mode.includes('--config')) remote.push('--config', `${MOUNT}/dev/server.dev.yml`);
  console.log(`Instalando en ${VM} (${ip}): ${mode.join(' ')}`);
  const [file, argv] = SSH_MODE ? ['ssh', [...sshArgs('ubuntu'), remoteLine(remote)]] : ['multipass', ['exec', VM, '--', ...remote]];
  const out = await new Promise((resolve) => {
    const child = spawn(file, argv, { stdio: ['ignore', 'pipe', 'inherit'] });
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d.toString();
      process.stdout.write(d);
    });
    child.on('close', (code) => resolve({ code, buf }));
  });
  const keys = [...out.buf.matchAll(/HANGAR_KEY (standard|protected)\r?\n(-----BEGIN OPENSSH PRIVATE KEY-----[\s\S]*?-----END OPENSSH PRIVATE KEY-----)/g)];
  if (keys.length > 0) {
    // Una carpeta por VM: instalar en una VM secundaria no pisa las llaves de la principal.
    await mkdir(path.join(root, 'dev', 'keys', VM), { recursive: true });
    for (const [, scope, key] of keys) {
      const file = path.join(root, 'dev', 'keys', VM, `deploy-${scope}`);
      await writeFile(file, key.replaceAll('\r\n', '\n') + '\n', { mode: 0o600 });
      // En Windows, mode no cambia los permisos y OpenSSH ignora una llave que otros usuarios pueden leer.
      if (process.platform === 'win32') {
        const acl = spawnSync('icacls', [file, '/inheritance:r', '/grant:r', `${userInfo().username}:F`], { encoding: 'utf8' });
        if (acl.status !== 0) fail(`No se pudieron restringir los permisos de ${file}: ${acl.stderr || acl.stdout}`);
      }
      console.log(`Llave ${scope} guardada en dev/keys/${VM}/deploy-${scope}`);
    }
  }
  return out.code ?? 1;
}

/** VPS: sin snapshots. Sirve un servidor limpio o con hangar y sin apps; si hay apps, pide reinstalar. */
async function restoreVps() {
  bootstrap();
  const st = remoteState();
  if (st.apps > 0) fail(REINSTALL(`tiene apps de una prueba anterior (${st.apps})`));
  // Instala o actualiza al código actual (idempotente).
  const code = await install(['--fresh']);
  if (code !== 0) process.exit(code);
  console.log(`${HOST} listo en el estado "instalado".`);
}

const [command, ...rest] = process.argv.slice(2);
switch (command) {
  case 'up':
    await up();
    break;
  case 'fresh':
    await fresh();
    break;
  case 'sync':
    if (SSH_MODE) {
      bootstrap();
      await sync();
    }
    break;
  case 'install':
    process.exit(await install(rest));
    break;
  case 'snapshot': {
    const name = rest[0] ?? 'instalado';
    if (SSH_MODE) {
      console.log(`Modo VPS: sin snapshots (${name}). Cada archivo de prueba parte de un servidor sin apps.`);
      break;
    }
    multipass(['stop', VM]);
    // Un snapshot con el mismo nombre se reemplaza (Multipass no deja sobrescribirlo).
    multipass(['delete', '--purge', `${VM}.${name}`], { capture: true, allowFail: true });
    multipass(['snapshot', VM, '--name', name]);
    startVm();
    console.log(`Snapshot ${name} guardado.`);
    break;
  }
  case 'restore': {
    if (SSH_MODE) {
      await restoreVps();
      break;
    }
    const name = rest[0] ?? 'instalado';
    multipass(['stop', VM], { allowFail: true });
    multipass(['restore', `${VM}.${name}`, '--destructive']);
    startVm();
    console.log(`VM restaurada a ${name}.`);
    break;
  }
  case 'destroy':
    if (SSH_MODE) {
      console.log(`Modo VPS: ${HOST} no se borra desde aquí. Bórralo o reinstálalo desde el panel del proveedor.`);
      break;
    }
    multipass(['delete', '--purge', VM], { allowFail: true });
    console.log(`VM ${VM} eliminada.`);
    break;
  case 'ssh':
    if (SSH_MODE) {
      bootstrap();
      spawnSync('ssh', ['-t', ...sshArgs('ubuntu')], { stdio: 'inherit' });
      break;
    }
    multipass(['shell', VM]);
    break;
  case 'exec': {
    if (rest.length === 0) fail('Uso: npm run vm -- exec <comando...>', 2);
    if (SSH_MODE) {
      const r = ssh(rest);
      process.exit(r.status ?? 1);
    }
    // En Windows, multipass exec pierde las comillas: la línea viaja en base64 (dev/vm-run.sh).
    const line = Buffer.from(rest.map(shq).join(' ')).toString('base64');
    const r = multipass(['exec', VM, '--working-directory', MOUNT, '--', 'bash', `${MOUNT}/dev/vm-run.sh`, line], { allowFail: true });
    process.exit(r.status ?? 1);
    break;
  }
  case 'ip':
    console.log(vmIp());
    break;
  default:
    fail('Uso: npm run vm -- up | fresh | sync | install [--fresh|--adopt|--upgrade] | snapshot [nombre] | restore [nombre] | destroy | ssh | exec <comando> | ip', 2);
}
