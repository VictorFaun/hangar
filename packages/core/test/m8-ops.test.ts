import { mkdir, readFile, utimes, writeFile as fsWrite } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { alertTest, sendAlert } from '../src/alerts';
import { loadConfig } from '../src/config/load';
import type { ServerConfig } from '../src/config/types';
import { backupChecks, certChecks, doctorAlert, formatDoctor, healthChecks, parseDf, parseMeminfo, processChecks, resourceChecks, runDoctor, workflowCheck, type DoctorReport } from '../src/doctor';
import { serverReport } from '../src/report';
import { WORKFLOW_REVISION } from '../src/ci';
import { recordWorkflow } from '../src/workflows';
import { cleanup, logFiles, logs, status } from '../src/ops';
import { updateState } from '../src/state';
import type { MailMessage, Sys } from '../src/sys';
import { fakeNet, testEnv, type TestEnv } from './helpers';

let env: TestEnv;
afterEach(async () => env?.cleanup());

const server = (alerts: string): ServerConfig =>
  ({
    schema_version: 1,
    server: { name: 'vps1', admin_user: 'ubuntu', email: 'a@example.com', timezone: 'UTC' },
    alerts: JSON.parse(alerts),
  }) as ServerConfig;

describe('alertas', () => {
  it('Telegram: token desde secrets, chat_id del server.yml y texto con el servidor', async () => {
    env = await testEnv();
    await env.put('etc/hangar/secrets/telegram.token', '123456:ABC-def\n');
    const sent: { url: string; body: { chat_id: string; text: string } }[] = [];
    const sys: Sys = { ...env.sys, net: fakeNet({ fetch: (async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init.body)) });
      return new Response('{"ok":true}', { status: 200 });
    }) as unknown as typeof fetch }) };
    const r = await sendAlert(sys, server('{"channel":"telegram","telegram":{"chat_id":"42"}}'), { subject: 'disco lleno', lines: ['disco / al 91 %'] });
    expect(r).toEqual([{ channel: 'telegram', ok: true }]);
    expect(sent[0]!.url).toBe('https://api.telegram.org/bot123456:ABC-def/sendMessage');
    expect(sent[0]!.body).toEqual({ chat_id: '42', text: '[hangar vps1] disco lleno\n\ndisco / al 91 %', disable_web_page_preview: true });
  });

  it('email con la contraseña de secrets; un canal caído no impide el otro', async () => {
    env = await testEnv();
    await env.put('etc/hangar/secrets/smtp.password', 'clave-smtp\n');
    const mails: MailMessage[] = [];
    const sys: Sys = { ...env.sys, net: fakeNet({ sendMail: async (m) => void mails.push(m), fetch: (async () => new Response('{"description":"chat not found"}', { status: 400 })) as unknown as typeof fetch }) };
    await env.put('etc/hangar/secrets/telegram.token', '1:x');
    const cfg = server('{"channel":"both","telegram":{"chat_id":"1"},"email":{"to":"yo@example.com","from":"vps@example.com","smtp_host":"smtp.example.com","smtp_user":"vps@example.com"}}');
    const r = await sendAlert(sys, cfg, { subject: 'prueba', lines: ['hola'] });
    expect(r).toEqual([
      { channel: 'telegram', ok: false, error: 'Telegram respondió 400: chat not found' },
      { channel: 'email', ok: true },
    ]);
    expect(mails[0]).toMatchObject({ host: 'smtp.example.com', port: 587, secure: false, user: 'vps@example.com', password: 'clave-smtp', subject: '[hangar vps1] prueba' });
  });

  it('errores claros sin configuración y nada enviado en --dry-run', async () => {
    env = await testEnv();
    await expect(alertTest(env.sys, server('{"channel":"none"}'))).rejects.toThrow(/channel es none/);
    const r = await sendAlert(env.sys, server('{"channel":"telegram","telegram":{"chat_id":"1"}}'), { subject: 'x', lines: [] });
    expect(r[0]!.error).toMatch(/falta el token/);
    let called = false;
    const dry = { ...env.sys, dryRun: true, net: fakeNet({ fetch: (async () => ((called = true), new Response(''))) as unknown as typeof fetch }) };
    expect(await sendAlert(dry, server('{"channel":"telegram","telegram":{"chat_id":"1"}}'), { subject: 'x', lines: [] })).toEqual([{ channel: 'telegram', ok: true }]);
    expect(called).toBe(false);
  });
});

const SERVER_YML = `schema_version: 1
server:
  name: vps1
  admin_user: ubuntu
  email: a@example.com
  timezone: UTC
certs:
  mode: letsencrypt
dns:
  check: false
alerts:
  channel: telegram
  telegram:
    chat_id: "1"
`;
const API = `name: api-tienda
type: api
environments:
  prod:
    domain: api.tienda.cl
    database: tienda
  qa:
    domain: qa-api.tienda.cl
    database: tienda_qa
`;

async function setup(): Promise<TestEnv> {
  const t = await testEnv();
  await t.put('etc/hangar/server.yml', SERVER_YML);
  await t.put('etc/hangar/apps/api-tienda.yml', API);
  await updateState(t.sys, (s) => {
    s.units['api-tienda-prod'] = { port: 3001, current: '20261201-120000-abc1234', database: 'tienda', created_at: '2026-11-01T00:00:00Z', last_deploy: { release: '20261201-120000-abc1234', at: '2026-12-01T12:00:00Z', result: 'ok', origin: 'ci', actor: 'x' } };
    s.units['api-tienda-qa'] = { port: 3002, paused: true, current: '20261201-120000-abc1234' };
  });
  return t;
}

const pm2 = (procs: { name: string; status: string; restarts: number }[]) =>
  JSON.stringify(procs.map((p) => ({ name: p.name, pid: 1, monit: { cpu: 3, memory: 50 * 1048576 }, pm2_env: { status: p.status, restart_time: p.restarts } })));

describe('doctor', () => {
  it('df y meminfo', () => {
    expect(parseDf('Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 100 85 15 85% /\n/dev/sdb1 100 10 90 10% /srv\n')).toEqual([
      { mount: '/', percent: 85 },
      { mount: '/srv', percent: 10 },
    ]);
    expect(parseMeminfo('MemTotal:  1000 kB\nMemFree: 10 kB\nMemAvailable:   50 kB\n')).toEqual({ total: 1000, available: 50 });
  });

  it('disco y RAM sobre el límite son errores', async () => {
    env = await setup();
    env.runner.on('df', { stdout: 'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 100 85 15 85% /\n/dev/sda1 100 85 15 85% /\n' });
    await env.put('proc/meminfo', 'MemTotal: 1000 kB\nMemAvailable: 50 kB\n');
    const r = await resourceChecks(env.sys, { memory: {} });
    expect(r.map((c) => [c.id, c.level, c.message])).toEqual([
      ['disk', 'error', 'disco / al 85 %'],
      ['ram', 'error', 'RAM al 95 %'],
    ]);
  });

  it('procesos caídos y reinicios repetidos (los en pausa no cuentan)', async () => {
    env = await setup();
    const model = await loadConfig(env.sys.paths);
    await env.put('home/hangar-apps/.nvm/versions/node/v24.11.0/bin/pm2', '');
    await env.put('home/hangar-apps/.nvm/alias/default', '24\n');
    env.runner.on((c) => c.args.includes('jlist'), { stdout: pm2([{ name: 'api-tienda-prod', status: 'online', restarts: 2 }]) });
    const memory = {};
    expect((await processChecks(env.sys, { model, memory })).map((c) => c.level)).toEqual(['ok']);
    env.runner.on((c) => c.args.includes('jlist'), { stdout: pm2([{ name: 'api-tienda-prod', status: 'errored', restarts: 6 }]) });
    const r = await processChecks(env.sys, { model, memory });
    expect(r.map((c) => c.id)).toEqual(['proc-api-tienda-prod', 'restarts-api-tienda-prod']);
    expect(r[1]!.message).toContain('se reinició 4 veces');
  });

  it('healthcheck de las APIs: un error conocido trae la ayuda (los entornos en pausa no cuentan)', async () => {
    env = await setup();
    const model = await loadConfig(env.sys.paths);
    const asked: string[] = [];
    const answer = { status: 200, body: 'ok' };
    const sys: Sys = {
      ...env.sys,
      net: fakeNet({ fetch: (async (url: string) => (asked.push(url), new Response(answer.body, { status: answer.status }))) as typeof fetch }),
    };
    expect((await healthChecks(sys, { model, memory: {} })).map((c) => [c.id, c.level])).toEqual([['health', 'ok']]);
    expect(asked).toEqual(['http://127.0.0.1:3001/health']);

    answer.status = 500;
    answer.body = JSON.stringify({ error: "Server requested authentication using caching_sha2_password, which needs the server's RSA public key." });
    const failed = await healthChecks(sys, { model, memory: {} });
    expect(failed.map((c) => [c.id, c.level])).toEqual([['health-api-tienda-prod', 'error']]);
    expect(failed[0]!.message).toContain('respondió 500: la app no se puede autenticar en MySQL 8');
    expect(failed[0]!.message).toContain('allowPublicKeyRetrieval: true');

    // Responde, pero el log de errores reciente muestra el problema: aviso.
    answer.status = 200;
    const log = path.join(env.root, 'srv/hangar/apps/api-tienda/prod/shared/logs/error.log');
    await mkdir(path.dirname(log), { recursive: true });
    await fsWrite(log, 'Error: Public Key Retrieval is not allowed\n');
    await utimes(log, env.sys.now(), env.sys.now());
    expect((await healthChecks(sys, { model, memory: {} })).map((c) => [c.id, c.level])).toEqual([['applog-api-tienda-prod', 'warning']]);
    // Un log viejo ya no se considera.
    const old = new Date(env.sys.now().getTime() - 3 * 86_400_000);
    await utimes(log, old, old);
    expect((await healthChecks(sys, { model, memory: {} })).map((c) => c.id)).toEqual(['health']);
  });

  it('certificados por vencer y backups atrasados', async () => {
    env = await setup();
    const model = await loadConfig(env.sys.paths);
    await env.put('etc/letsencrypt/live/hangar-api-tienda-prod/fullchain.pem', 'PEM');
    await env.put('etc/letsencrypt/live/hangar-api-tienda-qa/fullchain.pem', 'PEM');
    env.runner.on((c) => c.args.includes('-enddate') && c.args.some((a) => a.includes('tienda-prod')), { stdout: 'notAfter=Dec 18 00:00:00 2026 GMT\n' });
    env.runner.on((c) => c.args.includes('-enddate') && c.args.some((a) => a.includes('tienda-qa')), { stdout: 'notAfter=Mar  1 00:00:00 2027 GMT\n' });
    const certs = await certChecks(env.sys, { model, memory: {} });
    expect(certs.map((c) => [c.id, c.level])).toEqual([['cert-api-tienda-prod', 'error']]);

    const b = await backupChecks(env.sys, { model, memory: {} });
    expect(b.map((c) => c.id)).toEqual(['backup-api-tienda-prod']);
    await env.put('var/lib/hangar/backups.json', JSON.stringify({ last_run: '2026-12-13T03:00:00Z', ok: false, errors: ['api-tienda@prod: mysqldump falló'], units: { 'api-tienda-prod': { at: '2026-12-13T03:00:00Z', file: 'x' } } }));
    expect((await backupChecks(env.sys, { model, memory: {} })).map((c) => [c.id, c.message])).toEqual([['backups', 'el último backup falló: api-tienda@prod: mysqldump falló']]);
  });

  it('--alert: avisa problemas nuevos, no repite cada hora, recuerda cada día y avisa al resolverse', async () => {
    env = await setup();
    await env.put('etc/hangar/secrets/telegram.token', '1:abc');
    const texts: string[] = [];
    let now = new Date('2026-12-13T18:00:00Z');
    const sys: Sys = { ...env.sys, now: () => now, net: fakeNet({ fetch: (async (_u: string, init: RequestInit) => (texts.push(JSON.parse(String(init.body)).text), new Response('{}'))) as unknown as typeof fetch }) };
    const cfg = (await loadConfig(env.sys.paths)).server;
    const bad: DoctorReport = { ok: false, checks: [{ id: 'disk', level: 'error', message: 'disco / al 91 %' }] };
    const good: DoctorReport = { ok: true, checks: [{ id: 'disk', level: 'ok', message: 'ok' }] };
    expect(await doctorAlert(sys, cfg, bad)).toMatchObject({ sent: true, reason: 'problemas nuevos' });
    now = new Date('2026-12-13T19:00:00Z');
    expect(await doctorAlert(sys, cfg, { ...bad, checks: [{ id: 'disk', level: 'error', message: 'disco / al 92 %' }] })).toMatchObject({ sent: false, reason: 'ya se avisó' });
    now = new Date('2026-12-14T19:30:00Z');
    expect(await doctorAlert(sys, cfg, bad)).toMatchObject({ sent: true, reason: 'recordatorio diario' });
    expect(await doctorAlert(sys, cfg, good)).toMatchObject({ sent: true, reason: 'resuelto' });
    expect(await doctorAlert(sys, cfg, good)).toMatchObject({ sent: false, reason: 'sin problemas' });
    expect(texts).toHaveLength(3);
    expect(texts[0]).toContain('✗ disco / al 91 %');
    expect(texts[2]).toContain('todo en orden de nuevo');
  });

  it('avisa los workflows antiguos de apps que existen (D-107)', async () => {
    env = await setup();
    const model = await loadConfig(env.sys.paths);
    expect(await workflowCheck(env.sys, { model, memory: {} })).toEqual([]);
    await recordWorkflow(env.sys, ['api-tienda@prod', 'borrada@qa'], { revision: 1, repo: 'usuario/api-tienda' });
    expect((await workflowCheck(env.sys, { model, memory: {} })).map((c) => [c.level, c.message])).toEqual([
      ['warning', 'api-tienda despliega con un workflow antiguo: corre hangar ci setup api-tienda y reemplaza el archivo en su repo'],
    ]);
    await recordWorkflow(env.sys, ['api-tienda@prod'], { revision: WORKFLOW_REVISION, repo: 'usuario/api-tienda' });
    expect(await workflowCheck(env.sys, { model, memory: {} })).toEqual([]);
  });

  it('runDoctor guarda la memoria entre ejecuciones; los reinicios vistos, solo con baseline (cron)', async () => {
    env = await setup();
    const check = async (_s: Sys, ctx: { memory: { restarts?: Record<string, number>; version_check?: { at: string } } }) => ((ctx.memory.restarts = { x: 1 }), (ctx.memory.version_check = { at: 'hoy' }), []);
    await runDoctor(env.sys, [check], { baseline: true });
    expect(JSON.parse(await readFile(env.sys.paths.doctorStateFile, 'utf8'))).toEqual({ restarts: { x: 1 }, version_check: { at: 'hoy' } });
    // Una consulta a mano o desde el panel no mueve la base que usa la alerta de cron.
    await runDoctor(env.sys, [async (_s, ctx) => ((ctx.memory.restarts = { x: 9 }), [])]);
    expect(JSON.parse(await readFile(env.sys.paths.doctorStateFile, 'utf8'))).toEqual({ restarts: { x: 1 }, version_check: { at: 'hoy' } });
    await fsWrite(env.sys.paths.doctorStateFile, '{}');
    await runDoctor(env.sys, [async (_s, ctx) => ((ctx.memory.restarts = { x: 9 }), [])]);
    expect(JSON.parse(await readFile(env.sys.paths.doctorStateFile, 'utf8'))).toEqual({});
  });

  it('report: doctor, apps, backups y errores recientes en un texto sin secretos', async () => {
    env = await setup();
    await env.put('etc/hangar/secrets/telegram.token', '123456:TOKEN-SECRETO');
    await recordWorkflow(env.sys, ['api-tienda@prod'], { revision: 1, repo: 'usuario/api-tienda' });
    const now = env.sys.now().getTime();
    const entry = (days: number, result: string, extra: object = {}) => JSON.stringify({ ts: new Date(now - days * 86_400_000).toISOString(), origin: 'ci', user: 'github:standard', command: 'deploy', args: { ref: 'api-tienda@qa' }, result, ...extra });
    await env.put('var/lib/hangar/audit.log', [entry(10, 'error', { error: 'viejo' }), entry(1, 'ok'), entry(0.5, 'reverted', { error: 'el healthcheck falló' })].join('\n') + '\n');
    const r = await serverReport(env.sys);
    expect(r.server).toBe('vps1');
    expect(r.apps.map((a) => [a.name, a.own_keys, a.github?.revision, a.envs.length])).toEqual([['api-tienda', false, 1, 2]]);
    expect(r.recent_errors.map((e) => e.error)).toEqual(['el healthcheck falló']);
    expect(r.counts.errors + r.counts.warnings + r.counts.ok).toBe(r.doctor.checks.length);
    expect(r.summary).toBe(formatDoctor(r.doctor));
    expect(r.text).toContain('Informe de hangar · vps1');
    expect(r.text).toContain('== Apps (1) ==');
    expect(r.text).toContain('api-tienda · sin repo · sin llaves propias · último deploy desde GitHub');
    expect(r.text).toContain('(workflow antiguo, revisión 1)');
    expect(r.text).toContain('api-tienda@qa: en pausa · qa-api.tienda.cl · puerto 3002');
    expect(r.text).toContain('deploy api-tienda@qa (ci, github:standard): revertido: el healthcheck falló');
    expect(r.text).not.toContain('viejo');
    expect(r.text).not.toContain('TOKEN-SECRETO');
    // Los problemas van primero.
    const lines = r.text.split('\n');
    const head = lines.findIndex((l) => l.startsWith('== Revisión'));
    const marks = lines.slice(head + 1, head + 1 + r.doctor.checks.length).map((l) => l[0]);
    expect(marks).toEqual([...marks].sort((a, b) => '✗!✓'.indexOf(a!) - '✗!✓'.indexOf(b!)));
  });
});

describe('status, logs y cleanup', () => {
  it('status: una fila por entorno con estado, puerto y release', async () => {
    env = await setup();
    const rows = await status(env.sys, await loadConfig(env.sys.paths));
    expect(rows.map((r) => [r.ref, r.state, r.port, r.release])).toEqual([
      ['api-tienda@prod', 'sin proceso', 3001, '20261201-120000-abc1234'],
      ['api-tienda@qa', 'en pausa', 3002, '20261201-120000-abc1234'],
    ]);
    expect(rows[0]!.last_result).toBe('ok');
  });

  it('logs: tail de los archivos que existen, con -F al seguir', async () => {
    env = await setup();
    const model = await loadConfig(env.sys.paths);
    const u = model.apps.get('api-tienda')!.units.find((x) => x.env === 'prod')!;
    const files = logFiles(env.sys, u);
    expect(files.map((f) => f.kind)).toEqual(['app', 'app-error', 'nginx', 'nginx-error']);
    for (const f of files.slice(0, 3)) {
      await mkdir(path.dirname(f.file), { recursive: true });
      await fsWrite(f.file, 'linea\n');
    }
    env.runner.on('tail', { stdout: 'linea\n' });
    const r = await logs(env.sys, model, { app: 'api-tienda', env: 'prod' }, { lines: 20 });
    expect(r.files).toHaveLength(3);
    expect(env.runner.commands().at(-1)).toBe(`tail -n 20 -- ${files.slice(0, 3).map((f) => f.file).join(' ')}`);
    await logs(env.sys, model, { app: 'api-tienda', env: 'prod' }, { follow: true, only: 'nginx' });
    expect(env.runner.calls.at(-1)!.args).toEqual(['-n', '100', '-F', '--', files[2]!.file]);
    expect(env.runner.calls.at(-1)!.opts.stdio).toBe('inherit');
    await expect(logs(env.sys, model, { app: 'api-tienda', env: 'prod' }, { lines: 0 })).rejects.toThrow(/--lines/);
  });

  it('cleanup: borra temporales de más de 24 horas', async () => {
    env = await setup();
    const old = await env.put('var/lib/hangar/tmp/upload-viejo.tar.gz', 'x');
    await env.put('var/lib/hangar/tmp/upload-nuevo.tar.gz', 'x');
    const t = new Date('2026-12-12T00:00:00Z');
    await utimes(old, t, t);
    const r = await cleanup(env.sys, await loadConfig(env.sys.paths));
    expect(r.tmp).toEqual(['upload-viejo.tar.gz']);
  });
});
