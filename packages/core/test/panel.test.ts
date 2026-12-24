import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  hashPanelPassword,
  hotp,
  otpauthUri,
  totpCounter,
  verifyPanelPassword,
  verifyTotp,
} from '../src/panel/crypto';
import { PanelHangar, type HangarRunner } from '../src/panel/client';
import { PANEL_LIMITS, PanelStore, roleAllows } from '../src/panel/store';
import { REPO_ROOT } from './helpers';

const at = (iso: string) => new Date(iso);
const plus = (d: Date, minutes: number) => new Date(d.getTime() + minutes * 60_000);
/** Código válido para un secreto en un momento dado. */
const codeAt = (secret: string, d: Date) => hotp(base32Decode(secret), totpCounter(d));

describe('crypto del panel', () => {
  it('TOTP cumple los vectores del RFC 6238 (SHA-1, 6 dígitos)', () => {
    const secret = Buffer.from('12345678901234567890');
    for (const [t, code] of [
      [59, '287082'],
      [1111111109, '081804'],
      [1234567890, '005924'],
      [2000000000, '279037'],
    ] as const) {
      expect(hotp(secret, Math.floor(t / 30))).toBe(code);
    }
    expect(base32Decode(base32Encode(secret))).toEqual(secret);
  });

  it('acepta un paso de desfase, rechaza códigos reusados y con formato raro', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    const now = new Date(1111111109 * 1000);
    const used = verifyTotp(secret, '081804', now)!;
    expect(used).toBe(totpCounter(now));
    expect(verifyTotp(secret, '081804', plus(now, 0.5))).toBe(used); // 30 s después aún vale
    expect(verifyTotp(secret, '081804', now, used)).toBeUndefined(); // ya usado
    expect(verifyTotp(secret, '081804', plus(now, 2))).toBeUndefined(); // demasiado tarde
    expect(verifyTotp(secret, '81804', now)).toBeUndefined();
    expect(verifyTotp(secret, '08180a', now)).toBeUndefined();
    expect(otpauthUri('Hangar', 'ana', 'ABC')).toBe('otpauth://totp/Hangar%3Aana?secret=ABC&issuer=Hangar&algorithm=SHA1&digits=6&period=30');
  });

  it('argon2id: verifica la contraseña correcta, rechaza otras y exige 12 caracteres', async () => {
    const h = await hashPanelPassword('una clave larga');
    expect(h).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await verifyPanelPassword('una clave larga', h)).toBe(true);
    expect(await verifyPanelPassword('una clave larg4', h)).toBe(false);
    expect(await verifyPanelPassword('una clave larga', undefined)).toBe(false);
    expect(await verifyPanelPassword('x', '$argon2id$v=19$m=99999999,t=2,p=1$YQ$YQ')).toBe(false);
    await expect(hashPanelPassword('corta')).rejects.toThrow(/12 caracteres/);
  });

  it('roles: admin incluye a operador y lector', () => {
    expect(roleAllows('admin', 'operador')).toBe(true);
    expect(roleAllows('operador', 'operador')).toBe(true);
    expect(roleAllows('lector', 'operador')).toBe(false);
  });
});

describe('PanelStore', () => {
  const T0 = at('2026-12-16T12:00:00Z');

  async function withUser(role: 'lector' | 'operador' | 'admin' = 'admin') {
    const store = new PanelStore(':memory:');
    const t = await store.addUser('ana', role, 'una clave larga', T0);
    return { store, secret: t.secret };
  }

  it('login en dos pasos: contraseña y código; la sesión trae rol y CSRF', async () => {
    const { store, secret } = await withUser();
    const { pending } = await store.startLogin('ana', 'una clave larga', '100.64.0.2', T0);
    const s = store.completeLogin(pending, codeAt(secret, T0), '100.64.0.2', T0);
    expect(s.session).toMatchObject({ username: 'ana', role: 'admin' });
    expect(store.session(s.token, plus(T0, 1))).toMatchObject({ username: 'ana', csrf: s.csrf });
    expect(PanelStore.csrfMatches(s.session, s.csrf)).toBe(true);
    expect(PanelStore.csrfMatches(s.session, 'otro')).toBe(false);
    expect(PanelStore.csrfMatches(s.session, undefined)).toBe(false);
    // El token del paso 1 es de un solo uso.
    expect(() => store.completeLogin(pending, codeAt(secret, T0), '100.64.0.2', T0)).toThrow(/código incorrecto/);
    expect(store.events().map((e) => e.event)).toContain('login');
  });

  it('el mismo mensaje para usuario inexistente o contraseña mala; 5 fallos bloquean 15 minutos', async () => {
    const { store, secret } = await withUser();
    await expect(store.startLogin('nadie', 'una clave larga', 'ip', T0)).rejects.toThrow(/usuario o contraseña incorrectos/);
    for (let i = 0; i < PANEL_LIMITS.maxFailures; i++) await expect(store.startLogin('ana', 'mala clave!!!', 'ip', T0)).rejects.toThrow(/usuario o contraseña incorrectos/);
    // Bloqueada: ni con la contraseña correcta.
    await expect(store.startLogin('ana', 'una clave larga', 'ip', plus(T0, 14))).rejects.toThrow();
    expect(store.listUsers()[0]!.locked_until).toBeDefined();
    const later = plus(T0, 16);
    const { pending } = await store.startLogin('ana', 'una clave larga', 'ip', later);
    expect(store.completeLogin(pending, codeAt(secret, later), 'ip', later).session.username).toBe('ana');
  });

  it('un código malo cuenta como fallo y el paso 2 vence a los 5 minutos', async () => {
    const { store, secret } = await withUser();
    const a = await store.startLogin('ana', 'una clave larga', 'ip', T0);
    expect(() => store.completeLogin(a.pending, '000000', 'ip', T0)).toThrow(/código incorrecto/);
    const b = await store.startLogin('ana', 'una clave larga', 'ip', T0);
    const late = plus(T0, PANEL_LIMITS.pendingMinutes + 1);
    expect(() => store.completeLogin(b.pending, codeAt(secret, late), 'ip', late)).toThrow(/vencido/);
    expect(store.events().some((e) => e.detail === 'paso vencido')).toBe(true);
  });

  it('la sesión vence tras 30 minutos sin uso o 8 horas en total; logout la borra', async () => {
    const { store, secret } = await withUser();
    const login = async (d: Date) => store.completeLogin((await store.startLogin('ana', 'una clave larga', 'ip', d)).pending, codeAt(secret, d), 'ip', d);
    const a = await login(T0);
    expect(store.session(a.token, plus(T0, 31))).toBeUndefined();
    const t1 = plus(T0, 2);
    const b = await login(t1);
    let t = t1;
    for (let i = 0; i < 20; i++) {
      t = plus(t, 25);
      if (i < 18) expect(store.session(b.token, t)).toBeDefined();
    }
    expect(store.session(b.token, plus(t1, 8 * 60 + 1))).toBeUndefined();
    const t2 = plus(T0, 600);
    const c = await login(t2);
    store.logout(c.token, 'ip', t2);
    expect(store.session(c.token, t2)).toBeUndefined();
  });

  it('reautenticación con TOTP, reset de 2FA y cambio de contraseña cierran sesiones', async () => {
    const { store, secret } = await withUser();
    const s = store.completeLogin((await store.startLogin('ana', 'una clave larga', 'ip', T0)).pending, codeAt(secret, T0), 'ip', T0);
    const t1 = plus(T0, 10);
    expect(PanelStore.recentlyReauthenticated(store.session(s.token, t1)!, t1)).toBe(false);
    expect(store.reauth(s.token, '123456', 'ip', t1)).toBe(false);
    expect(store.reauth(s.token, codeAt(secret, t1), 'ip', t1)).toBe(true);
    expect(PanelStore.recentlyReauthenticated(store.session(s.token, t1)!, t1)).toBe(true);
    const fresh = store.resetTotp('ana');
    expect(fresh.secret).not.toBe(secret);
    expect(store.session(s.token, t1)).toBeUndefined();
    await store.setPassword('ana', 'otra clave larga');
    await expect(store.startLogin('ana', 'una clave larga', 'ip', t1)).rejects.toThrow();
  });

  it('valida usuario, rol y duplicados', async () => {
    const { store } = await withUser();
    await expect(store.addUser('ana', 'lector', 'una clave larga', T0)).rejects.toThrow(/ya existe/);
    await expect(store.addUser('Ana; drop', 'lector', 'una clave larga', T0)).rejects.toThrow(/usuario inválido/);
    await expect(store.addUser('beto', 'root' as 'admin', 'una clave larga', T0)).rejects.toThrow(/rol inválido/);
    expect(() => store.removeUser('nadie')).toThrow(/no existe/);
    store.removeUser('ana');
    expect(store.listUsers()).toEqual([]);
  });
});

describe('regla de sudoers del panel', () => {
  const BIN = '/opt/hangar/current/bin/hangar';

  /** Comandos permitidos por templates/panel/sudoers, como patrones de sudo (* calza con todo). */
  async function sudoersPatterns(): Promise<RegExp[]> {
    const { readFile } = await import('node:fs/promises');
    const text = await readFile(`${REPO_ROOT}/templates/panel/sudoers`, 'utf8');
    const aliases = [...text.matchAll(/Cmnd_Alias \w+ = ((?:.*\\\n)*.*)/g)].map((m) => m[1]!.replace(/\\\n/g, '')).join(',');
    return aliases
      .split(',')
      .map((c) => c.trim())
      .map((c) => new RegExp(`^${c.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`));
  }

  it('cada llamada del panel calza con la regla, y nada más pasa', async () => {
    const calls: string[] = [];
    const runner: HangarRunner = {
      json: async <T,>(args: string[], _a: unknown, input?: string) => {
        calls.push([BIN, ...args, '--json'].join(' '));
        if (input !== undefined) inputs.push(input);
        return [] as T;
      },
      stream: (args: string[]) => {
        calls.push([BIN, ...args].join(' '));
        return { stop: () => undefined, done: Promise.resolve() };
      },
    };
    const inputs: string[] = [];
    const h = new PanelHangar(runner);
    const a = { username: 'ana', ip: '100.64.0.2' };
    await h.system(a);
    await h.status(a);
    await h.status(a, 'tienda');
    await h.show(a, 'tienda', 'prod');
    await h.releases(a, 'clinica', 'qa', 'api');
    await h.deploys(a, 'tienda', 'qa');
    await h.backups(a);
    await h.backups(a, 'tienda');
    await h.audit(a, { app: 'tienda', origin: 'panel', limit: 20 });
    h.logs(a, { app: 'tienda', env: 'prod' }, 200, () => undefined, 'nginx');
    const r = { app: 'clinica', env: 'qa', component: 'api' };
    await h.migrateStatus(a, 'tienda', 'qa');
    await h.rollback(a, r);
    await h.rollback(a, r, '20261213-180000-abc1234');
    await h.restart(a, r);
    await h.pause(a, r);
    await h.resume(a, r);
    await h.promote(a, 'clinica', 'qa', 'prod');
    await h.promote(a, 'clinica', 'qa', 'prod', 'web');
    await h.migrate(a, r);
    await h.dbReset(a, r);
    await h.dbBackup(a, r);
    // nivel 3
    await h.varsList(a, r);
    await h.varsSet(a, r, 'DB_PASSWORD', 's3cr3t $(id) ; x');
    await h.varsUnset(a, r, 'OLD_KEY');
    await h.dbRestore(a, r, 'pre-migrate-20261215-101500.sql.gz');
    await h.dbRestore(a, { app: 'tienda', env: 'prod' }, 'tienda_prod-20261216.sql.gz', 'tienda');
    await h.dbClone(a, 'tienda', 'prod', 'qa');
    await h.backupDelete(a, r, 'daily', '20261216.files.tar.gz');
    await h.backupDelete(a, { app: 'tienda', env: 'prod' }, 'env', '20261216T060000Z-daily.env.age', 'tienda');
    expect(calls.at(-1)).toBe(`${BIN} backup delete tienda@prod env 20261216T060000Z-daily.env.age --confirm tienda --json`);
    await h.releaseDelete(a, r, '20261213-180000-abc1234');
    await h.releaseDelete(a, { app: 'tienda', env: 'prod' }, '20261213-180000-abc1234', 'tienda');
    for (const f of ['../x.sql.gz', '/etc/shadow', '--yes', '.', '..', 'a b']) expect(() => h.backupDelete(a, r, 'daily', f)).toThrow(/respaldo inválido/);
    expect(() => h.backupDelete(a, r, '_system', 'x.sql.gz')).toThrow(/tipo de respaldo inválido/);
    expect(() => h.releaseDelete(a, r, '../../prod')).toThrow(/release inválida/);
    await h.dbClone(a, 'clinica', 'qa', 'prod', 'api', 'clinica');
    const spec = { name: 'tienda', type: 'api' as const, repo: 'org/tienda-api', environments: [{ name: 'prod', domain: 'api.tienda.cl', branch: 'main' }, { name: 'qa', domain: 'qa-api.tienda.cl' }], migrations: 'command' as const, migrationsCommand: 'npm run migrate' };
    await h.previewNewApp(a, spec);
    await h.newApp(a, spec, true);
    await h.newApp(a, { ...spec, type: 'static', migrations: undefined }, false);
    const project = { name: 'shop', type: 'project' as const, repo: 'org/shop-api', webRepo: 'org/shop-web', environments: [{ name: 'prod', domain: 'shop.cl', apiDomain: 'api.shop.cl', branch: 'main' }, { name: 'qa', domain: 'qa.shop.cl' }] };
    await h.newApp(a, project, false);
    expect(calls.at(-1)).toContain('new shop --type project --repo org/shop-api --web-repo org/shop-web --env prod=shop.cl,api.shop.cl:main --env qa=qa.shop.cl --migrations sql --yes');
    await h.previewNewApp(a, { ...project, routing: 'same-domain', environments: [{ name: 'prod', domain: 'shop.cl' }] });
    await h.registryText(a, 'tienda');
    await h.previewEdit(a, 'tienda', 'name: tienda\n');
    await h.saveEdit(a, 'tienda', 'name: tienda\n');
    await h.apply(a, 'tienda', 'qa');
    await h.envAdd(a, 'tienda', 'demo', { from: 'qa', domains: ['demo.tienda.cl'], branch: 'demo', copyData: true }, true);
    await h.envAdd(a, 'clinica', 'demo', { domains: ['api=demo-api.clinica.cl', 'web=demo.clinica.cl'] }, false);
    await h.envRemove(a, 'tienda', 'demo');
    await h.envRemove(a, 'tienda', 'prod', 'tienda');
    await h.removeApp(a, 'tienda');
    await h.updateCheck(a, '1.1.0');
    await h.updateSearch(a);
    await h.updateStart(a, '1.1.0');
    for (const v of ['1.1.0-rc.1', '1.1', 'v1.1.0', '1.1.0 --rollback', '--rollback']) expect(() => h.updateStart(a, v)).toThrow(/versión inválida/);
    await h.secrets(a);
    await h.report(a);
    await h.ciSetup(a, 'tienda');
    await h.ciKeys(a, 'tienda');
    expect(() => h.ciKeys(a, 'tienda --remove')).toThrow(/app inválid/);
    await h.security(a);
    await h.securityCheck(a, 'ssh_keys_only', 'on');
    await h.securitySet(a, 'firewall', 'off');
    expect(() => h.securitySet(a, 'firewall', 'auto')).toThrow(/valor inválido/);
    expect(() => h.securitySet(a, 'firewall --dry-run', 'on')).toThrow(/medida desconocida/);
    expect(() => h.securitySet(a, 'firewall', 'on --check')).toThrow(/valor inválido/);
    await h.secretSet(a, 'github.token', 'ghp_x $(id)');
    await h.secretUnset(a, 'telegram.token');
    expect(calls.some((c) => c.includes('ghp_x'))).toBe(false);
    expect(inputs).toContain('ghp_x $(id)');
    expect(() => h.secretSet(a, 'rclone.conf', 'x')).toThrow(/desconocido/);
    expect(() => h.secretSet(a, 'github.token', 'a\nb')).toThrow(/una sola línea/);
    expect(() => h.secretUnset(a, 'infra-push.key')).toThrow(/desconocido/);
    // El secreto va por stdin, nunca en los argumentos.
    expect(calls.some((c) => c.includes('s3cr3t'))).toBe(false);
    expect(inputs).toContain('s3cr3t $(id) ; x');
    expect(() => h.varsSet(a, r, 'A B', 'x')).toThrow(/variable inválido/);
    expect(() => h.varsSet(a, r, 'A', 'x\ny')).toThrow(/saltos de línea/);
    expect(() => h.dbRestore(a, r, '../../etc/shadow')).toThrow(/respaldo inválido/);
    expect(() => h.newApp(a, { ...spec, repo: 'x; rm' }, false)).toThrow(/repo inválido/);
    expect(() => h.newApp(a, { ...spec, environments: [{ name: 'prod', domain: 'a b' }] }, false)).toThrow(/dominio inválido/);
    expect(() => h.newApp(a, { ...spec, migrationsCommand: 'npm run x && curl evil' }, false)).toThrow(/comando de migraciones/);
    expect(() => h.newApp(a, { ...spec, webRepo: 'org/web' }, false)).toThrow(/solo para proyectos/);
    expect(() => h.newApp(a, { ...project, webRepo: 'org/web;id' }, false)).toThrow(/repo de la web inválido/);
    expect(() => h.newApp(a, { ...project, environments: [{ name: 'prod', domain: 'shop.cl', apiDomain: 'api,shop.cl' }] }, false)).toThrow(/dominio inválido/);
    expect(() => h.newApp(a, { ...project, routing: 'same-domain' }, false)).toThrow(/no tiene dominio propio/);
    expect(() => h.envAdd(a, 'tienda', 'demo', { domains: ['../x'] }, true)).toThrow(/dominio inválido/);
    expect(() => h.rollback(a, r, '../x')).toThrow(/release inválida/);
    expect(() => h.promote(a, 'clinica', 'qa', 'qa')).toThrow(/mismo entorno/);
    const patterns = await sudoersPatterns();
    for (const c of calls) expect(patterns.some((p) => p.test(c)), c).toBe(true);
    for (const bad of [`${BIN} vars set tienda@prod A=1 --json`, `${BIN} vars edit tienda@prod --json`, `${BIN} module enable panel --json`, `${BIN} panel user add x --json`, `${BIN} config push --json`, '/bin/sh -c id', `${BIN} db restore tienda@prod --json`, `${BIN} backup restore --all --yes --json`, `${BIN} backup delete tienda@prod --json`, `${BIN} release delete tienda@prod --json`, `${BIN} edit tienda --json`, `${BIN} new tienda --json`, `${BIN} secret set github.token valor --json`, `${BIN} secret edit x --json`, `${BIN} self-update 1.1.0 --yes --json`, `${BIN} self-update --rollback --json`, `${BIN} ci rotate-keys --yes --json`, `${BIN} ci keys tienda --json`, `${BIN} doctor --alert --json`, `${BIN} security apply --json`, `${BIN} security set firewall off --json`]) {
      expect(patterns.some((p) => p.test(bad)), bad).toBe(false);
    }
  });
});
