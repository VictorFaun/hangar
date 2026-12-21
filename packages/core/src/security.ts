/**
 * Medidas de seguridad del servidor (D-112): entrar por SSH solo con llave, root sin contraseña,
 * límite de intentos de SSH, firewall, fail2ban y actualizaciones automáticas.
 *
 * Cada una se elige en `server.yml` (`security.<medida>: true | false`) con `hangar security set`
 * o desde el panel. Sin valor, hangar hace lo recomendado sin dejar a nadie fuera (D-099, D-105):
 * es lo que hacía siempre el instalador. Lo usan el instalador (`internal security`), la CLI y el panel.
 *
 * Nunca se aplica un cambio que deje al admin sin poder entrar por SSH.
 */
import path from 'node:path';
import { audited } from './audit';
import { loadConfig } from './config/load';
import type { ServerConfig } from './config/types';
import { ForbiddenError, HangarError, InvalidInputError } from './errors';
import { exists, readText, remove, writeFile } from './fsx';
import { commitEtc } from './gitconfig';
import { APPS_USER, DEPLOY_USER } from './naming';
import { readServerDoc, writeServerDoc } from './registry';
import { mutate, mutateOk, query, type Sys } from './sys';

export const MEASURES = ['ssh_keys_only', 'ssh_root_key_only', 'ssh_max_tries', 'firewall', 'fail2ban', 'auto_updates'] as const;
export type MeasureId = (typeof MEASURES)[number];
export type MeasureSetting = 'auto' | 'on' | 'off';
export const MEASURE_SETTINGS: readonly MeasureSetting[] = ['on', 'off', 'auto'];
type SshId = 'ssh_keys_only' | 'ssh_root_key_only' | 'ssh_max_tries';
const SSH_IDS: readonly MeasureId[] = ['ssh_keys_only', 'ssh_root_key_only', 'ssh_max_tries'];

export type MeasureGroup = 'ssh' | 'network' | 'system';

export interface MeasureText {
  group: MeasureGroup;
  title: string;
  /** Qué hace, en palabras simples. */
  what: string;
  /** Por qué se recomienda. */
  why: string;
  /** Lo que conviene saber antes de activarla. */
  caution: string;
}

export const MEASURE_TEXT: Record<MeasureId, MeasureText> = {
  ssh_keys_only: {
    group: 'ssh',
    title: 'Entrar por SSH solo con llave',
    what: 'Apaga la entrada por SSH con contraseña. Solo entra quien tiene su llave pública guardada en el servidor.',
    why: 'Desde internet prueban contraseñas todo el día contra el puerto SSH. Con la contraseña apagada, adivinarla no sirve de nada.',
    caution:
      'Antes de activarla, agrega tu llave pública y comprueba en otra ventana que entras con ella. Los programas que entran con contraseña (WinSCP, por ejemplo) dejan de funcionar hasta que les configures la llave.',
  },
  ssh_root_key_only: {
    group: 'ssh',
    title: 'root no entra por SSH con contraseña',
    what: 'root solo puede entrar por SSH con llave, si tiene una. Para administrar se entra con tu usuario y se usa sudo.',
    why: 'root es el usuario que todos prueban, porque ya conocen el nombre. Así solo les queda adivinar también el usuario.',
    caution:
      'Si hoy entras como root con contraseña, por SSH o desde una terminal web del proveedor que use SSH, dejarás de poder hacerlo. La consola de emergencia del proveedor normalmente no usa SSH y sigue funcionando.',
  },
  ssh_max_tries: {
    group: 'ssh',
    title: 'Máximo 3 intentos por conexión SSH',
    what: 'Cierra la conexión SSH después de 3 intentos fallidos (lo normal son 6).',
    why: 'Hace más lento probar contraseñas o llaves. No afecta a quien entra bien.',
    caution: 'Si tu PC tiene muchas llaves, el cliente SSH puede gastar los intentos antes de llegar a la correcta: elige la llave con ssh -i.',
  },
  firewall: {
    group: 'network',
    title: 'Firewall (ufw)',
    what: 'Bloquea las conexiones desde internet a todos los puertos salvo SSH, 80 y 443, y los que ya estaban en uso cuando se activó.',
    why: 'Una base de datos o una app que escucha en un puerto queda protegida aunque se configure mal.',
    caution: 'Al activarlo, los puertos que ya usan otras apps quedan abiertos para no cortarlas, salvo MySQL. Apagarlo deja expuesto a internet todo lo que escucha fuera del servidor.',
  },
  fail2ban: {
    group: 'network',
    title: 'fail2ban',
    what: 'Bloquea por un rato las IPs que fallan muchas veces: 5 intentos de SSH fallidos bloquean 1 hora y quien abusa del límite de Nginx queda fuera 10 minutos.',
    why: 'Frena a los robots que prueban contraseñas y a los que abusan de tus apps.',
    caution: 'Si te equivocas muchas veces con la contraseña, tu propia IP queda bloqueada una hora. Se desbloquea con sudo fail2ban-client set sshd unbanip <ip>.',
  },
  auto_updates: {
    group: 'system',
    title: 'Actualizaciones de seguridad automáticas',
    what: 'Ubuntu instala solo, cada día, las actualizaciones de seguridad (unattended-upgrades).',
    why: 'Los fallos de seguridad conocidos se corrigen sin que tengas que entrar al servidor.',
    caution: 'De vez en cuando una actualización reinicia por unos segundos un servicio del sistema, como Nginx o MySQL.',
  },
};

export interface MeasureInfo extends MeasureText {
  id: MeasureId;
  /** Lo elegido en server.yml: auto es lo recomendado sin dejar a nadie fuera. */
  setting: MeasureSetting;
  /** Si hoy está funcionando en el servidor. */
  active: boolean;
  /** Por qué no está activa, o lo que falta para activarla. */
  note?: string;
}

export interface SecurityStatus {
  server: string;
  admin: string;
  admin_has_keys: boolean;
  measures: MeasureInfo[];
}

export interface SecurityChange {
  measure: MeasureId;
  setting: MeasureSetting;
  active_before: boolean;
  active_after: boolean;
  /** Lo que va a hacer, en palabras. */
  actions: string[];
  /** Lo que puede afectar: piden confirmación (--yes, o escribir `confirm` en el panel). */
  warnings: string[];
  /** Palabra que se escribe en el panel para confirmar (el nombre del servidor), si hay avisos. */
  confirm?: string;
  /** No se puede: dejaría al admin sin poder entrar por SSH. */
  blocked?: string;
  applied: boolean;
  changed: boolean;
}

export function assertMeasure(id: string): asserts id is MeasureId {
  if (!(MEASURES as readonly string[]).includes(id)) throw new InvalidInputError(`medida desconocida: "${id}" (son: ${MEASURES.join(', ')})`);
}

export function assertSetting(v: string): asserts v is MeasureSetting {
  if (!(MEASURE_SETTINGS as readonly string[]).includes(v)) throw new InvalidInputError(`valor inválido: "${v}" (on, off o auto)`);
}

export function settingOf(server: ServerConfig, id: MeasureId): MeasureSetting {
  const v = server.security?.[id];
  return v === true ? 'on' : v === false ? 'off' : 'auto';
}

type Settings = Record<MeasureId, MeasureSetting>;

function settingsOf(server: ServerConfig): Settings {
  return Object.fromEntries(MEASURES.map((m) => [m, settingOf(server, m)])) as Settings;
}

// ---------------------------------------------------------------------------
// Estado del servidor
// ---------------------------------------------------------------------------

export interface SecurityFacts {
  admin: string;
  adminHome?: string;
  adminHasKeys: boolean;
  adminHasPassword: boolean;
  rootHasKeys: boolean;
  /** root tiene una contraseña usable. */
  rootPassword: boolean;
  /** Cuentas que entran con contraseña y no tienen llave (perderían el acceso). */
  passwordOnlyUsers: string[];
  /** `sshd -T`: la configuración que usa SSH ahora (claves en minúsculas). */
  sshd: Record<string, string>;
  sshPort: number;
  ufwActive: boolean;
  ufwStatus: string;
  fail2banInstalled: boolean;
  fail2banActive: boolean;
  fail2banEnabled: boolean;
  autoUpdates: boolean;
}

interface Account {
  name: string;
  uid: number;
  home: string;
  shell: string;
}

async function accounts(sys: Sys): Promise<Account[]> {
  const text = (await readText(sys.paths.passwdFile)) ?? '';
  return text
    .split('\n')
    .map((l) => l.split(':'))
    .filter((f) => f.length >= 7)
    .map((f) => ({ name: f[0]!, uid: Number(f[2]), home: f[5]!, shell: f[6]!.trim() }));
}

/** Contraseñas usables según /etc/shadow (solo lo puede leer root). */
async function passwords(sys: Sys): Promise<Set<string>> {
  const text = (await readText(sys.paths.shadowFile)) ?? '';
  const out = new Set<string>();
  for (const l of text.split('\n')) {
    const [name, hash] = l.split(':');
    if (name && hash && !hash.startsWith('!') && !hash.startsWith('*')) out.add(name);
  }
  return out;
}

async function hasKeys(sys: Sys, home: string | undefined): Promise<boolean> {
  if (!home) return false;
  return Boolean((await readText(path.join(sys.paths.join(home.replace(/^\/+/, '')), '.ssh/authorized_keys')))?.trim());
}

function parseSshd(out: string): Record<string, string> {
  const r: Record<string, string> = {};
  for (const l of out.split('\n')) {
    const m = /^(\S+)\s+(.*)$/.exec(l.trim());
    if (!m) continue;
    const k = m[1]!.toLowerCase();
    r[k] = r[k] ? `${r[k]} ${m[2]}` : m[2]!;
  }
  return r;
}

async function serviceState(sys: Sys, verb: 'is-active' | 'is-enabled', svc: string): Promise<boolean> {
  return (await query(sys, 'systemctl', [verb, '--quiet', svc])).exitCode === 0;
}

export async function securityFacts(sys: Sys, server: ServerConfig): Promise<SecurityFacts> {
  const admin = server.server.admin_user;
  const list = await accounts(sys);
  const pw = await passwords(sys);
  const home = (u: string) => list.find((a) => a.name === u)?.home ?? (u === 'root' ? '/root' : undefined);
  const adminHome = home(admin);
  let adminHasKeys = await hasKeys(sys, adminHome);
  const rootHasKeys = await hasKeys(sys, '/root');
  if (!adminHasKeys && sys.dryRun) {
    // En el dry-run del instalador todavía no se copiaron las llaves: cuenta las que va a tener.
    const sudoUser = process.env.SUDO_USER;
    adminHasKeys = (server.server.admin_keys?.length ?? 0) > 0 || (Boolean(sudoUser) && sudoUser !== admin && (await hasKeys(sys, home(sudoUser!)))) || rootHasKeys;
  }
  const passwordOnlyUsers: string[] = [];
  for (const a of list) {
    if (a.uid < 1000 || a.uid >= 65534) continue;
    if ([admin, DEPLOY_USER, APPS_USER].includes(a.name)) continue;
    if (!a.shell || /\/(nologin|false|git-shell)$/.test(a.shell)) continue;
    if (!pw.has(a.name) || (await hasKeys(sys, a.home))) continue;
    passwordOnlyUsers.push(a.name);
  }
  const sshdT = await query(sys, 'sshd', ['-T']);
  const ufw = await query(sys, 'ufw', ['status']);
  const auto = (await readText(sys.paths.autoUpgrades)) ?? '';
  return {
    admin,
    ...(adminHome ? { adminHome } : {}),
    adminHasKeys,
    adminHasPassword: pw.has(admin),
    rootHasKeys,
    rootPassword: pw.has('root'),
    passwordOnlyUsers,
    sshd: sshdT.exitCode === 0 ? parseSshd(sshdT.stdout) : {},
    sshPort: server.server.ssh_port ?? 22,
    ufwActive: /Status: active/.test(ufw.stdout),
    ufwStatus: ufw.stdout,
    fail2banInstalled: await exists(sys.paths.join('etc/fail2ban')),
    fail2banActive: await serviceState(sys, 'is-active', 'fail2ban'),
    fail2banEnabled: await serviceState(sys, 'is-enabled', 'fail2ban'),
    autoUpdates: /Unattended-Upgrade\s+"1"/.test(auto),
  };
}

// ---------------------------------------------------------------------------
// SSH
// ---------------------------------------------------------------------------

export interface SshPlan {
  /** false: no se toca la configuración de SSH (todo en auto y el admin sin llaves). */
  touch: boolean;
  root?: string;
  password?: 'yes' | 'no';
  maxTries?: number;
  /** Contenido de 01-hangar.conf; null: sin archivo. */
  dropin: string | null;
  /** Avisos como los que daba el instalador. */
  notes: string[];
}

interface SshState {
  password: string;
  root: string;
  maxTries: number;
}

const RESTRICTED_ROOT = ['no', 'prohibit-password', 'without-password', 'forced-commands-only'];

function rootUsesPassword(f: SecurityFacts): boolean {
  return f.rootPassword && f.sshd.permitrootlogin === 'yes' && f.sshd.passwordauthentication === 'yes';
}

/** Las reglas de siempre del instalador para auto (D-099, D-105) y lo elegido para on y off. */
export function planSsh(f: SecurityFacts, s: Pick<Settings, SshId>): SshPlan {
  const notes: string[] = [];
  const allAuto = SSH_IDS.every((id) => s[id as SshId] === 'auto');
  const keysFile = `${f.adminHome ?? `/home/${f.admin}`}/.ssh/authorized_keys`;
  if (allAuto && !f.adminHasKeys) {
    notes.push(
      `el usuario ${f.admin} no tiene llaves SSH en ${keysFile}: no se endurece SSH para no dejarte sin acceso. Agrega tu llave pública (server.admin_keys en server.yml) y vuelve a correr el instalador, o actívalo en Seguridad.`,
    );
    return { touch: false, dropin: null, notes };
  }
  let root: string | undefined;
  if (s.ssh_root_key_only === 'on') root = 'prohibit-password';
  else if (s.ssh_root_key_only === 'off') root = 'yes';
  else if (f.adminHasKeys) {
    if (f.admin === 'root') root = 'prohibit-password';
    else if (f.rootHasKeys) {
      root = 'prohibit-password';
      notes.push('root tiene llaves SSH: puede seguir entrando con llave (no con contraseña). Si nada lo usa, borra /root/.ssh/authorized_keys y vuelve a correr el instalador para cerrarlo.');
    } else if (rootUsesPassword(f)) {
      root = 'yes';
      notes.push(
        `root entra hoy por SSH con contraseña y no tiene llaves: se mantiene así para no dejarlo fuera. Para cerrarlo, entra con ${f.admin} y usa sudo, o agrega una llave a root, y actívalo en Seguridad.`,
      );
    } else root = 'no';
  }
  const rootKeepsPassword = root === 'yes' && f.rootPassword && !f.rootHasKeys;
  let password: 'yes' | 'no' | undefined;
  if (s.ssh_keys_only === 'on') password = 'no';
  else if (s.ssh_keys_only === 'off') password = 'yes';
  else if (f.adminHasKeys) {
    if (f.passwordOnlyUsers.length > 0) {
      notes.push(
        `estas cuentas entran con contraseña y no tienen llave SSH: ${f.passwordOnlyUsers.join(' ')}. Se mantiene el acceso con contraseña para no dejarlas fuera; cuando tengan llave, actívalo en Seguridad o vuelve a correr el instalador.`,
      );
    } else if (!rootKeepsPassword) password = 'no';
  }
  let maxTries: number | undefined;
  if (s.ssh_max_tries === 'on' || (s.ssh_max_tries === 'auto' && f.adminHasKeys)) maxTries = 3;
  const lines: string[] = [];
  if (f.sshPort !== 22) lines.push(`Port ${f.sshPort}`);
  if (root) lines.push(`PermitRootLogin ${root}`);
  if (password === 'no') lines.push('PasswordAuthentication no', 'KbdInteractiveAuthentication no');
  if (password === 'yes') lines.push('PasswordAuthentication yes');
  if (maxTries) lines.push(`MaxAuthTries ${maxTries}`);
  return {
    touch: true,
    ...(root ? { root } : {}),
    ...(password ? { password } : {}),
    ...(maxTries ? { maxTries } : {}),
    dropin: lines.length > 0 ? `# Generado por hangar: no editar a mano. Se elige con hangar security o en el panel.\n${lines.join('\n')}\n` : null,
    notes,
  };
}

function currentSsh(f: SecurityFacts): SshState {
  return { password: f.sshd.passwordauthentication ?? 'yes', root: f.sshd.permitrootlogin ?? 'prohibit-password', maxTries: Number(f.sshd.maxauthtries ?? 6) };
}

function finalSsh(f: SecurityFacts, plan: SshPlan): SshState {
  const cur = currentSsh(f);
  if (!plan.touch) return cur;
  return { password: plan.password ?? cur.password, root: plan.root ?? cur.root, maxTries: plan.maxTries ?? (plan.dropin === null ? 6 : cur.maxTries) };
}

/** Si el admin puede entrar por SSH con esa configuración. */
function adminCanEnter(f: SecurityFacts, st: SshState): boolean {
  const pwOk = st.password !== 'no';
  if (f.admin === 'root') return st.root !== 'no' && (f.rootHasKeys || (st.root === 'yes' && pwOk && f.rootPassword));
  return f.adminHasKeys || (pwOk && f.adminHasPassword);
}

function sshActive(id: MeasureId, st: SshState): boolean {
  if (id === 'ssh_keys_only') return st.password === 'no';
  if (id === 'ssh_root_key_only') return RESTRICTED_ROOT.includes(st.root);
  return st.maxTries <= 3;
}

function sshWarnings(f: SecurityFacts, before: SshState, after: SshState): string[] {
  const w: string[] = [];
  if (before.password !== 'no' && after.password === 'no') {
    w.push('Comprueba antes, en otra ventana, que entras con tu llave: las sesiones abiertas siguen, pero las nuevas ya no aceptan contraseña.');
    if (f.adminHasPassword) w.push(`${f.admin} deja de entrar con contraseña, también desde programas como WinSCP: solo con su llave.`);
    if (f.passwordOnlyUsers.length > 0) w.push(`Estas cuentas entran con contraseña y no tienen llave: ${f.passwordOnlyUsers.join(', ')}. Dejarán de poder entrar por SSH.`);
  }
  if (before.password === 'no' && after.password !== 'no') w.push('SSH vuelve a aceptar contraseñas: los robots pueden volver a probarlas (fail2ban los frena, pero no del todo).');
  const rootLoses = rootUsesPassword(f) && !f.rootHasKeys && (after.root !== 'yes' || after.password === 'no');
  if (rootLoses) w.push(`root entra hoy por SSH con contraseña: dejará de poder hacerlo. Para administrar, entra con ${f.admin} y usa sudo.`);
  if (RESTRICTED_ROOT.includes(before.root) && after.root === 'yes') w.push('root puede volver a entrar por SSH con contraseña, y es el usuario que todos prueban.');
  return w;
}

function sshActions(f: SecurityFacts, plan: SshPlan, sys: Sys): string[] {
  if (!plan.touch) return ['No se toca la configuración de SSH.'];
  const file = sys.paths.sshDropin;
  return [
    plan.dropin ? `Escribe ${file} con: ${plan.dropin.split('\n').filter((l) => l && !l.startsWith('#')).join(', ')}.` : `Quita ${file}: SSH usa la configuración del sistema.`,
    'Recarga SSH. Las sesiones abiertas no se cortan.',
  ];
}

async function applySsh(sys: Sys, f: SecurityFacts, plan: SshPlan): Promise<boolean> {
  const p = sys.paths;
  for (const n of plan.notes) sys.log.warn(n);
  if (!plan.touch) return false;
  const after = finalSsh(f, plan);
  if (adminCanEnter(f, currentSsh(f)) && !adminCanEnter(f, after)) {
    sys.log.warn(`SSH no se cambia: ${f.admin} no podría entrar. Agrégale una llave SSH antes.`);
    return false;
  }
  const prev = await readText(p.sshDropin);
  let changed = false;
  if (plan.dropin === null) {
    if (prev?.includes('Generado por hangar')) changed = await remove(sys, p.sshDropin);
  } else changed = await writeFile(sys, p.sshDropin, plan.dropin, { mode: 0o644 });
  // Nombre anterior: se ordenaba después de 50-cloud-init.conf, que ganaba (sshd usa el primer valor).
  if ((await readText(p.sshDropinOld))?.includes('Generado por hangar')) changed = (await remove(sys, p.sshDropinOld)) || changed;
  const summary = `SSH: root ${after.root}, contraseña ${after.password === 'no' ? 'apagada' : 'encendida'}`;
  if (sys.dryRun) {
    if (plan.dropin) for (const l of plan.dropin.trimEnd().split('\n')) sys.log.info(`  ${l}`);
    sys.log.info(summary);
    return changed;
  }
  if (!changed) return false;
  const t = await query(sys, 'sshd', ['-t']);
  if (t.exitCode !== 0) {
    if (prev === undefined) await remove(sys, p.sshDropin);
    else await writeFile(sys, p.sshDropin, prev, { mode: 0o644 });
    throw new HangarError(`sshd -t rechazó la configuración y se dejó como estaba: ${(t.stderr || t.stdout).trim()}`);
  }
  if (f.sshPort !== 22 && (await serviceState(sys, 'is-active', 'ssh.socket'))) {
    if (await writeFile(sys, p.sshSocketDropin, `[Socket]\nListenStream=\nListenStream=${f.sshPort}\n`, { mode: 0o644 })) {
      await mutateOk(sys, 'systemctl', ['daemon-reload']);
      await mutateOk(sys, 'systemctl', ['restart', 'ssh.socket']);
    }
  }
  if ((await mutate(sys, 'systemctl', ['reload', 'ssh'])).exitCode !== 0) await mutateOk(sys, 'systemctl', ['reload', 'sshd']);
  const allow = f.sshd.allowusers?.split(/\s+/).filter(Boolean) ?? [];
  if (allow.length > 0 && !allow.includes(DEPLOY_USER)) {
    sys.log.warn(`la configuración de SSH del servidor tiene AllowUsers (${allow.join(' ')}) sin ${DEPLOY_USER}: agrégalo, o GitHub Actions no podrá desplegar`);
  }
  sys.log.info(`${summary}. Abre una segunda sesión para confirmar el acceso antes de cerrar esta.`);
  return true;
}

// ---------------------------------------------------------------------------
// Firewall, fail2ban y actualizaciones
// ---------------------------------------------------------------------------

/** Puertos que escuchan fuera de loopback (`ss -Hl{t,u}n`): todas las interfaces o una IP concreta. */
export function publicPorts(ssOut: string): number[] {
  const ports = new Set<number>();
  for (const line of ssOut.split('\n')) {
    const local = line.trim().split(/\s+/)[3];
    if (!local) continue;
    const addr = local.replace(/%[^:]+:/, ':');
    if (/^(127\.[0-9.]+|\[::1\]|\[::ffff:127\.[0-9.]+\]):/.test(addr)) continue;
    const m = /:(\d+)$/.exec(addr);
    if (m) ports.add(Number(m[1]));
  }
  return [...ports].sort((a, b) => a - b);
}

const MYSQL_PORTS = [3306, 33060];
const UDP_IGNORED = [68, 546, 5353]; // cliente DHCP y mDNS: respuestas a pedidos del propio servidor

interface FirewallPlan {
  desired: boolean;
  enable: boolean;
  disable: boolean;
  allow: string[];
  notes: string[];
  warnings: string[];
}

async function planFirewall(sys: Sys, f: SecurityFacts, desired: boolean): Promise<FirewallPlan> {
  const plan: FirewallPlan = { desired, enable: false, disable: false, allow: [], notes: [], warnings: [] };
  if (!desired) {
    if (f.ufwActive) {
      plan.disable = true;
      plan.warnings.push('Todo lo que escucha fuera del servidor queda expuesto a internet, MySQL incluido si escucha en todas las interfaces.');
    }
    return plan;
  }
  const base = [`${f.sshPort}/tcp`, '80/tcp', '443/tcp'];
  plan.allow = f.ufwActive ? base.filter((r) => !new RegExp(`^${r.replace('/', '\\/')}\\s+ALLOW`, 'm').test(f.ufwStatus)) : base;
  if (f.ufwActive) return plan;
  plan.enable = true;
  // No cortar el servicio: los puertos públicos que ya se usan quedan abiertos, salvo MySQL.
  for (const port of publicPorts((await query(sys, 'ss', ['-Hltn'])).stdout)) {
    if ([22, 80, 443, f.sshPort].includes(port)) continue;
    if (MYSQL_PORTS.includes(port)) {
      plan.warnings.push(
        `MySQL escucha en el puerto ${port} de todas las interfaces y el firewall lo bloquea desde fuera. Si otra app se conecta desde otro servidor: ufw allow from <ip> to any port ${port} proto tcp`,
      );
      continue;
    }
    plan.allow.push(`${port}/tcp`);
    plan.notes.push(`el puerto ${port} escucha en todas las interfaces y queda abierto para no cortar el servicio. Ciérralo cuando migres esa app: ufw delete allow ${port}/tcp`);
  }
  for (const port of publicPorts((await query(sys, 'ss', ['-Hlun'])).stdout)) {
    if (UDP_IGNORED.includes(port)) continue;
    plan.allow.push(`${port}/udp`);
    plan.notes.push(`el puerto UDP ${port} escucha fuera de loopback y queda abierto para no cortar el servicio. Ciérralo si no lo usas: ufw delete allow ${port}/udp`);
  }
  return plan;
}

function firewallActions(f: SecurityFacts, plan: FirewallPlan): string[] {
  if (plan.disable) return ['Apaga ufw: deja de filtrar las conexiones que llegan.'];
  if (plan.enable) return [`Activa ufw: bloquea lo que llega desde internet salvo ${plan.allow.join(', ')}.`, ...plan.notes];
  return plan.allow.length > 0 ? [`Abre ${plan.allow.join(', ')}.`] : [`El firewall ya está activo con ${f.sshPort}, 80 y 443 abiertos.`];
}

async function applyFirewall(sys: Sys, f: SecurityFacts, plan: FirewallPlan): Promise<boolean> {
  for (const n of [...plan.notes, ...plan.warnings]) sys.log.warn(n);
  if (!plan.desired) {
    if (!plan.disable) return false;
    await mutateOk(sys, 'ufw', ['disable']);
    sys.log.info('firewall apagado');
    return true;
  }
  let changed = false;
  for (const rule of plan.allow) {
    await mutateOk(sys, 'ufw', ['allow', rule]);
    changed = true;
  }
  const defaults = (await readText(sys.paths.ufwDefaults)) ?? '';
  if (plan.enable || !/^DEFAULT_INPUT_POLICY="DROP"/m.test(defaults)) {
    await mutateOk(sys, 'ufw', ['default', 'deny', 'incoming']);
    await mutateOk(sys, 'ufw', ['default', 'allow', 'outgoing']);
    changed = true;
  }
  if (plan.enable) {
    await mutateOk(sys, 'ufw', ['--force', 'enable']);
    sys.log.info(`firewall activo. Abiertos: ${f.sshPort}, 80 y 443`);
    sys.log.info('una app nueva fuera de hangar que necesite un puerto público: sudo ufw allow <puerto>/tcp (mejor detrás de Nginx)');
  }
  return changed;
}

async function applyFail2ban(sys: Sys, f: SecurityFacts, desired: boolean): Promise<boolean> {
  if (!f.fail2banInstalled) {
    if (desired && !sys.dryRun) sys.log.warn('fail2ban no está instalado: vuelve a correr el instalador');
    return false;
  }
  if (desired) {
    if (!f.fail2banEnabled) await mutateOk(sys, 'systemctl', ['enable', 'fail2ban']);
    if (!f.fail2banActive) await mutateOk(sys, 'systemctl', ['start', 'fail2ban']);
    return !f.fail2banEnabled || !f.fail2banActive;
  }
  if (!f.fail2banEnabled && !f.fail2banActive) return false;
  await mutateOk(sys, 'systemctl', ['disable', '--now', 'fail2ban']);
  return true;
}

function autoUpgradesText(on: boolean): string {
  return `APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "${on ? 1 : 0}";\n`;
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

function activeOf(f: SecurityFacts, id: MeasureId): boolean {
  if (SSH_IDS.includes(id)) return sshActive(id, currentSsh(f));
  if (id === 'firewall') return f.ufwActive;
  if (id === 'fail2ban') return f.fail2banActive;
  return f.autoUpdates;
}

function noteFor(f: SecurityFacts, s: Settings, id: MeasureId, active: boolean): string | undefined {
  const setting = s[id];
  if (setting === 'off') return active ? 'Apagada en la configuración, pero el servidor la tiene activa: se apaga al aplicarla.' : undefined;
  if (active) return undefined;
  const keysFile = `${f.adminHome ?? `/home/${f.admin}`}/.ssh/authorized_keys`;
  if (SSH_IDS.includes(id) && !f.adminHasKeys) return `${f.admin} no tiene llave SSH en ${keysFile}: hangar no lo activa solo para no dejarte sin acceso. Agrega tu llave pública primero.`;
  if (id === 'ssh_keys_only' && setting === 'auto') {
    if (f.passwordOnlyUsers.length > 0) return `Estas cuentas entran con contraseña y no tienen llave: ${f.passwordOnlyUsers.join(', ')}. Por eso no se activa sola.`;
    if (rootUsesPassword(f) && !f.rootHasKeys) return 'root entra hoy por SSH con contraseña: por eso no se activa sola.';
  }
  if (id === 'ssh_root_key_only' && setting === 'auto' && rootUsesPassword(f)) return 'root entra hoy por SSH con contraseña: por eso no se activa sola.';
  if (id === 'fail2ban' && !f.fail2banInstalled) return 'fail2ban no está instalado: vuelve a correr el instalador.';
  return setting === 'on' ? 'Activada en la configuración, pero el servidor no la tiene: vuelve a aplicarla.' : 'Se activa al aplicarla o al volver a correr el instalador.';
}

export async function listSecurity(sys: Sys): Promise<SecurityStatus> {
  const server = (await loadConfig(sys.paths)).server;
  const f = await securityFacts(sys, server);
  const s = settingsOf(server);
  return {
    server: server.server.name,
    admin: f.admin,
    admin_has_keys: f.adminHasKeys,
    measures: MEASURES.map((id) => {
      const active = activeOf(f, id);
      const note = noteFor(f, s, id, active);
      return { id, ...MEASURE_TEXT[id], setting: s[id], active, ...(note ? { note } : {}) };
    }),
  };
}

async function previewChange(sys: Sys, f: SecurityFacts, server: ServerConfig, next: ServerConfig, id: MeasureId): Promise<Omit<SecurityChange, 'applied' | 'changed'> & { plan: unknown }> {
  const s = settingsOf(next);
  const base = { measure: id, setting: s[id], active_before: activeOf(f, id) };
  let r: { active_after: boolean; actions: string[]; warnings: string[]; blocked?: string; plan: unknown };
  if (SSH_IDS.includes(id)) {
    const plan = planSsh(f, s);
    const before = currentSsh(f);
    const after = finalSsh(f, plan);
    const blocked =
      adminCanEnter(f, before) && !adminCanEnter(f, after)
        ? f.admin === 'root'
          ? 'root es el admin y no tiene llave SSH: así nadie podría entrar a administrar. Agrégale una llave primero.'
          : `${f.admin} no tiene llave SSH en ${f.adminHome ?? `/home/${f.admin}`}/.ssh/authorized_keys: si se apaga la contraseña nadie podría entrar a administrar. Agrega tu llave pública primero.`
        : undefined;
    r = { active_after: sshActive(id, after), actions: sshActions(f, plan, sys), warnings: sshWarnings(f, before, after), ...(blocked ? { blocked } : {}), plan };
  } else if (id === 'firewall') {
    const plan = await planFirewall(sys, f, s.firewall !== 'off');
    r = { active_after: s.firewall !== 'off', actions: firewallActions(f, plan), warnings: plan.warnings, plan };
  } else if (id === 'fail2ban') {
    const on = s.fail2ban !== 'off';
    const blocked = on && !f.fail2banInstalled ? 'fail2ban no está instalado: vuelve a correr el instalador.' : undefined;
    r = {
      active_after: on && f.fail2banInstalled,
      actions: [on ? (f.fail2banActive ? 'fail2ban ya está activo.' : 'Activa fail2ban y lo deja encendido al reiniciar.') : 'Apaga fail2ban y lo deja apagado al reiniciar.'],
      warnings: !on && f.fail2banActive ? ['Las IPs que prueban contraseñas o abusan de Nginx dejan de bloquearse.'] : [],
      ...(blocked ? { blocked } : {}),
      plan: on,
    };
  } else {
    const on = s.auto_updates !== 'off';
    r = {
      active_after: on,
      actions: [`Escribe ${sys.paths.autoUpgrades}: ${on ? 'Ubuntu instala solo las actualizaciones de seguridad cada día' : 'Ubuntu deja de instalar solo las actualizaciones'}.`],
      warnings: !on && f.autoUpdates ? ['Las actualizaciones de seguridad dejan de instalarse solas: tendrás que correr sudo apt upgrade de vez en cuando.'] : [],
      plan: on,
    };
  }
  return { ...base, ...r, ...(r.warnings.length > 0 ? { confirm: server.server.name } : {}) };
}

/** Lo que haría `security set` (para la CLI con --check y el panel antes de confirmar). */
export async function setSecurity(sys: Sys, id: string, value: string, opts: { yes?: boolean; check?: boolean } = {}): Promise<SecurityChange> {
  assertMeasure(id);
  assertSetting(value);
  const server = (await loadConfig(sys.paths)).server;
  const security = { ...server.security };
  if (value === 'auto') delete security[id];
  else security[id] = value === 'on';
  const next: ServerConfig = { ...server, security };
  const f = await securityFacts(sys, server);
  const { plan, ...preview } = await previewChange(sys, f, server, next, id);
  if (opts.check) return { ...preview, applied: false, changed: false };
  if (preview.blocked) throw new ForbiddenError(preview.blocked);
  if (preview.warnings.length > 0 && !opts.yes) throw new ForbiddenError(`${preview.warnings.join(' ')} Confirma con --yes.`);
  return audited(sys, 'security set', { measure: id, value }, async () => {
    const doc = await readServerDoc(sys);
    const before = String(doc);
    if (value === 'auto') {
      doc.deleteIn(['security', id]);
      const rest = doc.getIn(['security']) as { items?: unknown[] } | undefined;
      if (rest && Array.isArray(rest.items) && rest.items.length === 0) doc.deleteIn(['security']);
    } else doc.setIn(['security', id], value === 'on');
    const yml = await writeServerDoc(sys, doc);
    let changed: boolean;
    try {
      changed = await applyMeasure(sys, f, id, plan);
    } catch (e) {
      if (yml && !sys.dryRun) await writeFile(sys, sys.paths.serverYml, before, { mode: 0o644 });
      throw e;
    }
    await commitEtc(sys, `hangar: seguridad ${id} ${value}`);
    return { ...preview, applied: true, changed: changed || yml };
  });
}

async function applyMeasure(sys: Sys, f: SecurityFacts, id: MeasureId, plan: unknown): Promise<boolean> {
  if (SSH_IDS.includes(id)) return applySsh(sys, f, plan as SshPlan);
  if (id === 'firewall') return applyFirewall(sys, f, plan as FirewallPlan);
  if (id === 'fail2ban') return applyFail2ban(sys, f, plan as boolean);
  return writeFile(sys, sys.paths.autoUpgrades, autoUpgradesText(plan as boolean), { mode: 0o644 });
}

/**
 * Aplica todas las medidas según server.yml (instalador y `hangar security apply`). Lo que está en
 * auto se hace sin dejar a nadie fuera; lo que dejaría al admin sin acceso no se aplica.
 */
export async function applySecurity(sys: Sys, server: ServerConfig): Promise<{ changed: boolean }> {
  const f = await securityFacts(sys, server);
  const s = settingsOf(server);
  let changed = false;
  sys.log.step('SSH');
  changed = (await applySsh(sys, f, planSsh(f, s))) || changed;
  sys.log.step('Firewall (ufw)');
  changed = (await applyFirewall(sys, f, await planFirewall(sys, f, s.firewall !== 'off'))) || changed;
  sys.log.step('fail2ban');
  changed = (await applyFail2ban(sys, f, s.fail2ban !== 'off')) || changed;
  sys.log.step('Actualizaciones de seguridad');
  changed = (await writeFile(sys, sys.paths.autoUpgrades, autoUpgradesText(s.auto_updates !== 'off'), { mode: 0o644 })) || changed;
  return { changed };
}

/** Para doctor: la medida está apagada porque el usuario lo eligió. */
export function chosenOff(server: ServerConfig | undefined, id: MeasureId): boolean {
  return server?.security?.[id] === false;
}
