// VM de pruebas con Multipass. Uso: npm run vm -- <comando> [args]
//
//   up                 crea (o arranca) la VM Ubuntu 24.04 con el repo montado en /home/ubuntu/hangar
//   install [modo]     compila y ejecuta installer/install.sh dentro de la VM (por defecto --fresh)
//   snapshot [nombre]  detiene la VM y guarda un snapshot (por defecto "instalado")
//   restore [nombre]   vuelve al snapshot y arranca la VM
//   destroy            borra la VM
//   ssh                abre una shell en la VM
//   exec <comando...>  ejecuta un comando en la VM, en la carpeta del repo
//   ip                 muestra la IP de la VM
//
// Escrito en Node para que funcione igual en Windows, macOS y Linux.
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VM = process.env.HANGAR_VM_NAME ?? 'hangar';
const MOUNT = '/home/ubuntu/hangar';

function multipass(args, { capture = false, allowFail = false } = {}) {
  const r = spawnSync('multipass', args, { stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit', encoding: 'utf8' });
  if (r.error && r.error.code === 'ENOENT') {
    console.error('Multipass no está instalado. Instálalo desde https://multipass.run y vuelve a intentar.');
    process.exit(127);
  }
  if (r.status !== 0 && !allowFail) {
    if (capture) process.stderr.write(r.stderr ?? '');
    console.error(`multipass ${args.join(' ')} falló (código ${r.status})`);
    process.exit(r.status ?? 1);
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
  const i = info();
  const ip = i?.ipv4?.[0];
  if (!ip) {
    console.error(`La VM ${VM} no está corriendo o no tiene IP.`);
    process.exit(1);
  }
  return ip;
}

function hasMount(i) {
  return Object.values(i?.mounts ?? {}).length > 0;
}

async function up() {
  let i = info();
  if (!i) {
    console.log(`Creando la VM ${VM} (Ubuntu 24.04, 2 CPU, 4 GB, 20 GB)…`);
    multipass(['launch', '24.04', '--name', VM, '--cpus', '2', '--memory', '4G', '--disk', '20G']);
    i = info();
  } else if (i.state !== 'Running') {
    multipass(['start', VM]);
    i = info();
  }
  if (!hasMount(i)) {
    console.log(`Montando ${root} en ${VM}:${MOUNT}…`);
    const r = multipass(['mount', root, `${VM}:${MOUNT}`], { allowFail: true });
    if (r.status !== 0) {
      console.error('No se pudo montar el repo. En Windows ejecuta antes: multipass set local.privileged-mounts=true');
      process.exit(r.status ?? 1);
    }
  }
  console.log(`VM lista. IP: ${vmIp()}. Repo en ${MOUNT}.`);
}

function build() {
  const r = spawnSync(process.execPath, [path.join(root, 'dev', 'build.mjs')], { stdio: 'inherit', cwd: root });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

/** Ejecuta el instalador y guarda en dev/keys/ las llaves privadas que muestra una sola vez. */
async function install(args) {
  build();
  const ip = vmIp();
  const mode = args.find((a) => a.startsWith('--')) ? args : ['--fresh', ...args];
  const cmd = ['exec', VM, '--', 'sudo', 'bash', `${MOUNT}/installer/install.sh`, ...mode];
  if (!mode.includes('--config')) cmd.push('--config', `${MOUNT}/dev/server.dev.yml`);
  console.log(`Instalando en ${VM} (${ip}): ${mode.join(' ')}`);
  const out = await new Promise((resolve) => {
    const child = spawn('multipass', cmd, { stdio: ['inherit', 'pipe', 'inherit'] });
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d.toString();
      process.stdout.write(d);
    });
    child.on('close', (code) => resolve({ code, buf }));
  });
  const keys = [...out.buf.matchAll(/HANGAR_KEY (standard|protected)\r?\n(-----BEGIN OPENSSH PRIVATE KEY-----[\s\S]*?-----END OPENSSH PRIVATE KEY-----)/g)];
  if (keys.length > 0) {
    await mkdir(path.join(root, 'dev', 'keys'), { recursive: true });
    for (const [, scope, key] of keys) {
      const file = path.join(root, 'dev', 'keys', `deploy-${scope}`);
      await writeFile(file, key.replaceAll('\r\n', '\n') + '\n', { mode: 0o600 });
      console.log(`Llave ${scope} guardada en dev/keys/deploy-${scope}`);
    }
  }
  process.exit(out.code ?? 1);
}

const [command, ...rest] = process.argv.slice(2);
switch (command) {
  case 'up':
    await up();
    break;
  case 'install':
    await install(rest);
    break;
  case 'snapshot': {
    const name = rest[0] ?? 'instalado';
    multipass(['stop', VM]);
    multipass(['snapshot', VM, '--name', name]);
    multipass(['start', VM]);
    console.log(`Snapshot ${name} guardado.`);
    break;
  }
  case 'restore': {
    const name = rest[0] ?? 'instalado';
    multipass(['stop', VM], { allowFail: true });
    multipass(['restore', `${VM}.${name}`, '--destructive']);
    multipass(['start', VM]);
    console.log(`VM restaurada a ${name}.`);
    break;
  }
  case 'destroy':
    multipass(['delete', '--purge', VM], { allowFail: true });
    console.log(`VM ${VM} eliminada.`);
    break;
  case 'ssh':
    multipass(['shell', VM]);
    break;
  case 'exec': {
    if (rest.length === 0) {
      console.error('Uso: npm run vm -- exec <comando...>');
      process.exit(2);
    }
    const r = multipass(['exec', VM, '--working-directory', MOUNT, '--', ...rest], { allowFail: true });
    process.exit(r.status ?? 1);
    break;
  }
  case 'ip':
    console.log(vmIp());
    break;
  default:
    console.error('Uso: npm run vm -- up | install [--fresh|--adopt|--upgrade] | snapshot [nombre] | restore [nombre] | destroy | ssh | exec <comando> | ip');
    process.exit(2);
}
