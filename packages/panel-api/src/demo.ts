/**
 * Modo demo (HANGAR_PANEL_DEMO=1): responde como hangar con datos de ejemplo, para desarrollar
 * el panel y sacar capturas sin servidor. Nunca se usa en producción: main.ts lo rechaza si
 * corre como el usuario del sistema "panel".
 */
import { CI_COMMAND_RE, CI_DEFAULTS, CI_PATH_RE, defaultApiDomain, defaultDatabase, formatDoctor, formatReport, MEASURE_TEXT, MEASURES, parseRef, renderNewApp, SERVER_SECRETS, WORKFLOW_REVISION } from '@hangar/core';
import type { MeasureId, MeasureSetting, SecurityChange, SecurityStatus } from '@hangar/core';
import { HangarCallError, type AuditEntry, type BackupFile, type DeployRecord, type HangarRunner, type LogStream, type PanelActor, type ReleaseRow, type StatusRow, type SystemInfo, type AppKeys, type CiSetup, type CiConfigInput, type CiConfigResult, type RawCi, type CheckResult, type ServerReport } from '@hangar/core';

const DAY = 86_400_000;
const DEMO_LATEST = '1.1.0';

function iso(base: Date, minutesAgo: number): string {
  return new Date(base.getTime() - minutesAgo * 60_000).toISOString();
}

function release(base: Date, minutesAgo: number, sha: string): string {
  const d = new Date(base.getTime() - minutesAgo * 60_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}-${sha}`;
}

interface DemoUnit {
  ref: string;
  type: 'api' | 'static';
  domain: string;
  port?: number;
  state: string;
  cpu?: number;
  mem?: number;
  restarts?: number;
  /** Minutos desde el último deploy. */
  ago: number;
  result: DeployRecord['result'];
  branch?: string;
  /** Creada en la demo: todavía sin releases ni deploys. */
  fresh?: boolean;
}

const UNITS: DemoUnit[] = [
  { ref: 'api-tienda@prod', type: 'api', domain: 'api.tienda.cl', port: 3001, state: 'online', cpu: 3, mem: 142, restarts: 0, ago: 60 * 26, result: 'ok', branch: 'main' },
  { ref: 'api-tienda@qa', type: 'api', domain: 'qa-api.tienda.cl', port: 3002, state: 'online', cpu: 1, mem: 118, restarts: 0, ago: 42, result: 'reverted', branch: 'qa' },
  { ref: 'api-tienda@demo', type: 'api', domain: 'demo-api.tienda.cl', port: 3003, state: 'online', cpu: 0, mem: 96, restarts: 0, ago: 60 * 50, result: 'ok' },
  { ref: 'api-tienda@dev', type: 'api', domain: 'dev-api.tienda.cl', port: 3004, state: 'en pausa', ago: 60 * 24 * 9, result: 'ok', branch: 'develop' },
  { ref: 'web-tienda@prod', type: 'static', domain: 'tienda.cl', state: 'activa', ago: 60 * 27, result: 'ok', branch: 'main' },
  { ref: 'web-tienda@qa', type: 'static', domain: 'qa.tienda.cl', state: 'activa', ago: 95, result: 'ok', branch: 'qa' },
  { ref: 'clinica/api@prod', type: 'api', domain: 'api.clinica.cl', port: 3010, state: 'online', cpu: 6, mem: 210, restarts: 4, ago: 60 * 72, result: 'ok', branch: 'main' },
  { ref: 'clinica/web@prod', type: 'static', domain: 'clinica.cl', state: 'activa', ago: 60 * 72, result: 'ok', branch: 'main' },
  { ref: 'clinica/api@qa', type: 'api', domain: 'qa-api.clinica.cl', port: 3011, state: 'online', cpu: 1, mem: 130, restarts: 0, ago: 60 * 5, result: 'ok', branch: 'qa' },
  { ref: 'clinica/web@qa', type: 'static', domain: 'qa.clinica.cl', state: 'activa', ago: 60 * 5, result: 'ok', branch: 'qa' },
  { ref: 'landing@prod', type: 'static', domain: 'thedifference.cl', state: 'activa', ago: 60 * 24 * 21, result: 'ok', branch: 'main' },
];

const SHAS = ['4f9c2a1', 'b71e0d3', '9a3c5e7', 'e02d8f4', '5c6b1a9', 'd4e7f20', '1b8a3c6', '7f2e9d5'];

/** Lo que cambian las acciones del panel en la demo (vive mientras corre el proceso). */
interface UnitChanges {
  /** Release activa elegida con rollback o promote. */
  current?: string;
  /** Deploys, rollbacks y promociones hechos en la demo, el más nuevo primero. */
  records: DeployRecord[];
  applied: string[];
  pending: string[];
}

/** Diff de líneas (LCS), suficiente para registros de unas decenas de líneas. */
export function lineDiff(a: string, b: string): string {
  const x = a.split('\n');
  const y = b.split('\n');
  const t: number[][] = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) t[i]![j] = x[i] === y[j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!);
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      out.push(`  ${x[i]}`);
      i++;
      j++;
    } else if (j < y.length && (i >= x.length || t[i]![j + 1]! >= t[i + 1]![j]!)) out.push(`+ ${y[j++]}`);
    else out.push(`- ${x[i++]}`);
  }
  return out.join('\n');
}

const domainsOf = (text: string) => [...text.matchAll(/^\s*(?:domain|[a-z][a-z0-9]*):\s*([a-z0-9-]+(?:\.[a-z0-9-]+)+)\s*$/gm)].map((m) => m[1]!).sort();

type DemoVar = { key: string; source: 'hangar' | 'usuario'; value: string };

export class DemoHangarRunner implements HangarRunner {
  private readonly units = UNITS.map((u) => ({ ...u }));
  private readonly registries = new Map<string, string>();
  private readonly vars = new Map<string, DemoVar[]>();
  private readonly dnsSeen = new Set<string>();
  private readonly changes = new Map<string, UnitChanges>();
  private readonly snapshots: BackupFile[] = [];
  private readonly log: AuditEntry[] = [];
  /** Secretos del servidor cargados en el demo: solo los nombres, como el real. */
  private readonly secretsSet = new Set<string>(['smtp.password']);
  private hangarVersion = '1.0.0';
  private searchedAt?: string;
  /** Apps con llaves de deploy propias (D-110). */
  private readonly keyed = new Set<string>(['api-tienda', 'web-tienda']);
  private keyCount = 0;
  /** Las releases se calculan desde un instante fijo: sus nombres no cambian mientras corre. */
  private readonly t0: Date;

  constructor(
    private readonly now: () => Date = () => new Date(),
    /** Pausa de las respuestas (ms), para ver el estado "trabajando"; 0 en las pruebas. */
    private readonly pace = { read: 60, action: 900 },
  ) {
    this.t0 = now();
  }

  private unit(ref: string): DemoUnit {
    const u = this.units.find((x) => x.ref === ref || x.ref === `${ref}@prod`);
    if (!u) throw new HangarCallError(`no existe ${ref}`, 3);
    return u;
  }

  private ch(ref: string): UnitChanges {
    let c = this.changes.get(ref);
    if (!c) {
      const u = this.unit(ref);
      const api = u.type === 'api';
      c = { records: [], applied: api ? ['001-inicial.sql', '002-clientes.sql', '003-pedidos.sql', '004-indices.sql'] : [], pending: api && ref.endsWith('@qa') ? ['005-pedidos-estado.sql'] : [] };
      this.changes.set(ref, c);
    }
    return c;
  }

  /** Historial generado (sin lo hecho en la demo). */
  private baseDeploys(u: DemoUnit): DeployRecord[] {
    const out: DeployRecord[] = [];
    if (u.fresh) return out;
    let ago = u.ago;
    for (let i = 0; i < 8; i++) {
      const sha = SHAS[(i + u.ref.length) % SHAS.length]!;
      const result: DeployRecord['result'] = i === 0 ? u.result : i === 3 ? 'migration_failed' : 'ok';
      out.push({
        release: release(this.t0, ago, sha),
        commit: sha,
        ...(u.branch ? { branch: u.branch } : {}),
        at: iso(this.t0, ago),
        result,
        origin: i === 2 ? 'panel' : 'ci',
        actor: i === 2 ? 'panel:victor' : 'deploy',
        duration_ms: 38_000 + ((i * 7919) % 50_000),
        kind: i === 2 ? 'rollback' : i === 5 && u.ref.endsWith('@prod') ? 'promote' : 'deploy',
        ...(result === 'reverted' ? { message: 'healthcheck /health respondió 503: se volvió a la release anterior' } : {}),
        ...(result === 'migration_failed' ? { message: 'la migración 007-indices.sql falló; la release anterior sigue activa' } : {}),
      });
      ago += 60 * (6 + ((i * 13) % 40));
    }
    return out;
  }

  private deploys(ref: string): DeployRecord[] {
    const u = this.unit(ref);
    return [...this.ch(u.ref).records, ...this.baseDeploys(u)];
  }

  /** Respaldos y releases borrados: `<ref> <tipo>/<archivo>` o `<ref> <release>`. */
  private readonly deleted = new Set<string>();

  private releases(ref: string): ReleaseRow[] {
    const u = this.unit(ref);
    const list = this.baseDeploys(u)
      .filter((d) => d.result === 'ok' || d.result === 'reverted')
      .slice(0, 5);
    const current = this.ch(u.ref).current ?? (list[0]?.result === 'reverted' ? list[1]?.release : list[0]?.release);
    return list.filter((d) => !this.deleted.has(`${u.ref} ${d.release}`)).map((d) => ({
      release: d.release,
      date: `${d.at.slice(0, 10)} ${d.at.slice(11, 19)} UTC`,
      commit: d.commit!,
      ...(d.branch ? { branch: d.branch } : {}),
      current: d.release === current,
    }));
  }

  private currentRelease(ref: string): string {
    return this.releases(ref).find((r) => r.current)?.release ?? '';
  }

  private status(app?: string): StatusRow[] {
    return this.units
      .filter((u) => !app || u.ref.startsWith(`${app}@`) || u.ref.startsWith(`${app}/`))
      .map((u) => {
        const last = this.ch(u.ref).records[0];
        return {
          ref: u.ref,
          type: u.type,
          domain: u.domain,
          ...(u.port ? { port: u.port } : {}),
          ...(this.currentRelease(u.ref) ? { release: this.currentRelease(u.ref) } : {}),
          state: u.state,
          ...(u.cpu !== undefined && u.state === 'online' ? { cpu: u.cpu, memory_mb: u.mem, restarts: u.restarts } : {}),
          ...(last || !u.fresh ? { last_deploy: last?.at ?? iso(this.t0, u.ago), last_result: last?.result ?? u.result } : {}),
        };
      });
  }

  private lastSearch(): string {
    return this.searchedAt ?? new Date(this.t0.getTime() - 3 * 3600_000).toISOString();
  }

  private system(): SystemInfo {
    return {
      hostname: 'hostinger1',
      uptime_s: 41 * 86_400 + 5 * 3600,
      load: [0.42, 0.37, 0.31],
      cpus: 2,
      memory: { total_mb: 7_940, used_mb: 3_210, percent: 40 },
      disk: { total_gb: 98.3, used_gb: 41.7, percent: 42 },
      versions: { hangar: this.hangarVersion, node_tool: '26.15.0', nginx: '1.24.0', os: 'Ubuntu 24.04.3 LTS' },
      ...(this.hangarVersion === '1.0.0' ? { update: { latest: DEMO_LATEST, checked_at: this.lastSearch() } } : {}),
      update_check: { checked_at: this.lastSearch() },
      workflows_outdated: ['landing'],
    };
  }

  private apps(): string[] {
    return [...new Set(this.units.map((u) => u.ref.split(/[@/]/)[0]!))].sort();
  }

  /** Sección ci: y Node de cada unidad de la demo (D-116), por `<app>[/<componente>]`. */
  private ciCfg = new Map<string, { ci: RawCi; node?: string }>();

  private ciUnit(app: string, comp: string) {
    const ref = comp ? `${app}/${comp}` : app;
    const mine = this.appUnits(app).filter((u) => (comp ? u.ref.startsWith(`${ref}@`) : true));
    const cfg = this.ciCfg.get(ref) ?? { ci: {} };
    const c = cfg.ci;
    const build = {
      build: c.build ?? CI_DEFAULTS.build,
      build_command: c.build_command ?? CI_DEFAULTS.build_command,
      output: c.output ?? CI_DEFAULTS.output,
      working_directory: c.working_directory ?? (comp || '.'),
      test_command: c.test_command ?? CI_DEFAULTS.test_command,
    };
    const envs = mine.map((u) => ({ env: u.ref.split('@')[1]!, ...(u.branch ? { branch: u.branch } : {}), deploy: u.branch ? ('auto' as const) : ('manual' as const), protected: u.ref.endsWith('@prod') }));
    return { ref, mine, type: mine[0]!.type, node: cfg.node ?? '24', ci: { ...c }, build, envs };
  }

  /** ci config simulado: valida como el real y guarda en memoria. */
  private ciConfig(refText: string, input: CiConfigInput, actor: PanelActor): CiConfigResult {
    const [app, comp = ''] = refText.split('/') as [string, string?];
    if (this.appUnits(app).length === 0) throw new HangarCallError(`no existe "${app}"`, 3);
    const before = this.ciUnit(app, comp);
    const allowed = before.type === 'api' ? ['working_directory', 'test_command'] : ['build', 'build_command', 'output', 'working_directory'];
    const ci: RawCi = { ...before.ci };
    for (const [k, v] of Object.entries(input.ci ?? {})) {
      if (!allowed.includes(k)) throw new HangarCallError(`ci.${k} no aplica a ${before.type === 'api' ? 'una API' : 'una web'}`, 2);
      if (v === null || v === '') {
        delete ci[k as keyof RawCi];
        continue;
      }
      if (k === 'build' ? typeof v !== 'boolean' : k === 'output' || k === 'working_directory' ? !CI_PATH_RE.test(String(v)) : !CI_COMMAND_RE.test(String(v))) {
        throw new HangarCallError(`ci.${k} inválido`, 2);
      }
      (ci as Record<string, unknown>)[k] = v;
    }
    const node = input.node === undefined ? this.ciCfg.get(before.ref)?.node : input.node || undefined;
    if (node !== undefined && !/^[0-9]{1,3}(\.[0-9]{1,3}){0,2}$/.test(node)) throw new HangarCallError(`versión de Node inválida: "${node}"`, 2);
    for (const [env, branch] of Object.entries(input.branches ?? {})) {
      const u = before.mine.find((x) => x.ref.endsWith(`@${env}`));
      if (!u) throw new HangarCallError(`${before.ref} no tiene el entorno "${env}"`, 2);
      if (branch && !/^(?!-)[A-Za-z0-9._/-]{1,100}$/.test(branch)) throw new HangarCallError(`rama inválida para ${env}: "${branch}"`, 2);
      if (branch) u.branch = branch;
      else delete u.branch;
    }
    this.ciCfg.set(before.ref, { ci, ...(node ? { node } : {}) });
    this.record(actor, 'ci config', { ref: before.ref, ci: Object.keys(input.ci ?? {}), branches: input.branches ?? {} });
    const after = this.ciUnit(app, comp);
    return { ref: after.ref, type: after.type, ci: after.ci, effective: after.build, defaults: CI_DEFAULTS, node: after.node, envs: after.envs, changed: true };
  }

  /** ci setup simulado: el mismo formato que el real, con un workflow abreviado. */
  private ciSetup(app: string): CiSetup {
    const units = this.appUnits(app);
    if (units.length === 0) throw new HangarCallError(`no existe "${app}"`, 3);
    const comps = [...new Set(units.map((u) => (u.ref.includes('/') ? u.ref.split('/')[1]!.split('@')[0]! : '')))];
    const repo = `mi-org/${app}`;
    const done = units.filter((u) => !u.fresh).sort((a, b) => a.ago - b.ago)[0];
    const yaml = (comp: string, api: boolean, branches: string[], u: ReturnType<DemoHangarRunner['ciUnit']>) =>
      [
        `# Generado por hangar ${this.hangarVersion} (workflow ${WORKFLOW_REVISION}) para ${comp ? `${app}/${comp}` : app}.`,
        '# Copia el archivo completo: no depende del repo de hangar.',
        `name: ${comp ? `Deploy ${comp}` : 'Deploy'}`,
        'on:',
        '  push:',
        `    branches: [${branches.map((b) => JSON.stringify(b)).join(', ')}]`,
        ...(comp ? ['    paths:', `      - "${comp}/**"`] : []),
        '  workflow_dispatch:',
        '    inputs:',
        '      environment: { description: "Entorno (vacío: el de la rama)", required: false }',
        'env:',
        `  HANGAR_WORKFLOW: "${WORKFLOW_REVISION}"`,
        `  HANGAR_WORKING_DIRECTORY: ${JSON.stringify(u.build.working_directory)}`,
        `  HANGAR_NODE: "${u.node}"`,
        ...(api
          ? [`  HANGAR_TEST_COMMAND: ${JSON.stringify(u.build.test_command)}`]
          : [`  HANGAR_BUILD: "${u.build.build}"`, `  HANGAR_BUILD_COMMAND: ${JSON.stringify(u.build.build_command)}`, `  HANGAR_OUTPUT: ${JSON.stringify(u.build.output)}`]),
        'jobs:',
        '  resolve:',
        '    runs-on: ubuntu-latest',
        '    steps:',
        '      - name: Resolver destinos con ci-gate',
        '        env:',
        '          HOST: ${{ secrets.HOSTINGER1_HOST }}',
        '          KEY: ${{ secrets.HOSTINGER1_DEPLOY_KEY }}',
        '        # … (el archivo real sigue con la compilación y el envío a ci-gate)',
      ].join('\n') + '\n';
    return {
      app,
      repo,
      server: 'hostinger1',
      prefix: 'HOSTINGER1',
      secrets: [
        { name: 'HOSTINGER1_HOST', scope: 'repo', value: '203.0.113.10', note: 'IP o dominio del servidor' },
        { name: 'HOSTINGER1_PORT', scope: 'repo', value: '22', note: 'puerto SSH' },
        { name: 'HOSTINGER1_KNOWN_HOSTS', scope: 'repo', value: '203.0.113.10 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDemoHuellaDelServidorDemoHuellaDelServ', note: 'huella del servidor (evita que otro se haga pasar por él)' },
        { name: 'HOSTINGER1_DEPLOY_KEY', scope: 'repo', note: `llave privada standard de esta app: la genera hangar ci keys ${app}` },
        { name: 'HOSTINGER1_DEPLOY_KEY_PROTECTED', scope: 'production', note: `llave privada protected de esta app (hangar ci keys ${app}); solo en el environment production de este repo` },
      ],
      environments: [
        { name: 'production', note: 'con revisores obligatorios (tú); guarda la llave protegida' },
        { name: 'auto', note: 'sin reglas' },
      ],
      command: `scripts/setup-github-repo.sh ${repo} hostinger1`,
      units: comps.map((comp) => {
        const cu = this.ciUnit(app, comp);
        const mine = cu.mine;
        const branches = [...new Set(mine.flatMap((u) => (u.branch ? [u.branch] : [])))];
        const api = mine[0]!.type === 'api';
        return {
          ref: comp ? `${app}/${comp}` : app,
          ...(comp ? { component: comp } : {}),
          workflow: api ? ('deploy-api.yml' as const) : ('deploy-static.yml' as const),
          file: `.github/workflows/${comp ? `deploy-${comp}` : 'deploy'}.yml`,
          branches,
          manualEnvs: mine.filter((u) => !u.branch).map((u) => u.ref.split('@')[1]!),
          protectedEnvs: mine.filter((u) => u.ref.endsWith('@prod')).map(() => 'prod'),
          type: cu.type,
          node: cu.node,
          ci: cu.ci,
          build: cu.build,
          envs: cu.envs,
          yaml: yaml(comp, api, branches.length > 0 ? branches : ['main'], cu),
        };
      }),
      warnings: [],
      keys: { app: this.keyed.has(app) ? ['standard', 'protected'] : [], server: ['standard', 'protected'] },
      ...(done ? { last_deploy: { ref: done.ref, revision: app === 'landing' ? 1 : WORKFLOW_REVISION, repo, at: iso(this.t0, done.ago) } } : {}),
    };
  }

  private ciKeys(app: string, actor: PanelActor): AppKeys {
    if (this.appUnits(app).length === 0) throw new HangarCallError(`no existe "${app}"`, 3);
    const replaced = this.keyed.has(app);
    this.keyed.add(app);
    this.record(actor, 'ci keys', { app });
    const key = (scope: string) => {
      this.keyCount++;
      const body = Buffer.from(`demo-${app}-${scope}-${this.keyCount}-`.repeat(12)).toString('base64').match(/.{1,70}/g)!.slice(0, 5).join('\n');
      return `-----BEGIN OPENSSH PRIVATE KEY-----\n${body}\n-----END OPENSSH PRIVATE KEY-----\n`;
    };
    return {
      app,
      replaced,
      keys: [
        { scope: 'standard', publicKey: `ssh-ed25519 AAAADEMO hangar-standard-${app}`, privateKey: key('standard'), secret: 'HOSTINGER1_DEPLOY_KEY' },
        { scope: 'protected', publicKey: `ssh-ed25519 AAAADEMO hangar-protected-${app}`, privateKey: key('protected'), secret: 'HOSTINGER1_DEPLOY_KEY_PROTECTED' },
      ],
    };
  }

  /**
   * Seguridad simulada (D-112, D-113), como un VPS de Hostinger recién instalado: hangar no activó
   * nada; Ubuntu trae las actualizaciones automáticas. ubuntu ya tiene llave y root entra con contraseña.
   */
  private readonly sec: Record<MeasureId, { setting: MeasureSetting; active: boolean }> = {
    ssh_keys_only: { setting: 'default', active: false },
    ssh_root_key_only: { setting: 'default', active: false },
    ssh_max_tries: { setting: 'default', active: false },
    firewall: { setting: 'default', active: false },
    fail2ban: { setting: 'default', active: false },
    auto_updates: { setting: 'default', active: true },
  };

  private securityStatus(): SecurityStatus {
    const rootNote = 'root entra hoy por SSH con contraseña y dejaría de poder hacerlo: entra con ubuntu y usa sudo.';
    return {
      server: 'hostinger1',
      admin: 'ubuntu',
      admin_has_keys: true,
      measures: MEASURES.map((id) => {
        const { setting, active } = this.sec[id];
        let note: string | undefined;
        if (!active && (id === 'ssh_keys_only' || id === 'ssh_root_key_only') && !this.sec.ssh_root_key_only.active) note = rootNote;
        if (!active && id === 'fail2ban') note = 'Al activarla se instala fail2ban.';
        return {
          id,
          ...MEASURE_TEXT[id],
          setting,
          active,
          recommended: !active && setting === 'default',
          command: `sudo hangar security set ${id} ${active ? 'off' : 'on'}`,
          ...(note ? { note } : {}),
        };
      }),
    };
  }

  private securityChange(args: string[], actor: PanelActor): SecurityChange {
    const [, , id, value] = args as [string, string, MeasureId, 'on' | 'off'];
    if (!(MEASURES as readonly string[]).includes(id)) throw new HangarCallError(`medida desconocida: "${id}"`, 2);
    if (!['on', 'off'].includes(value)) throw new HangarCallError(`valor inválido: "${value}" (on u off)`, 2);
    const before = this.sec[id].active;
    const after = value === 'on';
    const warnings: string[] = [];
    const actions: string[] = [];
    const root = () => (this.sec.ssh_root_key_only.active ? 'prohibit-password' : 'yes');
    if (id === 'ssh_keys_only') {
      actions.push(`Escribe /etc/ssh/sshd_config.d/01-hangar.conf con: PasswordAuthentication ${after ? 'no, KbdInteractiveAuthentication no' : 'yes'}.`, 'Recarga SSH. Las sesiones abiertas no se cortan.');
      if (after && !before) {
        warnings.push(
          'Comprueba antes, en otra ventana, que entras con tu llave: las sesiones abiertas siguen, pero las nuevas ya no aceptan contraseña.',
          'ubuntu deja de entrar con contraseña, también desde programas como WinSCP: solo con su llave.',
        );
        if (root() === 'yes') warnings.push('root entra hoy por SSH con contraseña: dejará de poder hacerlo. Para administrar, entra con ubuntu y usa sudo.');
      }
      if (!after && before) warnings.push('SSH vuelve a aceptar contraseñas: los robots pueden volver a probarlas (fail2ban los frena, pero no del todo).');
    } else if (id === 'ssh_root_key_only') {
      actions.push(`Escribe /etc/ssh/sshd_config.d/01-hangar.conf con: PermitRootLogin ${after ? 'prohibit-password' : 'yes'}.`, 'Recarga SSH. Las sesiones abiertas no se cortan.');
      if (after && !before && !this.sec.ssh_keys_only.active) warnings.push('root entra hoy por SSH con contraseña: dejará de poder hacerlo. Para administrar, entra con ubuntu y usa sudo.');
      if (!after && before) warnings.push('root puede volver a entrar por SSH con contraseña, y es el usuario que todos prueban.');
    } else if (id === 'ssh_max_tries') {
      actions.push(after ? 'Escribe /etc/ssh/sshd_config.d/01-hangar.conf con: MaxAuthTries 3.' : 'Quita MaxAuthTries de /etc/ssh/sshd_config.d/01-hangar.conf: vuelven los 6 intentos.', 'Recarga SSH. Las sesiones abiertas no se cortan.');
    } else if (id === 'firewall') {
      actions.push(after ? (before ? 'El firewall ya está activo con 22, 80 y 443 abiertos.' : 'Activa ufw: bloquea lo que llega desde internet salvo 22/tcp, 80/tcp, 443/tcp.') : 'Apaga ufw: deja de filtrar las conexiones que llegan.');
      if (!after && before) warnings.push('Todo lo que escucha fuera del servidor queda expuesto a internet, MySQL incluido si escucha en todas las interfaces.');
    } else if (id === 'fail2ban') {
      if (after && !before) actions.push('Instala fail2ban (apt-get install fail2ban).');
      actions.push(after ? (before ? 'fail2ban ya está activo.' : 'Activa fail2ban con las reglas de hangar (SSH y límite de Nginx) y lo deja encendido al reiniciar.') : 'Apaga fail2ban y lo deja apagado al reiniciar.');
      if (!after && before) warnings.push('Las IPs que prueban contraseñas o abusan de Nginx dejan de bloquearse.');
    } else {
      actions.push(`Escribe /etc/apt/apt.conf.d/20auto-upgrades: ${after ? 'Ubuntu instala solo las actualizaciones de seguridad cada día' : 'Ubuntu deja de instalar solo las actualizaciones'}.`);
      if (!after && before) warnings.push('Las actualizaciones de seguridad dejan de instalarse solas: tendrás que correr sudo apt upgrade de vez en cuando.');
    }
    const r: SecurityChange = { measure: id, setting: value, active_before: before, active_after: after, actions, warnings, ...(warnings.length > 0 ? { confirm: 'hostinger1' } : {}), applied: false, changed: false };
    if (args.includes('--check')) return r;
    this.sec[id] = { setting: value, active: after };
    this.record(actor, 'security set', { measure: id, value });
    return { ...r, applied: true, changed: before !== after };
  }

  private securityCheck(): CheckResult {
    const st = this.securityStatus();
    const pending = st.measures.filter((m) => m.recommended);
    const active = st.measures.filter((m) => m.active).length;
    return pending.length === 0
      ? { id: 'security', level: 'ok', message: `seguridad: ${active} de ${st.measures.length} medidas activas.` }
      : {
          id: 'security',
          level: 'warning',
          message: `seguridad: se recomienda activar ${pending.map((m) => m.title.toLowerCase()).join('; ')}. Míralas con sudo hangar security o en la página Seguridad del panel.`,
        };
  }

  /** report simulado: datos del demo con el mismo formato de texto que el real. */
  private report(): ServerReport {
    const ok = (id: string, message: string): CheckResult => ({ id, level: 'ok', message });
    const checks: CheckResult[] = [
      ok('tool', `hangar activo: /opt/hangar/${this.hangarVersion}`),
      ok('config', 'configuración válida'),
      ok('dirs', 'carpetas y permisos'),
      ok('deploy-keys', 'llaves de deploy standard y protected'),
      ok('svc-nginx', 'nginx activo'),
      ok('svc-mysql', 'mysql activo'),
      this.securityCheck(),
      ok('nginx-config', 'nginx -t correcto'),
      ok('certs', 'certificados vigentes'),
      ok('disk', 'disco bajo 70 %'),
      ok('ram', 'RAM al 40 %'),
      ok('processes', '6 proceso(s) en línea'),
      ok('health', '6 API(s) responden su healthcheck'),
      ok('backups', 'backups al día'),
      ...(this.hangarVersion === DEMO_LATEST ? [ok('version', `hangar ${DEMO_LATEST} al día`)] : [{ id: 'version', level: 'warning' as const, message: `hay una versión nueva de hangar: ${DEMO_LATEST} (activa ${this.hangarVersion}). Revisa con hangar self-update ${DEMO_LATEST} --check` }]),
      { id: 'workflows', level: 'warning', message: 'landing despliega con un workflow antiguo: corre hangar ci setup landing y reemplaza el archivo en su repo' },
    ];
    const doctor = { ok: true, checks };
    const rows = this.status();
    const apps = this.apps().map((name) => {
      const setup = this.ciSetup(name);
      return {
        name,
        project: this.units.some((u) => u.ref.startsWith(`${name}/`)),
        repo: setup.repo!,
        own_keys: this.keyed.has(name),
        ...(setup.last_deploy ? { github: { at: setup.last_deploy.at, revision: setup.last_deploy.revision } } : {}),
        envs: rows.filter((r) => r.ref.startsWith(`${name}@`) || r.ref.startsWith(`${name}/`)),
      };
    });
    const recent = this.audit([])
      .filter((e) => e.result !== 'ok')
      .map(({ ts, origin, user, command, args, result, error }) => ({ ts, origin, user, command, args, result, ...(error ? { error } : {}) }));
    const base = {
      generated_at: this.now().toISOString(),
      server: 'hostinger1',
      ok: true,
      counts: { errors: 0, warnings: checks.filter((c) => c.level === 'warning').length, ok: checks.filter((c) => c.level === 'ok').length },
      system: this.system(),
      modules: ['backups', 'mysql', 'panel (ip)'],
      config_issues: [],
      doctor,
      apps,
      backups: this.backups().last_run,
      backup_remote: true,
      alerts: 'telegram',
      security: this.securityStatus().measures.map(({ id, title, active, setting }) => ({ id, title, active, setting })),
      recent_errors: recent,
      summary: formatDoctor(doctor),
    };
    return { ...base, text: formatReport(base) };
  }

  /** self-update simulado: tarda unos segundos y deja la versión nueva, como el real con el panel reiniciado. */
  private update(args: string[], actor: PanelActor): unknown {
    const to = args[1]!;
    if (to !== DEMO_LATEST) throw new HangarCallError(`no existe la versión ${to} en el demo`, 3);
    if (args.includes('--check')) {
      return {
        from: this.hangarVersion,
        to,
        changed: false,
        check: {
          changelog: `## ${to} – 2027-01-08\n\n- El panel avisa las versiones nuevas y las instala con un botón.\n- Los secretos del servidor se cargan desde el panel.\n- Corrige el orden de los entornos en la lista de apps.`,
          migrations: [],
          vhosts: [],
        },
      };
    }
    if (this.hangarVersion === to) throw new HangarCallError(`hangar ${to} ya está al día`, 4);
    const from = this.hangarVersion;
    const unit = 'hangar-self-update-20270108120000';
    this.record(actor, 'self-update start', { from, to, unit });
    setTimeout(() => {
      this.hangarVersion = to;
      this.record(actor, 'self-update', { from, to });
    }, this.pace.action === 0 ? 0 : 6_000);
    return { from, to, unit, started: true };
  }

  private backups(app?: string): { files: BackupFile[]; last_run: { at: string; ok: boolean; remote_ok: boolean } } {
    const t = this.t0;
    const files: BackupFile[] = this.snapshots.filter((f) => !app || f.ref.startsWith(app));
    for (const u of this.units.filter((x) => x.type === 'api' && (!app || x.ref.startsWith(app)))) {
      if (!u.ref.endsWith('@prod')) {
        files.push({ ref: u.ref, kind: 'snapshot', file: `pre-${release(t, u.ago, 'b71e0d3')}.sql.gz`, size: 2_400_000, at: iso(t, u.ago) });
        continue;
      }
      for (let d = 0; d < 7; d++) {
        const day = new Date(t.getTime() - d * DAY).toISOString().slice(0, 10).replaceAll('-', '');
        files.push({ ref: u.ref, kind: 'daily', file: `${day}.sql.gz`, size: 18_300_000 + d * 41_000, at: new Date(t.getTime() - d * DAY - 9 * 3_600_000).toISOString() });
      }
      files.push({ ref: u.ref, kind: 'weekly', file: '20261213.sql.gz', size: 18_100_000, at: iso(t, 60 * 24 * 3) });
      files.push({ ref: u.ref, kind: 'env', file: `${new Date(t.getTime() - DAY).toISOString().slice(0, 10).replaceAll('-', '')}T060000Z-daily.env.age`, size: 1_400, at: iso(t, 60 * 9) });
    }
    const left = files.filter((f) => !this.deleted.has(`${f.ref} ${f.kind}/${f.file}`)).sort((a, b) => b.at.localeCompare(a.at));
    return { files: left, last_run: { at: iso(t, 60 * 9), ok: true, remote_ok: true } };
  }

  private audit(args: string[]): AuditEntry[] {
    const t = this.t0;
    const rows: [number, string, string, string, Record<string, unknown>, AuditEntry['result'], string?][] = [
      [42, 'ci', 'deploy', 'deploy', { ref: 'api-tienda@qa', release: release(t, 42, '4f9c2a1') }, 'reverted', 'healthcheck /health respondió 503'],
      [95, 'ci', 'deploy', 'deploy', { ref: 'web-tienda@qa', release: release(t, 95, '9a3c5e7') }, 'ok'],
      [180, 'panel', 'panel:victor', 'rollback', { ref: 'api-tienda@prod' }, 'ok'],
      [60 * 5, 'ci', 'deploy', 'deploy', { ref: 'clinica/api@qa' }, 'ok'],
      [60 * 9, 'cron', 'root', 'backup run', {}, 'ok'],
      [60 * 10, 'cron', 'root', 'config push', { repo: 'git@github.com:mi-org/infra-hostinger1.git' }, 'ok'],
      [60 * 26, 'cli', 'victor', 'promote', { app: 'api-tienda', from: 'qa', to: 'prod' }, 'ok'],
      [60 * 30, 'cli', 'victor', 'vars set', { ref: 'api-tienda@prod', keys: ['STRIPE_KEY'] }, 'ok'],
      [60 * 50, 'cli', 'victor', 'db reset', { ref: 'api-tienda@demo' }, 'ok'],
      [60 * 72, 'ci', 'deploy', 'deploy', { ref: 'clinica/web@prod' }, 'ok'],
      [60 * 24 * 4, 'cli', 'victor', 'apply', { app: 'landing' }, 'ok'],
      [60 * 24 * 9, 'cli', 'victor', 'pause', { ref: 'api-tienda@dev' }, 'ok'],
    ];
    const all = [...this.log, ...rows.map(([m, origin, user, command, a, result, error]) => ({ ts: iso(t, m), origin, user, command, args: a, result, ...(error ? { error } : {}) }))];
    const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
    const app = opt('--app');
    const origin = opt('--origin');
    const user = opt('--user');
    const command = opt('--command');
    return all.filter((e) => {
      const ref = String(e.args.ref ?? e.args.app ?? '');
      return (!app || ref === app || ref.startsWith(`${app}@`) || ref.startsWith(`${app}/`)) && (!origin || e.origin === origin) && (!user || e.user === user) && (!command || e.command === command);
    });
  }

  private show(ref: string): Record<string, unknown> {
    const u = this.unit(ref);
    return {
      ref,
      type: u.type,
      domain: u.domain,
      branch: u.branch ?? null,
      deploy: u.branch ? 'auto' : 'manual',
      protected: ref.endsWith('@prod'),
      ...(u.type === 'api' ? { node: 24, port: u.port, instances: ref.endsWith('@prod') ? 2 : 1, memory_limit: '300M', healthcheck: '/health', database: ref.replace(/[@/-]/g, '_'), shared_dirs: ['uploads'] } : { spa: true }),
      nginx: { max_body_size: '20m', proxy_timeout: '60s', ...(ref.endsWith('@qa') ? { basic_auth: true } : {}) },
      keep_releases: 5,
    };
  }

  // ------------------------------------------------------------------------ acciones

  private record(actor: PanelActor, command: string, args: Record<string, unknown>): void {
    this.log.unshift({ ts: this.now().toISOString(), origin: 'panel', user: `panel:${actor.username}`, command, args, result: 'ok', ip: actor.ip });
  }

  private activate(ref: string, rel: string, kind: DeployRecord['kind'], actor: PanelActor, from?: string): void {
    const u = this.unit(ref);
    const c = this.ch(u.ref);
    c.current = rel;
    c.records.unshift({ release: rel, commit: rel.slice(-7), ...(u.branch ? { branch: u.branch } : {}), at: this.now().toISOString(), result: 'ok', origin: 'panel', actor: `panel:${actor.username}`, duration_ms: 4_200, kind, ...(from ? { message: `desde ${from}` } : {}) });
  }

  private act(args: string[], actor: PanelActor, input?: string): unknown {
    const [cmd, a1, a2] = args;
    switch (cmd) {
      case 'rollback': {
        const list = this.releases(a1!);
        const idx = list.findIndex((r) => r.current);
        const target = a2 && a2 !== '--json' ? a2 : list[idx + 1]?.release;
        if (!target || !list.some((r) => r.release === target)) throw new HangarCallError('no hay una release anterior guardada', 3);
        if (target === list[idx]!.release) throw new HangarCallError(`${target} ya es la release activa`, 5);
        this.activate(a1!, target, 'rollback', actor);
        this.record(actor, 'rollback', { ref: a1, release: target });
        return { ref: a1, release: target, previous: list[idx]!.release };
      }
      case 'pause':
      case 'resume': {
        const u = this.unit(a1!);
        u.state = cmd === 'pause' ? 'en pausa' : u.type === 'api' ? 'online' : 'activa';
        if (cmd === 'resume' && u.cpu === undefined && u.type === 'api') Object.assign(u, { cpu: 1, mem: 104, restarts: 0 });
        this.record(actor, cmd, { ref: a1 });
        return { ref: a1, state: u.state };
      }
      case 'restart': {
        const u = this.unit(a1!);
        if (u.type !== 'api') throw new HangarCallError(`${a1} es una web estática: no tiene proceso que reiniciar`, 2);
        if (u.state !== 'online') throw new HangarCallError(`${a1} está en pausa: reactívalo primero`, 5);
        this.record(actor, 'restart', { ref: a1 });
        return { ref: a1, restarted: true };
      }
      case 'promote': {
        const from = args[args.indexOf('--from') + 1]!;
        const to = args[args.indexOf('--to') + 1]!;
        const refs = this.units.filter((u) => u.ref === `${a1}@${from}` || u.ref.startsWith(`${a1}/`) && u.ref.endsWith(`@${from}`));
        if (refs.length === 0) throw new HangarCallError(`${a1} no tiene el entorno ${from}`, 3);
        const done = refs.map((src) => {
          const dst = src.ref.replace(`@${from}`, `@${to}`);
          this.unit(dst);
          const rel = this.currentRelease(src.ref);
          this.activate(dst, rel, 'promote', actor, from);
          return { ref: dst, release: rel };
        });
        this.record(actor, 'promote', { app: a1, from, to });
        return done;
      }
      case 'migrate': {
        const c = this.ch(this.unit(a1!).ref);
        if (args.includes('--status')) return { release: this.currentRelease(a1!), active: true, tool: 'sql', applied: c.applied.map((name, i) => ({ name, applied_at: iso(this.t0, 60 * 24 * (30 - i * 6)) })), pending: c.pending };
        const ran = c.pending.splice(0);
        c.applied.push(...ran);
        if (ran.length) this.snapshots.unshift({ ref: this.unit(a1!).ref, kind: 'snapshot', file: `pre-${this.currentRelease(a1!)}.sql.gz`, size: 2_100_000, at: this.now().toISOString() });
        this.record(actor, 'migrate', { ref: a1 });
        return { ref: a1, ran, ...(ran.length ? { snapshot: 'pre-migración' } : {}) };
      }
      case 'backup':
      case 'release': {
        // backup delete <ref> <tipo> <archivo> | release delete <ref> <release>
        const u = this.unit(a2!);
        if (u.ref.endsWith('@prod') && !args.includes('--confirm')) throw new HangarCallError(`${u.ref} es protegido: confirma con --confirm`, 4);
        if (cmd === 'backup') {
          const [kind, file] = args.slice(3) as [string, string];
          if (!this.backups().files.some((f) => f.ref === u.ref && f.kind === kind && f.file === file)) throw new HangarCallError(`no existe el respaldo ${file} (${kind}) de ${u.ref}`, 3);
          this.deleted.add(`${u.ref} ${kind}/${file}`);
          this.record(actor, 'backup delete', { ref: u.ref, kind, file });
          return { ref: u.ref, kind, file };
        }
        const rel = args[3]!;
        const row = this.releases(u.ref).find((r) => r.release === rel);
        if (!row) throw new HangarCallError(`no existe la release ${rel} en ${u.ref}`, 3);
        if (row.current) throw new HangarCallError(`${rel} es la release activa de ${u.ref}: no se puede eliminar`, 4);
        this.deleted.add(`${u.ref} ${rel}`);
        this.record(actor, 'release delete', { ref: u.ref, release: rel });
        return { ref: u.ref, release: rel, remaining: this.releases(u.ref).length };
      }
      case 'db': {
        if (a1 === 'clone') {
          const from = args[args.indexOf('--from') + 1]!;
          const to = args[args.indexOf('--to') + 1]!;
          const targets = this.units.filter((x) => x.type === 'api' && (x.ref === `${a2}@${to}` || (x.ref.startsWith(`${a2}/`) && x.ref.endsWith(`@${to}`))));
          if (targets.length === 0) throw new HangarCallError(`${a2} no tiene una base en ${to}`, 3);
          if (to === 'prod' && !args.includes('--confirm')) throw new HangarCallError(`${a2}@prod es protegido: confirma con --confirm`, 4);
          this.record(actor, 'db clone', { app: a2, from, to });
          return targets.map((x) => ({ from: x.ref.replace(`@${to}`, `@${from}`), to: x.ref, sanitized: true }));
        }
        const ref = a2!;
        const u = this.unit(ref);
        if (u.type !== 'api') throw new HangarCallError(`${ref} no tiene base de datos`, 2);
        if (a1 === 'restore') {
          const snap = args[args.indexOf('--snapshot') + 1]!;
          if (ref.endsWith('@prod') && !args.includes('--confirm')) throw new HangarCallError(`${ref} es protegido: confirma con --confirm`, 4);
          const safety = `pre-restore-${this.now().toISOString().replace(/[-:]/g, '').slice(0, 15)}.sql.gz`;
          this.snapshots.unshift({ ref: u.ref, kind: 'snapshot', file: safety, size: 2_200_000, at: this.now().toISOString() });
          this.record(actor, 'db restore', { ref, snapshot: snap });
          return { ref, restored: snap, safety };
        }
        if (a1 === 'reset') {
          if (ref.endsWith('@prod')) throw new HangarCallError(`${ref} es protegido`, 4);
          this.record(actor, 'db reset', { ref });
          return { ref, migrations: this.ch(u.ref).applied, seeded: true };
        }
        const stamp = this.now().toISOString().replace(/[-:]/g, '').slice(0, 15);
        const file = `manual-${stamp}.sql.gz`;
        this.snapshots.unshift({ ref: u.ref, kind: 'snapshot', file, size: 2_300_000, at: this.now().toISOString() });
        this.record(actor, 'db backup', { ref });
        return { ref, file };
      }
      default:
        return this.admin(args, actor, input);
    }
  }

  // ------------------------------------------------------------------------ nivel 3

  private appUnits(app: string): DemoUnit[] {
    return this.units.filter((u) => u.ref.startsWith(`${app}@`) || u.ref.startsWith(`${app}/`));
  }

  private registry(app: string): string {
    const saved = this.registries.get(app);
    if (saved) return saved;
    const units = this.appUnits(app);
    if (units.length === 0) throw new HangarCallError(`no existe el registro de "${app}"`, 3);
    if (units.some((u) => u.ref.includes('/'))) {
      const envs = [...new Set(units.map((u) => u.ref.split('@')[1]!))];
      const comps = [...new Set(units.map((u) => u.ref.split('@')[0]!.split('/')[1]!))];
      const envUnits = (e: string) => units.filter((u) => u.ref.endsWith(`@${e}`));
      return [
        'schema_version: 1',
        `name: ${app}`,
        'components:',
        ...comps.flatMap((c) => {
          const any = units.find((u) => u.ref.startsWith(`${app}/${c}@`))!;
          return [`  ${c}:`, `    type: ${any.type}`, `    repo: mi-org/${app}-${c}`, ...(any.type === 'api' ? ['    healthcheck: /health', '    migrations:', '      tool: sql'] : ['    spa: true'])];
        }),
        'environments:',
        ...envs.flatMap((e) => {
          const branch = envUnits(e).find((u) => u.branch)?.branch;
          return [
            `  ${e}:`,
            ...(e === 'prod' ? ['    protected: true'] : []),
            '    domains:',
            ...envUnits(e).map((u) => `      ${u.ref.split('@')[0]!.split('/')[1]}: ${u.domain}`),
            ...(branch ? [`    branch: ${branch}`] : ['    deploy: manual']),
          ];
        }),
        '',
      ].join('\n');
    }
    const first = units[0]!;
    return renderNewApp({
      name: app,
      type: first.type,
      repo: `mi-org/${app}`,
      environments: units.map((u) => ({ name: u.ref.split('@')[1]!, domain: u.domain, ...(u.branch ? { branch: u.branch } : {}) })),
      ...(first.type === 'api' ? { migrations: 'sql' as const } : {}),
    });
  }

  private varsOf(ref: string): DemoVar[] {
    const u = this.unit(ref);
    if (u.type !== 'api') throw new HangarCallError(`${ref} es una web estática: no tiene .env`, 2);
    let v = this.vars.get(u.ref);
    if (!v) {
      const env = u.ref.split('@')[1]!;
      const db = u.ref.split('@')[0]!.replace(/[/-]/g, '_') + (env === 'prod' ? '' : `_${env}`);
      v = [
        { key: 'NODE_ENV', source: 'hangar', value: 'production' },
        { key: 'APP_ENV', source: 'hangar', value: env },
        { key: 'PORT', source: 'hangar', value: String(u.port) },
        { key: 'APP_URL', source: 'hangar', value: `https://${u.domain}` },
        { key: 'DB_HOST', source: 'hangar', value: '127.0.0.1' },
        { key: 'DB_NAME', source: 'hangar', value: db },
        { key: 'DB_USER', source: 'hangar', value: `${db}_app`.slice(0, 32) },
        { key: 'DB_PASSWORD', source: 'hangar', value: '••••••' },
        { key: 'JWT_SECRET', source: 'usuario', value: '••••••' },
        { key: 'STRIPE_KEY', source: 'usuario', value: '••••••' },
        { key: 'SMTP_PASSWORD', source: 'usuario', value: env === 'prod' ? '••••••' : '(vacío)' },
      ];
      this.vars.set(u.ref, v);
    }
    return v;
  }

  /** En la demo, el DNS de los dominios qa y dev "propaga" al segundo intento. */
  private dns(domains: string[]): { domain: string; ok: boolean; addresses: string[] }[] {
    return domains.map((d) => {
      const late = /^(qa|dev)[.-]/.test(d) && !this.dnsSeen.has(d);
      this.dnsSeen.add(d);
      return { domain: d, ok: !late, addresses: late ? [] : ['203.0.113.10'] };
    });
  }

  private applyChanges(app: string, envs: { name: string; domain: string }[], type: 'api' | 'static'): { action: string; target: string; detail?: string; diff?: string }[] {
    return envs.flatMap((e) => {
      const vhost = `${e.name}-${app}`;
      const body = type === 'api' ? '    location / { proxy_pass http://127.0.0.1:<puerto>; }' : `    root /var/www/${app}/${e.name}/current;`;
      return [
        { action: 'mkdir', target: `/var/www/${app}/${e.name}/releases` },
        { action: 'write', target: `/etc/nginx/sites-available/${vhost}.conf`, detail: e.domain, diff: ['+ server {', `+     server_name ${e.domain};`, '+     include /etc/hangar/snippets/tls.conf;', `+ ${body}`, '+ }'].join('\n') },
        { action: 'symlink', target: `/etc/nginx/sites-enabled/${vhost}.conf` },
        ...(type === 'api'
          ? [
              { action: 'sql', target: `CREATE DATABASE ${app.replace(/-/g, '_')}${e.name === 'prod' ? '' : `_${e.name}`}` },
              { action: 'write', target: `/var/www/${app}/${e.name}/shared/.env`, detail: 'variables generadas por hangar (600)' },
            ]
          : []),
        { action: 'exec', target: `certbot certonly --webroot -d ${e.domain}` },
      ];
    });
  }

  private admin(args: string[], actor: PanelActor, input: string | undefined): unknown {
    const [cmd, a1, a2] = args;
    const opt = (n: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
    const many = (n: string) => args.flatMap((x, i) => (x === n ? [args[i + 1]!] : []));
    switch (cmd) {
      case 'self-update':
        return this.update(args, actor);
      case 'ci':
        if (a1 === 'config') return this.ciConfig(a2!, JSON.parse(input ?? '{}') as CiConfigInput, actor);
        return a1 === 'setup' ? this.ciSetup(a2!) : this.ciKeys(a2!, actor);
      case 'secret': {
        if (a1 === 'list') return Object.entries(SERVER_SECRETS).map(([name, note]) => ({ name, set: this.secretsSet.has(name), note }));
        const name = a2!;
        if (!Object.hasOwn(SERVER_SECRETS, name)) throw new HangarCallError(`secreto desconocido: "${name}"`, 2);
        const had = this.secretsSet.has(name);
        if (a1 === 'set') {
          if (!input?.trim()) throw new HangarCallError('el valor está vacío', 2);
          this.secretsSet.add(name);
          this.record(actor, 'secret set', { name });
          return { name, changed: true };
        }
        this.secretsSet.delete(name);
        if (had) this.record(actor, 'secret unset', { name });
        return { name, changed: had };
      }
      case 'vars': {
        const ref = a2!;
        const list = this.varsOf(ref);
        if (a1 === 'list') return { ref, vars: list, registry: [] };
        const key = args[3]!;
        const row = list.find((v) => v.key === key);
        if (row?.source === 'hangar' && key !== 'DB_PASSWORD') throw new HangarCallError(`${key} la maneja hangar: no se puede cambiar`, 2);
        if (a1 === 'set') {
          if (row) row.value = '••••••';
          else list.push({ key, source: 'usuario', value: '••••••' });
          this.record(actor, 'vars set', { ref, keys: [key] });
          return { ref, keys: [key], changed: true, reloaded: true };
        }
        if (!row) return { ref, missing: [key], changed: false, reloaded: false };
        list.splice(list.indexOf(row), 1);
        this.record(actor, 'vars unset', { ref, keys: [key] });
        return { ref, missing: [], changed: true, reloaded: true };
      }
      case 'new': {
        const envs = many('--env').map((e) => {
          const m = /^([^=]+)=([^:,]+)(?:,([^:]+))?(?::(.+))?$/.exec(e)!;
          const env: { name: string; domain: string; apiDomain?: string; branch?: string; database?: string } = { name: m[1]!, domain: m[2]!, ...(m[3] ? { apiDomain: m[3] } : {}), ...(m[4] ? { branch: m[4] } : {}) };
          return env;
        });
        for (const d of many('--database')) {
          const [envName, database] = d.split('=') as [string, string];
          const target = envs.find((e) => e.name === envName);
          if (target) target.database = database;
        }
        const type = opt('--type') as 'api' | 'static' | 'project';
        const routing = opt('--routing') as 'subdomains' | 'same-domain' | undefined;
        if (type !== 'static') {
          // Como en un servidor real (D-102): una base que ya existe pide otro nombre.
          const existing = new Set(this.units.filter((u) => u.type === 'api').map((u) => { const r = parseRef(u.ref); return defaultDatabase(r.app, r.env!); }));
          const taken = envs.map((e) => ({ e, db: e.database ?? defaultDatabase(a1!, e.name) })).filter((x) => existing.has(x.db));
          if (taken.length > 0) {
            throw new HangarCallError(`hay que elegir otro nombre de base de datos:\n${taken.map((x) => `  - ${x.e.name}: la base ${x.db} no se puede usar (ya existe en MySQL). Elige otro nombre, por ejemplo ${x.db}_2 (--database ${x.e.name}=${x.db}_2)`).join('\n')}`, 2);
          }
        }
        const webRepo = opt('--web-repo');
        const mc = opt('--migrations-command');
        const spec = {
          name: a1!,
          type,
          repo: opt('--repo')!,
          environments: envs,
          ...(webRepo ? { webRepo } : {}),
          ...(routing ? { routing } : {}),
          ...(type !== 'static' ? { migrations: (opt('--migrations') ?? 'sql') as 'sql', ...(mc ? { migrationsCommand: mc } : {}) } : {}),
        };
        if (this.appUnits(a1!).length > 0) throw new HangarCallError(`ya existe el registro de "${a1}"`, 4);
        const text = renderNewApp(spec);
        // Unidades que se crean: una por entorno, o api y web por entorno en un proyecto.
        const planned = envs.flatMap((e) =>
          type === 'project'
            ? [
                { env: e, ref: `${a1}/api@${e.name}`, path: `${a1}-api`, type: 'api' as const, domain: routing === 'same-domain' ? undefined : (e.apiDomain ?? defaultApiDomain(e.domain, e.name)) },
                { env: e, ref: `${a1}/web@${e.name}`, path: `${a1}-web`, type: 'static' as const, domain: e.domain },
              ]
            : [{ env: e, ref: `${a1}@${e.name}`, path: a1!, type, domain: e.domain }],
        );
        const domains = planned.flatMap((u) => (u.domain ? [u.domain] : []));
        const used = domains.find((d) => this.units.some((u) => u.domain === d));
        if (used) throw new HangarCallError(`el dominio ${used} ya lo usa otra app`, 2);
        if (args.includes('--preview')) {
          const changes = planned.flatMap((u) => this.applyChanges(u.path, [{ name: u.env.name, domain: u.domain ?? `${u.env.domain} (/api)` }], u.type));
          return { app: a1, text, changes, dns: this.dns(domains), ip: '203.0.113.10', domainsChanged: true };
        }
        let port = Math.max(...this.units.map((u) => u.port ?? 3000)) + 1;
        for (const u of planned) {
          this.units.push({ ref: u.ref, type: u.type, domain: u.domain ?? u.env.domain, ...(u.type === 'api' ? { port: port++ } : {}), state: args.includes('--apply') ? 'sin release' : 'sin aplicar', ago: 0, result: 'ok', fresh: true, ...(u.env.branch ? { branch: u.env.branch } : {}) });
        }
        this.registries.set(a1!, text);
        this.record(actor, 'new', { app: a1, type, envs: envs.map((e) => e.name) });
        if (args.includes('--apply')) this.record(actor, 'apply', { ref: a1 });
        return { app: a1, file: `/etc/hangar/apps/${a1}.yml`, text, changed: true };
      }
      case 'edit': {
        const app = a1!;
        const before = this.registry(app);
        if (args.includes('--print')) return { app, text: before };
        const text = input ?? '';
        const nameLine = text.split('\n').some((l) => l.trim() === `name: ${app}`);
        if (!nameLine) throw new HangarCallError(`el registro resultante no es válido:\n  apps/${app}.yml: name no coincide con el archivo`, 2);
        const badType = text.split('\n').find((l) => /^\s*type:/.test(l) && !/type:\s*(api|static)\s*$/.test(l));
        if (badType) throw new HangarCallError(`el registro resultante no es válido:\n  apps/${app}.yml: type debe ser api o static`, 2);
        const domainsChanged = domainsOf(text).join(' ') !== domainsOf(before).join(' ');
        if (args.includes('--preview')) {
          if (text === before) return { app, changes: [], dns: [], domainsChanged: false };
          const changes = [
            { action: 'write', target: `/etc/hangar/apps/${app}.yml`, diff: lineDiff(before, text) },
            ...this.appUnits(app).map((u) => ({ action: 'write', target: `/etc/nginx/sites-available/${u.ref.split('@')[1]}-${app}.conf`, detail: 'vhost regenerado' })),
            { action: 'exec', target: 'nginx -t && systemctl reload nginx' },
          ];
          return { app, changes, dns: this.dns(domainsOf(text)), ip: '203.0.113.10', domainsChanged };
        }
        if (text === before) return { app, changed: false };
        this.registries.set(app, text);
        this.record(actor, 'edit', { app });
        this.record(actor, 'apply', { app });
        return { app, changed: true, report: { units: [], changed: true } };
      }
      case 'apply': {
        const [app, env] = a1!.split('@') as [string, string | undefined];
        for (const u of this.appUnits(app)) if ((!env || u.ref.endsWith(`@${env}`)) && u.state === 'sin aplicar') u.state = 'sin release';
        this.record(actor, 'apply', { ref: a1 });
        return { units: [], changed: true };
      }
      case 'env': {
        if (a1 === 'add') {
          const app = a2!;
          const env = args[3]!;
          const from = opt('--from') ?? 'prod';
          const src = this.appUnits(app).filter((u) => u.ref.endsWith(`@${from}`));
          if (src.length === 0) throw new HangarCallError(`${app} no tiene el entorno ${from}`, 3);
          if (this.appUnits(app).some((u) => u.ref.endsWith(`@${env}`))) throw new HangarCallError(`${app} ya tiene el entorno ${env}`, 2);
          const domains = many('--domain');
          const refs = src.map((u) => u.ref.replace(`@${from}`, `@${env}`));
          const copiedKeys = src.some((u) => u.type === 'api') ? ['JWT_SECRET', 'STRIPE_KEY', 'SMTP_PASSWORD'] : [];
          if (args.includes('--dry-run')) return { refs, from, copiedKeys, dryRun: true };
          let port = Math.max(...this.units.map((u) => u.port ?? 3000)) + 1;
          const branch = opt('--branch');
          for (const u of src) {
            const comp = u.ref.split('@')[0]!.split('/')[1];
            const d = (comp ? domains.find((x) => x.startsWith(`${comp}=`))?.split('=')[1] : domains[0]) ?? `${env}-${u.domain}`;
            this.units.push({ ref: u.ref.replace(`@${from}`, `@${env}`), type: u.type, domain: d, ...(u.type === 'api' ? { port: port++ } : {}), state: 'sin release', ago: 0, result: 'ok', fresh: true, ...(branch ? { branch } : {}) });
          }
          this.registries.delete(app);
          this.record(actor, 'env add', { app, env, from });
          return { refs, from, copiedKeys };
        }
        const ref = a2!;
        const [app, env] = ref.split('@') as [string, string];
        const gone = this.appUnits(app).filter((u) => u.ref.endsWith(`@${env}`));
        if (gone.length === 0) throw new HangarCallError(`${app} no tiene el entorno ${env}`, 3);
        if (env === 'prod' && opt('--confirm') !== app) throw new HangarCallError(`${ref} es protegido: confirma con --confirm ${app}`, 4);
        for (const u of gone) this.units.splice(this.units.indexOf(u), 1);
        this.registries.delete(app);
        this.record(actor, 'env remove', { ref });
        return { removed: gone.map((u) => u.ref), backups: gone.filter((u) => u.type === 'api').map((u) => `/var/backups/hangar/removed/${u.ref.replace(/[@/]/g, '-')}.sql.gz`) };
      }
      case 'remove': {
        const gone = this.appUnits(a1!);
        if (gone.length === 0) throw new HangarCallError(`no existe "${a1}"`, 3);
        for (const u of gone) this.units.splice(this.units.indexOf(u), 1);
        this.registries.delete(a1!);
        this.record(actor, 'remove', { app: a1 });
        return { removed: gone.map((u) => u.ref), backups: [`/var/backups/hangar/removed/${a1}.tar.gz`] };
      }
      default:
        throw new Error(`demo: comando no simulado: ${cmd}`);
    }
  }

  async json<T>(args: string[], actor: PanelActor, input?: string): Promise<T> {
    const [cmd, a1] = args;
    const reads = ['system', 'status', 'releases', 'deploys', 'show', 'audit', 'report'];
    const isRead = reads.includes(cmd!) || (cmd === 'ci' && a1 === 'setup') || (cmd === 'backup' && a1 === 'list') || ['--status', '--print', '--preview'].some((f) => args.includes(f)) || (['vars', 'secret', 'security'].includes(cmd!) && a1 === 'list') || args.includes('--check');
    // Las acciones tardan un poco, para ver el estado "trabajando" en la interfaz.
    await new Promise((r) => setTimeout(r, isRead ? this.pace.read : this.pace.action));
    const data: unknown = (() => {
      switch (cmd) {
        case 'system':
          return this.system();
        case 'version':
          this.searchedAt = this.now().toISOString();
          return { active: this.hangarVersion, installed: [this.hangarVersion], source: 'github:org/hangar', latest: DEMO_LATEST, update_available: this.hangarVersion !== DEMO_LATEST };
        case 'report':
          return this.report();
        case 'security':
          return a1 === 'list' ? this.securityStatus() : this.securityChange(args, actor);
        case 'status':
          return this.status(a1);
        case 'releases':
          return this.releases(a1!);
        case 'deploys':
          return { ref: a1, deploys: this.deploys(a1!) };
        case 'show':
          return this.show(a1!);
        case 'backup':
          return a1 === 'delete' ? this.act(args, actor, input) : this.backups(args[2]);
        case 'audit':
          return this.audit(args);
        default:
          return this.act(args, actor, input);
      }
    })();
    return data as T;
  }

  stream(args: string[], _actor: PanelActor, onLine: (line: string) => void): LogStream {
    const ref = args[1] ?? '';
    const nginx = args.includes('--nginx');
    const t = this.now();
    const sample = nginx
      ? [
          '100.64.0.7 - - "GET /api/productos?pagina=2 HTTP/2.0" 200 4211 "-" 0.041',
          '100.64.0.7 - - "POST /api/carrito HTTP/2.0" 201 312 "-" 0.087',
          '181.43.2.10 - - "GET /health HTTP/1.1" 200 15 "-" 0.002',
          '181.43.2.10 - - "POST /api/pagos HTTP/2.0" 502 166 "-" 1.203',
        ]
      : [
          'GET /health 200 2ms',
          'GET /api/productos?pagina=2 200 41ms',
          'POST /api/carrito 201 87ms',
          'GET /api/productos/1832 200 12ms',
          'POST /api/pagos 502 1203ms — tiempo de espera del proveedor',
          'GET /api/categorias 200 9ms',
        ];
    for (let i = 0; i < 30; i++) onLine(`${iso(t, 30 - i).slice(0, 19)}Z [${ref}] ${sample[i % sample.length]}`);
    let n = 0;
    const timer = setInterval(() => onLine(`${new Date().toISOString().slice(0, 19)}Z [${ref}] ${sample[n++ % sample.length]}`), 1500);
    let resolve: () => void = () => undefined;
    const done = new Promise<void>((r) => (resolve = r));
    return {
      stop: () => {
        clearInterval(timer);
        resolve();
      },
      done,
    };
  }
}
