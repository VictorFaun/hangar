/**
 * panel-api (plan 2.1 y 2.3): HTTP sobre la librería de hangar. Solo parsea, autentica y
 * autoriza; la lógica está en @hangar/core y las acciones van a `hangar` por sudo.
 */
import { readFile, stat } from 'node:fs/promises';
import { BlockList, isIP } from 'node:net';
import path from 'node:path';
import cookie from '@fastify/cookie';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import QRCode from 'qrcode';
import {
  HangarCallError,
  HangarError,
  addPanelUser,
  listPanelUsers,
  removePanelUser,
  resetPanelUserTotp,
  setPanelUserPassword,
  setPanelUserRole,
  type NewTotp,
  assertBackupFile,
  assertBackupName,
  assertRelease,
  type CiConfigInput,
  assertEnvKey,
  assertServerSecret,
  LOOPBACK_NETWORKS,
  newAppArgs,
  type PanelAccessMode,
  TAILSCALE_NETWORKS,
  type NewAppInput,
  PANEL_LIMITS,
  PanelStore,
  panelRef,
  roleAllows,
  type PanelActor,
  type PanelHangar,
  type PanelRole,
  type Session,
  type StatusRow,
} from '@hangar/core';

declare module 'fastify' {
  interface FastifyRequest {
    session?: Session;
    sessionToken?: string;
  }
  interface FastifyContextConfig {
    /** Rol mínimo de la ruta (por defecto lector). */
    role?: PanelRole;
    /** Ruta sin sesión (login). */
    public?: boolean;
  }
}

export interface PanelAppOptions {
  store: PanelStore;
  hangar: PanelHangar;
  now?: () => Date;
  /** false solo en desarrollo por http://localhost. */
  secureCookies?: boolean;
  /** Solo en desarrollo: carpeta de panel-web compilado (en el servidor la sirve Nginx). */
  webDir?: string;
  /** IP del proxy de confianza (Nginx en el mismo servidor). */
  trustProxy?: string | boolean;
  /** Redes desde las que se acepta el panel (CIDR). Por defecto, Tailscale y el propio servidor. */
  networks?: string[];
  /** Modo de acceso (D-098): solo cambia el mensaje de rechazo. */
  access?: PanelAccessMode;
  logger?: boolean;
}

/** Tailscale (CGNAT 100.64.0.0/10 y fd7a:115c:a1e0::/48) y loopback. Nginx ya filtra lo mismo. */
export const PANEL_NETWORKS = [...TAILSCALE_NETWORKS, ...LOOPBACK_NETWORKS];

/** Comprueba si una IP está en alguna de las redes. Una IP inválida nunca está. */
export function networkFilter(cidrs: string[]): (ip: string) => boolean {
  const list = new BlockList();
  for (const c of cidrs) {
    const [addr, bits] = c.split('/') as [string, string | undefined];
    const type = isIP(addr) === 6 ? 'ipv6' : 'ipv4';
    list.addSubnet(addr, Number(bits ?? (type === 'ipv6' ? 128 : 32)), type);
  }
  return (ip) => {
    const plain = ip.startsWith('::ffff:') && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip;
    const v = isIP(plain);
    return v !== 0 && list.check(plain, v === 6 ? 'ipv6' : 'ipv4');
  };
}

/** Rechazos que se anotan como eventos de acceso (P5), como máximo por IP y minuto. */
const DENIAL_STATUSES = new Set([400, 401, 403, 404, 405, 413, 415, 429]);
const MAX_DENIALS_PER_MINUTE = 30;

/** Límite de intentos de login por IP, además del bloqueo por usuario. */
const LOGIN_WINDOW_MS = 5 * 60_000;
const LOGIN_MAX_PER_IP = 20;
/** Logs en vivo abiertos a la vez por sesión. */
const MAX_STREAMS = 4;

export interface AppGroup {
  name: string;
  /** Proyecto (varios componentes) o app sola. */
  project: boolean;
  envs: { env: string; units: StatusRow[] }[];
}

/** Agrupa las filas de `hangar status` por app y entorno. */
export function groupStatus(rows: StatusRow[]): AppGroup[] {
  const apps = new Map<string, AppGroup>();
  for (const r of rows) {
    const m = /^([a-z][a-z0-9-]*)(?:\/([a-z][a-z0-9]*))?@([a-z][a-z0-9-]*)$/.exec(r.ref);
    if (!m) continue;
    const [, name, component, env] = m as unknown as [string, string, string | undefined, string];
    const g = apps.get(name) ?? { name, project: false, envs: [] };
    if (component) g.project = true;
    let e = g.envs.find((x) => x.env === env);
    if (!e) g.envs.push((e = { env, units: [] }));
    e.units.push(r);
    apps.set(name, g);
  }
  const order = (env: string) => ({ prod: 0, qa: 1, demo: 2, dev: 3 })[env] ?? 9;
  for (const g of apps.values()) g.envs.sort((a, b) => order(a.env) - order(b.env) || a.env.localeCompare(b.env));
  return [...apps.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

/** Cabeceras de seguridad para todo lo que responde el panel. */
export const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

export async function buildPanelApp(opts: PanelAppOptions): Promise<FastifyInstance> {
  const now = opts.now ?? (() => new Date());
  const secure = opts.secureCookies ?? true;
  const SESSION = secure ? '__Host-hangar_session' : 'hangar_session';
  const PENDING = secure ? '__Host-hangar_pending' : 'hangar_pending';
  const cookieBase = { httpOnly: true, secure, sameSite: 'strict' as const, path: '/' };
  const loginHits = new Map<string, number[]>();
  const streams = new Map<string, number>();
  const allowed = networkFilter(opts.networks ?? PANEL_NETWORKS);
  const denials = new Map<string, { minute: number; count: number }>();

  /** Anota un intento rechazado, sin inundar la base si alguien insiste. */
  const recordDenial = (req: FastifyRequest, status: number, reason: string): void => {
    const minute = Math.floor(now().getTime() / 60_000);
    const d = denials.get(req.ip);
    const entry = d && d.minute === minute ? d : { minute, count: 0 };
    entry.count++;
    denials.set(req.ip, entry);
    if (denials.size > 10_000) denials.clear();
    if (entry.count > MAX_DENIALS_PER_MINUTE) return;
    const where = (req.url.split('?')[0] ?? '').replace(/[^\x20-\x7e]/g, '?').slice(0, 160);
    opts.store.event(now(), req.session?.username ?? 'anonimo', req.ip, status === 401 ? (req.cookies[SESSION] ? 'sesion-vencida' : 'sin-sesion') : 'rechazado', `${status} ${req.method} ${where}: ${reason}`.slice(0, 300));
  };

  const app = Fastify({ logger: opts.logger ?? false, trustProxy: opts.trustProxy ?? '127.0.0.1',
    bodyLimit: 64 * 1024,
    // Un campo de más o de otro tipo es un error, no algo que se borre o se convierta en silencio.
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false } },
  });
  await app.register(cookie);
  // Solo JSON: un formulario o texto plano de otro sitio ni se lee (415).
  app.removeContentTypeParser('text/plain');

  const actor = (req: FastifyRequest): PanelActor => ({ username: req.session?.username ?? 'anonimo', ip: req.ip });

  // Segunda barrera de red, detrás del allow/deny de Nginx: fuera de Tailscale (o de las IP
  // permitidas en modo ip) no hay panel.
  app.addHook('onRequest', async (req, reply) => {
    if (allowed(req.ip)) return;
    opts.store.event(now(), 'anonimo', req.ip.slice(0, 64), 'fuera-de-red', `${req.method} ${(req.url.split('?')[0] ?? '').slice(0, 160)}`);
    return reply.code(403).send({ error: opts.access === 'ip' ? 'el panel no responde desde esta IP' : 'el panel solo responde por Tailscale' });
  });

  app.addHook('onSend', async (req, reply, payload) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) reply.header(k, v);
    if (req.url.startsWith('/api/')) {
      reply.header('cache-control', 'no-store');
      const status = reply.statusCode;
      // El login anota sus propios fallos; /me sin cookie es la app comprobando si hay sesión.
      const own = req.url.startsWith('/api/auth/login') || req.url.startsWith('/api/auth/totp') || req.url.startsWith('/api/auth/reauth');
      const probe = req.url === '/api/auth/me' && status === 401 && !req.cookies[SESSION];
      if (DENIAL_STATUSES.has(status) && allowed(req.ip) && !probe && !(own && status === 401)) {
        let reason = '';
        try {
          reason = String((JSON.parse(String(payload)) as { error?: unknown }).error ?? '');
        } catch {
          /* sin cuerpo JSON */
        }
        recordDenial(req, status, reason);
      }
    }
    return payload;
  });

  // Sesión, CSRF y rol antes de leer el cuerpo: quien no puede actuar no llega ni a la validación.
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/')) return;
    const config = req.routeOptions.config;
    // Peticiones que cambian algo: solo del mismo sitio (además de SameSite=Strict y CSRF).
    const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    const site = req.headers['sec-fetch-site'];
    if (unsafe && site !== undefined && site !== 'same-origin') return reply.code(403).send({ error: 'petición de otro sitio rechazada' });
    if (config.public) return;
    const token = req.cookies[SESSION];
    const session = opts.store.session(token, now());
    if (!session) return reply.code(401).send({ error: token ? 'tu sesión venció: vuelve a ingresar' : 'no has iniciado sesión' });
    req.session = session;
    req.sessionToken = token;
    if (unsafe && !PanelStore.csrfMatches(session, req.headers['x-csrf-token'] as string | undefined)) {
      return reply.code(403).send({ error: 'falta el token CSRF o no es válido: recarga la página' });
    }
    if (!roleAllows(session.role, config.role ?? 'lector')) return reply.code(403).send({ error: `necesitas el rol ${config.role}` });
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HangarCallError) return reply.code(err.httpStatus).send({ error: err.message });
    if (err instanceof HangarError) {
      const status = ({ 2: 400, 3: 404, 4: 403, 5: 409 } as Record<number, number>)[err.exitCode] ?? 500;
      return reply.code(status).send({ error: err.message });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) return reply.code(status).send({ error: 'petición inválida' });
    req.log.error(err);
    return reply.code(500).send({ error: 'error interno del panel' });
  });

  // -------------------------------------------------------------------------- autenticación

  const loginLimited = (ip: string): boolean => {
    const t = now().getTime();
    const hits = (loginHits.get(ip) ?? []).filter((x) => t - x < LOGIN_WINDOW_MS);
    hits.push(t);
    loginHits.set(ip, hits);
    return hits.length > LOGIN_MAX_PER_IP;
  };

  const loginBody = {
    type: 'object',
    required: ['username', 'password'],
    additionalProperties: false,
    properties: { username: { type: 'string', maxLength: 64 }, password: { type: 'string', maxLength: 256 } },
  } as const;

  app.post<{ Body: { username: string; password: string } }>('/api/auth/login', { config: { public: true }, schema: { body: loginBody } }, async (req, reply) => {
    if (loginLimited(req.ip)) return reply.code(429).send({ error: 'demasiados intentos desde esta IP: espera unos minutos' });
    try {
      const { pending } = await opts.store.startLogin(req.body.username, req.body.password, req.ip, now());
      reply.setCookie(PENDING, pending, { ...cookieBase, maxAge: 300 });
      return { next: 'totp' };
    } catch (e) {
      return reply.code(401).send({ error: (e as Error).message });
    }
  });

  app.post<{ Body: { code: string } }>(
    '/api/auth/totp',
    { config: { public: true }, schema: { body: { type: 'object', required: ['code'], additionalProperties: false, properties: { code: { type: 'string', maxLength: 8 } } } } },
    async (req, reply) => {
      if (loginLimited(req.ip)) return reply.code(429).send({ error: 'demasiados intentos desde esta IP: espera unos minutos' });
      const pending = req.cookies[PENDING];
      reply.clearCookie(PENDING, cookieBase);
      if (!pending) return reply.code(401).send({ error: 'el paso anterior venció: vuelve a ingresar' });
      try {
        const s = opts.store.completeLogin(pending, req.body.code.trim(), req.ip, now());
        reply.setCookie(SESSION, s.token, cookieBase);
        return { username: s.session.username, role: s.session.role, csrf: s.csrf };
      } catch (e) {
        return reply.code(401).send({ error: (e as Error).message });
      }
    },
  );

  app.get('/api/auth/me', async (req) => ({ username: req.session!.username, role: req.session!.role, csrf: req.session!.csrf }));

  app.post('/api/auth/logout', async (req, reply) => {
    opts.store.logout(req.sessionToken, req.ip, now());
    reply.clearCookie(SESSION, cookieBase);
    return { ok: true };
  });

  // -------------------------------------------------------------------------- lectura (nivel 1)

  type EnvParams = { app: string; env: string; component?: string };

  app.get('/api/system', async (req) => opts.hangar.system(actor(req)));
  // Informe del servidor (D-111): lo ve cualquier rol; no trae secretos.
  app.get('/api/report', async (req) => opts.hangar.report(actor(req)));

  app.get('/api/apps', async (req) => groupStatus(await opts.hangar.status(actor(req))));

  app.get<{ Params: { app: string } }>('/api/apps/:app', async (req, reply) => {
    const groups = groupStatus(await opts.hangar.status(actor(req), req.params.app));
    if (groups.length === 0) return reply.code(404).send({ error: `no existe ${req.params.app}` });
    return groups[0];
  });

  const envDetail = async (req: FastifyRequest<{ Params: EnvParams }>) => {
    const { app: a, env, component } = req.params;
    const ref = panelRef(a, env, component); // valida antes de llamar a hangar
    const who = actor(req);
    const [rows, releases, deploys, config] = await Promise.all([
      opts.hangar.status(who, a),
      opts.hangar.releases(who, a, env, component),
      opts.hangar.deploys(who, a, env, component),
      opts.hangar.show(who, a, env, component),
    ]);
    return { ref, status: rows.find((r) => r.ref === ref), releases, deploys: deploys.deploys, config };
  };
  app.get<{ Params: EnvParams }>('/api/apps/:app/:env', envDetail);
  app.get<{ Params: EnvParams }>('/api/apps/:app/:env/:component', envDetail);

  const deploys = async (req: FastifyRequest<{ Params: EnvParams }>) => opts.hangar.deploys(actor(req), req.params.app, req.params.env, req.params.component);
  app.get<{ Params: EnvParams }>('/api/apps/:app/:env/deploys', deploys);
  app.get<{ Params: EnvParams }>('/api/apps/:app/:env/:component/deploys', deploys);

  /** Logs en vivo por Server-Sent Events. */
  const logs = async (req: FastifyRequest<{ Params: EnvParams; Querystring: { lines?: string; filter?: string } }>, reply: FastifyReply) => {
    const key = req.session!.username;
    if ((streams.get(key) ?? 0) >= MAX_STREAMS) return reply.code(429).send({ error: 'demasiados logs abiertos: cierra alguno' });
    const filter = req.query.filter === 'app' || req.query.filter === 'nginx' ? req.query.filter : undefined;
    const lines = Number(req.query.lines ?? 200);
    const ref = { app: req.params.app, env: req.params.env, ...(req.params.component ? { component: req.params.component } : {}) };
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no', ...SECURITY_HEADERS });
    streams.set(key, (streams.get(key) ?? 0) + 1);
    let closed = false;
    const send = (event: string, data: unknown) => {
      if (!closed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    let stream: ReturnType<PanelHangar['logs']> | undefined;
    try {
      stream = opts.hangar.logs(actor(req), ref, Number.isFinite(lines) ? lines : 200, (line) => send('line', line), filter);
    } catch (e) {
      send('failure', (e as Error).message);
      res.end();
      streams.set(key, Math.max(0, (streams.get(key) ?? 1) - 1));
      return;
    }
    const ping = setInterval(() => {
      if (!closed) res.write(': ping\n\n');
    }, 25_000);
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(ping);
      stream?.stop();
      streams.set(key, Math.max(0, (streams.get(key) ?? 1) - 1));
    };
    req.raw.on('close', close);
    void stream.done.then(() => {
      send('end', 'el proceso de logs terminó');
      close();
      res.end();
    });
  };
  app.get('/api/apps/:app/:env/logs', logs);
  app.get('/api/apps/:app/:env/:component/logs', logs);

  const migrations = async (req: FastifyRequest<{ Params: EnvParams }>) => opts.hangar.migrateStatus(actor(req), req.params.app, req.params.env, req.params.component);
  app.get<{ Params: EnvParams }>('/api/apps/:app/:env/migrations', migrations);
  app.get<{ Params: EnvParams }>('/api/apps/:app/:env/:component/migrations', migrations);

  // -------------------------------------------------------------------------- nivel 2 (operador)

  /** Confirma el código TOTP para las acciones sensibles de los próximos minutos. */
  app.post<{ Body: { code: string } }>(
    '/api/auth/reauth',
    { schema: { body: { type: 'object', required: ['code'], additionalProperties: false, properties: { code: { type: 'string', maxLength: 8 } } } } },
    async (req, reply) => {
      if (!opts.store.reauth(req.sessionToken!, req.body.code.trim(), req.ip, now())) return reply.code(401).send({ error: 'código incorrecto o ya usado' });
      return { ok: true, minutes: PANEL_LIMITS.reauthMinutes };
    },
  );

  /** ¿Algún entorno del destino es protegido? (show devuelve uno o, en un proyecto, varios). */
  const isProtected = async (req: FastifyRequest, app: string, env: string, component?: string): Promise<boolean> => {
    const shown = (await opts.hangar.show(actor(req), app, env, component)) as unknown;
    const list = (Array.isArray(shown) ? shown : [shown]) as { protected?: boolean }[];
    return list.some((u) => u?.protected === true);
  };

  const needsReauth = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (PanelStore.recentlyReauthenticated(req.session!, now())) return false;
    void reply.code(428).send({ error: 'confirma con tu código TOTP para seguir', reauth: true });
    return true;
  };

  const operator = { config: { role: 'operador' as const } };
  const refOf = (p: EnvParams) => ({ app: p.app, env: p.env, ...(p.component ? { component: p.component } : {}) });
  type Action = (who: PanelActor, ref: ReturnType<typeof refOf>) => Promise<unknown>;
  const simple: [string, Action][] = [
    ['restart', (w, r) => opts.hangar.restart(w, r)],
    ['pause', (w, r) => opts.hangar.pause(w, r)],
    ['resume', (w, r) => opts.hangar.resume(w, r)],
    ['migrate', (w, r) => opts.hangar.migrate(w, r)],
  ];
  for (const [verb, fn] of simple) {
    const h = async (req: FastifyRequest<{ Params: EnvParams }>) => ({ ok: true, result: await fn(actor(req), refOf(req.params)) });
    app.post<{ Params: EnvParams }>(`/api/apps/:app/:env/${verb}`, operator, h);
    app.post<{ Params: EnvParams }>(`/api/apps/:app/:env/:component/${verb}`, operator, h);
  }

  const rollbackBody = { type: 'object', additionalProperties: false, properties: { release: { type: 'string', maxLength: 40 } } } as const;
  const rollbackH = async (req: FastifyRequest<{ Params: EnvParams; Body: { release?: string } | undefined }>) => ({
    ok: true,
    result: await opts.hangar.rollback(actor(req), refOf(req.params), req.body?.release || undefined),
  });
  app.post<{ Params: EnvParams; Body: { release?: string } | undefined }>('/api/apps/:app/:env/rollback', { ...operator, schema: { body: rollbackBody } }, rollbackH);
  app.post<{ Params: EnvParams; Body: { release?: string } | undefined }>('/api/apps/:app/:env/:component/rollback', { ...operator, schema: { body: rollbackBody } }, rollbackH);

  const resetH = async (req: FastifyRequest<{ Params: EnvParams }>, reply: FastifyReply) => {
    const { app: a, env, component } = req.params;
    panelRef(a, env, component);
    if (await isProtected(req, a, env, component)) return reply.code(403).send({ error: `${env} es un entorno protegido: el panel no reinicia su base` });
    return { ok: true, result: await opts.hangar.dbReset(actor(req), refOf(req.params)) };
  };
  app.post<{ Params: EnvParams }>('/api/apps/:app/:env/db/reset', operator, resetH);
  app.post<{ Params: EnvParams }>('/api/apps/:app/:env/:component/db/reset', operator, resetH);

  const backupH = async (req: FastifyRequest<{ Params: EnvParams }>) => ({ ok: true, result: await opts.hangar.dbBackup(actor(req), refOf(req.params)) });
  app.post<{ Params: EnvParams }>('/api/backups/:app/:env/run', operator, backupH);
  app.post<{ Params: EnvParams }>('/api/backups/:app/:env/:component/run', operator, backupH);

  app.post<{ Params: { app: string }; Body: { from: string; to: string; component?: string } }>(
    '/api/apps/:app/promote',
    {
      ...operator,
      schema: {
        body: {
          type: 'object',
          required: ['from', 'to'],
          additionalProperties: false,
          properties: { from: { type: 'string', maxLength: 40 }, to: { type: 'string', maxLength: 40 }, component: { type: 'string', maxLength: 40 } },
        },
      },
    },
    async (req, reply) => {
      const { from, to, component } = req.body;
      panelRef(req.params.app, to, component);
      panelRef(req.params.app, from, component);
      // Plan 2.3: pide TOTP si el destino es protegido.
      if ((await isProtected(req, req.params.app, to, component)) && needsReauth(req, reply)) return reply;
      return { ok: true, result: await opts.hangar.promote(actor(req), req.params.app, from, to, component) };
    },
  );

  // -------------------------------------------------------------------------- nivel 3 (admin)

  const admin = { config: { role: 'admin' as const } };
  const str = (max: number) => ({ type: 'string', maxLength: max }) as const;
  /** Exige el nombre de la app escrito a mano (plan 2.3: "pide TOTP y el nombre"). */
  const typedName = (req: FastifyRequest<{ Body: { confirm?: string } }>, reply: FastifyReply, app: string): boolean => {
    if (req.body?.confirm === app) return true;
    void reply.code(400).send({ error: `escribe el nombre de la app (${app}) para confirmar` });
    return false;
  };

  const varsH = async (req: FastifyRequest<{ Params: EnvParams }>) => opts.hangar.varsList(actor(req), refOf(req.params));
  app.get<{ Params: EnvParams }>('/api/apps/:app/:env/vars', admin, varsH);
  app.get<{ Params: EnvParams }>('/api/apps/:app/:env/:component/vars', admin, varsH);

  type VarParams = EnvParams & { key: string };
  const varBody = { type: 'object', required: ['value'], additionalProperties: false, properties: { value: str(4096) } } as const;
  const setVarH = async (req: FastifyRequest<{ Params: VarParams; Body: { value: string } }>, reply: FastifyReply) => {
    panelRef(req.params.app, req.params.env, req.params.component);
    assertEnvKey(req.params.key);
    if (needsReauth(req, reply)) return reply;
    return { ok: true, result: await opts.hangar.varsSet(actor(req), refOf(req.params), req.params.key, req.body.value) };
  };
  const unsetVarH = async (req: FastifyRequest<{ Params: VarParams }>, reply: FastifyReply) => {
    panelRef(req.params.app, req.params.env, req.params.component);
    assertEnvKey(req.params.key);
    if (needsReauth(req, reply)) return reply;
    return { ok: true, result: await opts.hangar.varsUnset(actor(req), refOf(req.params), req.params.key) };
  };
  app.put<{ Params: VarParams; Body: { value: string } }>('/api/apps/:app/:env/vars/:key', { ...admin, schema: { body: varBody } }, setVarH);
  app.put<{ Params: VarParams; Body: { value: string } }>('/api/apps/:app/:env/:component/vars/:key', { ...admin, schema: { body: varBody } }, setVarH);
  app.delete<{ Params: VarParams }>('/api/apps/:app/:env/vars/:key', admin, unsetVarH);
  app.delete<{ Params: VarParams }>('/api/apps/:app/:env/:component/vars/:key', admin, unsetVarH);

  // Secretos del servidor (D-108): admin, TOTP reciente y el valor solo por la entrada estándar.
  type SecretParams = { name: string };
  const secretBody = { type: 'object', required: ['value'], additionalProperties: false, properties: { value: str(4096) } } as const;
  app.get('/api/secrets', admin, async (req) => opts.hangar.secrets(actor(req)));
  app.put<{ Params: SecretParams; Body: { value: string } }>('/api/secrets/:name', { ...admin, schema: { body: secretBody } }, async (req, reply) => {
    assertServerSecret(req.params.name);
    if (needsReauth(req, reply)) return reply;
    return { ok: true, result: await opts.hangar.secretSet(actor(req), req.params.name, req.body.value) };
  });
  app.delete<{ Params: SecretParams }>('/api/secrets/:name', admin, async (req, reply) => {
    assertServerSecret(req.params.name);
    if (needsReauth(req, reply)) return reply;
    return { ok: true, result: await opts.hangar.secretUnset(actor(req), req.params.name) };
  });

  // Seguridad del servidor (D-112): la ve cualquier rol; activar o apagar es de admin, con TOTP
  // reciente y, si hay avisos, el nombre del servidor escrito. hangar nunca deja al admin sin SSH.
  type MeasureParams = { measure: string };
  const securityBody = { type: 'object', required: ['value'], additionalProperties: false, properties: { value: { type: 'string', enum: ['on', 'off'] }, confirm: str(64) } } as const;
  app.get('/api/security', async (req) => opts.hangar.security(actor(req)));
  app.post<{ Params: MeasureParams; Body: { value: string } }>('/api/security/:measure/check', { ...admin, schema: { body: securityBody } }, async (req) =>
    opts.hangar.securityCheck(actor(req), req.params.measure, req.body.value),
  );
  app.post<{ Params: MeasureParams; Body: { value: string; confirm?: string } }>('/api/security/:measure', { ...admin, schema: { body: securityBody } }, async (req, reply) => {
    const preview = await opts.hangar.securityCheck(actor(req), req.params.measure, req.body.value);
    if (preview.blocked) return reply.code(409).send({ error: preview.blocked });
    if (preview.confirm && req.body.confirm?.trim() !== preview.confirm) return reply.code(400).send({ error: `escribe el nombre del servidor (${preview.confirm}) para confirmar` });
    if (needsReauth(req, reply)) return reply;
    return { ok: true, result: await opts.hangar.securitySet(actor(req), req.params.measure, req.body.value) };
  });

  // Actualizar hangar (D-109): admin; aplicar pide TOTP reciente y la versión escrita a mano.
  app.get<{ Querystring: { version?: string } }>('/api/update/check', admin, async (req) => opts.hangar.updateCheck(actor(req), req.query.version ?? ''));
  // Buscar ahora (D-125): solo consulta GitHub y anota el resultado; no instala nada, así que no pide TOTP.
  app.post('/api/update/search', admin, async (req) => opts.hangar.updateSearch(actor(req)));
  const updateBody = { type: 'object', required: ['version', 'confirm'], additionalProperties: false, properties: { version: str(20), confirm: str(20) } } as const;
  app.post<{ Body: { version: string; confirm: string } }>('/api/update', { ...admin, schema: { body: updateBody } }, async (req, reply) => {
    if (req.body.confirm.trim() !== req.body.version) return reply.code(400).send({ error: `escribe la versión (${req.body.version}) para confirmar` });
    if (needsReauth(req, reply)) return reply;
    return { ok: true, result: await opts.hangar.updateStart(actor(req), req.body.version) };
  });

  const restoreBody = { type: 'object', required: ['snapshot'], additionalProperties: false, properties: { snapshot: str(200), confirm: str(40) } } as const;
  const restoreH = async (req: FastifyRequest<{ Params: EnvParams; Body: { snapshot: string; confirm?: string } }>, reply: FastifyReply) => {
    const { app: a, env, component } = req.params;
    panelRef(a, env, component);
    assertBackupName(req.body.snapshot);
    const prot = await isProtected(req, a, env, component);
    if (prot && !typedName(req, reply, a)) return reply;
    if (needsReauth(req, reply)) return reply;
    return { ok: true, result: await opts.hangar.dbRestore(actor(req), refOf(req.params), req.body.snapshot, prot ? a : undefined) };
  };
  app.post<{ Params: EnvParams; Body: { snapshot: string; confirm?: string } }>('/api/apps/:app/:env/db/restore', { ...admin, schema: { body: restoreBody } }, restoreH);
  app.post<{ Params: EnvParams; Body: { snapshot: string; confirm?: string } }>('/api/apps/:app/:env/:component/db/restore', { ...admin, schema: { body: restoreBody } }, restoreH);

  // Borrar un respaldo o una release guardada (D-124): admin, TOTP reciente y, en un entorno
  // protegido, el nombre de la app escrito. hangar nunca borra la release activa.
  type DeleteBackupBody = { kind: string; file: string; confirm?: string };
  const deleteBackupBody = { type: 'object', required: ['kind', 'file'], additionalProperties: false, properties: { kind: str(16), file: str(200), confirm: str(40) } } as const;
  const deleteBackupH = async (req: FastifyRequest<{ Params: EnvParams; Body: DeleteBackupBody }>, reply: FastifyReply) => {
    const { app: a, env, component } = req.params;
    panelRef(a, env, component);
    assertBackupFile(req.body.kind, req.body.file);
    const prot = await isProtected(req, a, env, component);
    if (prot && !typedName(req, reply, a)) return reply;
    if (needsReauth(req, reply)) return reply;
    return { ok: true, result: await opts.hangar.backupDelete(actor(req), refOf(req.params), req.body.kind, req.body.file, prot ? a : undefined) };
  };
  app.delete<{ Params: EnvParams; Body: DeleteBackupBody }>('/api/backups/:app/:env', { ...admin, schema: { body: deleteBackupBody } }, deleteBackupH);
  app.delete<{ Params: EnvParams; Body: DeleteBackupBody }>('/api/backups/:app/:env/:component', { ...admin, schema: { body: deleteBackupBody } }, deleteBackupH);

  type ReleaseParams = EnvParams & { release: string };
  const deleteReleaseBody = { type: 'object', additionalProperties: false, properties: { confirm: str(40) } } as const;
  const deleteReleaseH = async (req: FastifyRequest<{ Params: ReleaseParams; Body: { confirm?: string } }>, reply: FastifyReply) => {
    const { app: a, env, component, release } = req.params;
    panelRef(a, env, component);
    assertRelease(release);
    const prot = await isProtected(req, a, env, component);
    if (prot && !typedName(req, reply, a)) return reply;
    if (needsReauth(req, reply)) return reply;
    return { ok: true, result: await opts.hangar.releaseDelete(actor(req), refOf(req.params), release, prot ? a : undefined) };
  };
  app.delete<{ Params: ReleaseParams; Body: { confirm?: string } }>('/api/apps/:app/:env/releases/:release', { ...admin, schema: { body: deleteReleaseBody } }, deleteReleaseH);
  app.delete<{ Params: ReleaseParams; Body: { confirm?: string } }>('/api/apps/:app/:env/:component/releases/:release', { ...admin, schema: { body: deleteReleaseBody } }, deleteReleaseH);

  app.post<{ Params: { app: string }; Body: { from: string; to: string; component?: string; confirm?: string } }>(
    '/api/apps/:app/db/clone',
    { ...admin, schema: { body: { type: 'object', required: ['from', 'to'], additionalProperties: false, properties: { from: str(40), to: str(40), component: str(40), confirm: str(40) } } } },
    async (req, reply) => {
      const { from, to, component } = req.body;
      panelRef(req.params.app, from, component);
      panelRef(req.params.app, to, component);
      const prot = await isProtected(req, req.params.app, to, component);
      if (prot && !typedName(req, reply, req.params.app)) return reply;
      if (needsReauth(req, reply)) return reply;
      return { ok: true, result: await opts.hangar.dbClone(actor(req), req.params.app, from, to, component, prot ? req.params.app : undefined) };
    },
  );

  // Asistente de nueva app (plan 2.2) y edición del registro.
  const newAppProps = {
    name: str(40),
    type: { type: 'string', enum: ['api', 'static', 'project'] },
    repo: str(200),
    webRepo: str(200),
    routing: { type: 'string', enum: ['subdomains', 'same-domain'] },
    environments: {
      type: 'array',
      minItems: 1,
      maxItems: 10,
      items: { type: 'object', required: ['name', 'domain'], additionalProperties: false, properties: { name: str(40), domain: str(253), apiDomain: str(253), branch: str(100), database: str(64) } },
    },
    migrations: { type: 'string', enum: ['none', 'sql', 'command'] },
    migrationsCommand: str(200),
  } as const;
  const newAppRequired = ['name', 'type', 'repo', 'environments'];
  app.post<{ Body: NewAppInput }>('/api/apps/preview', { ...admin, schema: { body: { type: 'object', required: newAppRequired, additionalProperties: false, properties: newAppProps } } }, async (req) =>
    opts.hangar.previewNewApp(actor(req), req.body),
  );
  app.post<{ Body: NewAppInput & { apply?: boolean } }>(
    '/api/apps',
    { ...admin, schema: { body: { type: 'object', required: newAppRequired, additionalProperties: false, properties: { ...newAppProps, apply: { type: 'boolean' } } } } },
    async (req, reply) => {
      const { apply: applyNow, ...input } = req.body;
      newAppArgs(input);
      if (needsReauth(req, reply)) return reply;
      return { ok: true, result: await opts.hangar.newApp(actor(req), input, applyNow !== false) };
    },
  );

  // Conectar el repo de una app (D-110): lo que va en GitHub y sus llaves de deploy propias.
  app.get<{ Params: { app: string } }>('/api/apps/:app/connect', admin, async (req) => opts.hangar.ciSetup(actor(req), req.params.app));
  const keysBody = { type: 'object', additionalProperties: false, properties: { confirm: str(40) } } as const;
  app.post<{ Params: { app: string }; Body: { confirm?: string } | undefined }>('/api/apps/:app/keys', { ...admin, schema: { body: keysBody } }, async (req, reply) => {
    const a = req.params.app;
    // Reemplazar llaves corta los deploys de ese repo hasta cambiar sus secrets: se escribe el nombre.
    const setup = await opts.hangar.ciSetup(actor(req), a);
    if (setup.keys.app.length > 0 && req.body?.confirm !== a) return reply.code(400).send({ error: `${a} ya tiene llaves: escribe el nombre de la app (${a}) para reemplazarlas` });
    if (needsReauth(req, reply)) return reply;
    return { ok: true, result: await opts.hangar.ciKeys(actor(req), a) };
  });

  // Asistente del workflow (D-116): cómo compila GitHub y la rama de cada entorno. hangar valida cada valor.
  const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: 'null' }] });
  const ciBody = {
    type: 'object',
    additionalProperties: false,
    properties: {
      component: str(16),
      node: str(12),
      ci: {
        type: 'object',
        additionalProperties: false,
        properties: {
          build: nullable({ type: 'boolean' }),
          build_command: nullable(str(500)),
          output: nullable(str(200)),
          working_directory: nullable(str(200)),
          test_command: nullable(str(500)),
        },
      },
      branches: { type: 'object', maxProperties: 30, additionalProperties: str(100) },
    },
  } as const;
  app.put<{ Params: { app: string }; Body: CiConfigInput & { component?: string } }>('/api/apps/:app/ci', { ...admin, schema: { body: ciBody } }, async (req, reply) => {
    const { component, ...input } = req.body;
    // Cambiar la rama de un entorno cambia qué código llega a él: pide el código TOTP.
    if (Object.keys(input.branches ?? {}).length > 0 && needsReauth(req, reply)) return reply;
    return { ok: true, result: await opts.hangar.ciConfig(actor(req), req.params.app, component || undefined, input) };
  });

  app.get<{ Params: { app: string } }>('/api/registry/:app', admin, async (req) => opts.hangar.registryText(actor(req), req.params.app));
  const registryBody = { type: 'object', required: ['text'], additionalProperties: false, properties: { text: str(64 * 1024) } } as const;
  app.post<{ Params: { app: string }; Body: { text: string } }>('/api/registry/:app/preview', { ...admin, bodyLimit: 256 * 1024, schema: { body: registryBody } }, async (req) =>
    opts.hangar.previewEdit(actor(req), req.params.app, req.body.text),
  );
  app.patch<{ Params: { app: string }; Body: { text: string } }>('/api/apps/:app', { ...admin, bodyLimit: 256 * 1024, schema: { body: registryBody } }, async (req, reply) => {
    // Plan 2.3: pide TOTP si el cambio toca dominios (lo dice la vista previa de hangar).
    const preview = await opts.hangar.previewEdit(actor(req), req.params.app, req.body.text);
    if (preview.domainsChanged && needsReauth(req, reply)) return reply;
    return { ok: true, result: await opts.hangar.saveEdit(actor(req), req.params.app, req.body.text) };
  });

  app.post<{ Params: { app: string }; Body: { env?: string } | undefined }>(
    '/api/apps/:app/apply',
    { ...admin, schema: { body: { type: 'object', additionalProperties: false, properties: { env: str(40) } } } },
    async (req) => ({ ok: true, result: await opts.hangar.apply(actor(req), req.params.app, req.body?.env || undefined) }),
  );

  type EnvBody = { name: string; from?: string; domains?: string[]; branch?: string; copyData?: boolean; dryRun?: boolean };
  app.post<{ Params: { app: string }; Body: EnvBody }>(
    '/api/apps/:app/environments',
    {
      ...admin,
      schema: {
        body: {
          type: 'object',
          required: ['name'],
          additionalProperties: false,
          properties: { name: str(40), from: str(40), domains: { type: 'array', maxItems: 10, items: str(270) }, branch: str(100), copyData: { type: 'boolean' }, dryRun: { type: 'boolean' } },
        },
      },
    },
    async (req, reply) => {
      const { name: envName, dryRun, ...rest } = req.body;
      panelRef(req.params.app, envName);
      const input = { ...(rest.from ? { from: rest.from } : {}), ...(rest.domains?.length ? { domains: rest.domains } : {}), ...(rest.branch ? { branch: rest.branch } : {}), ...(rest.copyData ? { copyData: true } : {}) };
      if (dryRun) return { ok: true, result: await opts.hangar.envAdd(actor(req), req.params.app, envName, input, true) };
      if (needsReauth(req, reply)) return reply;
      const added = await opts.hangar.envAdd(actor(req), req.params.app, envName, input, false);
      // El registro ya quedó creado: si apply falla (por ejemplo, el DNS), se informa y se reintenta después.
      try {
        return { ok: true, result: { added, applied: await opts.hangar.apply(actor(req), req.params.app, envName) } };
      } catch (e) {
        if (!(e instanceof HangarError)) throw e;
        return { ok: true, result: { added, applyError: e.message } };
      }
    },
  );

  const confirmBody = { type: 'object', required: ['confirm'], additionalProperties: false, properties: { confirm: str(40) } } as const;
  app.delete<{ Params: { app: string; env: string }; Body: { confirm: string } }>('/api/apps/:app/:env', { ...admin, schema: { body: confirmBody } }, async (req, reply) => {
    const { app: a, env } = req.params;
    panelRef(a, env);
    if (!typedName(req, reply, a)) return reply;
    if (needsReauth(req, reply)) return reply;
    const prot = await isProtected(req, a, env);
    return { ok: true, result: await opts.hangar.envRemove(actor(req), a, env, prot ? a : undefined) };
  });
  app.delete<{ Params: { app: string }; Body: { confirm: string } }>('/api/apps/:app', { ...admin, schema: { body: confirmBody } }, async (req, reply) => {
    panelRef(req.params.app);
    if (!typedName(req, reply, req.params.app)) return reply;
    if (needsReauth(req, reply)) return reply;
    return { ok: true, result: await opts.hangar.removeApp(actor(req), req.params.app) };
  });

  app.get<{ Querystring: { app?: string } }>('/api/backups', async (req) => opts.hangar.backups(actor(req), req.query.app || undefined));

  app.get<{ Querystring: { app?: string; user?: string; command?: string; origin?: string; limit?: string } }>('/api/audit', async (req) => {
    const q = req.query;
    return opts.hangar.audit(actor(req), {
      ...(q.app ? { app: q.app } : {}),
      ...(q.user ? { user: q.user } : {}),
      ...(q.command ? { command: q.command } : {}),
      ...(q.origin ? { origin: q.origin } : {}),
      ...(q.limit ? { limit: Number(q.limit) } : {}),
    });
  });

  /** Accesos al panel (logins, fallos, bloqueos): solo admin. */
  app.get<{ Querystring: { limit?: string } }>('/api/access', { config: { role: 'admin' } }, async (req) => opts.store.events(Number(req.query.limit ?? 200) || 200));

  // Usuarios del panel (D-114): solo admin; cada cambio pide TOTP reciente. El QR del 2FA de un
  // usuario nuevo (o de un 2FA nuevo) se entrega una sola vez a quien lo creó.
  type UserParams = { username: string };
  const withQr = async (t: NewTotp) => ({ ...t, qr: await QRCode.toDataURL(t.uri, { errorCorrectionLevel: 'M', margin: 1, width: 240 }) });
  const password = { type: 'string', minLength: 1, maxLength: 256 } as const;
  const role = { type: 'string', enum: ['lector', 'operador', 'admin'] } as const;
  app.get('/api/users', admin, async (req) => listPanelUsers(opts.store, actor(req), now()));
  const newUserBody = { type: 'object', required: ['username', 'role', 'password'], additionalProperties: false, properties: { username: str(32), role, password } } as const;
  app.post<{ Body: { username: string; role: string; password: string } }>('/api/users', { ...admin, schema: { body: newUserBody } }, async (req, reply) => {
    if (needsReauth(req, reply)) return reply;
    return withQr(await addPanelUser(opts.store, actor(req), req.body.username.trim(), req.body.role, req.body.password, now()));
  });
  const roleBody = { type: 'object', required: ['role'], additionalProperties: false, properties: { role } } as const;
  app.put<{ Params: UserParams; Body: { role: string } }>('/api/users/:username/role', { ...admin, schema: { body: roleBody } }, async (req, reply) => {
    if (needsReauth(req, reply)) return reply;
    setPanelUserRole(opts.store, actor(req), req.params.username, req.body.role, now());
    return { ok: true };
  });
  const passwordBody = { type: 'object', required: ['password'], additionalProperties: false, properties: { password } } as const;
  app.put<{ Params: UserParams; Body: { password: string } }>('/api/users/:username/password', { ...admin, schema: { body: passwordBody } }, async (req, reply) => {
    if (needsReauth(req, reply)) return reply;
    await setPanelUserPassword(opts.store, actor(req), req.params.username, req.body.password, now());
    return { ok: true };
  });
  app.post<{ Params: UserParams }>('/api/users/:username/totp', admin, async (req, reply) => {
    if (needsReauth(req, reply)) return reply;
    return withQr(resetPanelUserTotp(opts.store, actor(req), req.params.username, now()));
  });
  app.delete<{ Params: UserParams }>('/api/users/:username', admin, async (req, reply) => {
    if (needsReauth(req, reply)) return reply;
    removePanelUser(opts.store, actor(req), req.params.username, now());
    return { ok: true };
  });

  app.all('/api/*', async (_req, reply) => reply.code(404).send({ error: 'ruta inexistente' }));

  // -------------------------------------------------------------------------- web (solo desarrollo)

  if (opts.webDir) {
    const root = path.resolve(opts.webDir);
    app.get('/*', async (req, reply) => {
      const rel = decodeURIComponent((req.url.split('?')[0] ?? '/').replace(/^\/+/, ''));
      let file = path.resolve(root, rel || 'index.html');
      if (!file.startsWith(root + path.sep) && file !== root) return reply.code(404).send();
      if (!(await stat(file).then((s) => s.isFile()).catch(() => false))) {
        if (path.extname(rel)) return reply.code(404).send(); // un recurso que no existe no es una ruta de la app
        file = path.join(root, 'index.html');
      }
      reply.header('content-type', MIME[path.extname(file)] ?? 'application/octet-stream');
      return reply.send(await readFile(file));
    });
  }

  return app;
}
