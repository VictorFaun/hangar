/**
 * Render de vhosts (plan 1.4). La lógica (qué location lleva qué directivas) vive aquí;
 * las plantillas de templates/nginx solo recorren el modelo, así una plantilla propia
 * (`nginx.template`) recibe los mismos datos ya resueltos.
 */
import path from 'node:path';
import type { NginxLocation, ResolvedEnv } from '../config/types';
import type { CertPaths } from '../certs';
import { limitReqZone } from '../naming';
import type { Sys } from '../sys';
import { readCustomTemplate, render, renderString } from '../templates';
import { locationZoneName } from './global';

export interface LocationBlock {
  /** Lo que va después de `location`, por ejemplo `= /index.html` o `^~ /api/`. */
  match: string;
  lines: string[];
}

export interface VhostModel {
  ref: string;
  vhost: string;
  type: 'api' | 'static';
  domain: string;
  /** Nombres que sirve el server principal (dominio y alias sin redirección). */
  serverNames: string[];
  /** Alias que redirigen al dominio principal. */
  redirectNames: string[];
  /** Todos los nombres (para el server del puerto 80). */
  allNames: string[];
  httpOnly: boolean;
  paused: boolean;
  cert?: CertPaths;
  snippets: string;
  accessLog: string;
  errorLog: string;
  maintenanceRoot: string;
  /** Directivas del server principal (TLS, tamaños, auth, IPs, CORS). */
  serverLines: string[];
  /** Headers que se repiten en cada location que agrega los suyos. */
  headerLines: string[];
  locations: LocationBlock[];
  /** Copia activa del snippet propio (`nginx.extra`), en /etc/hangar/snippets/extra/<vhost>.conf. */
  extraInclude?: string;
  root?: string;
  port?: number;
}

export interface MountTarget {
  unit: ResolvedEnv;
  port: number;
  /** API pausada: su ruta responde 503 mientras la web sigue funcionando. */
  paused?: boolean;
}

export interface VhostInput {
  unit: ResolvedEnv;
  cert?: CertPaths;
  /** Puerto de la API (type api). */
  port?: number;
  paused: boolean;
  /** Solo el server del puerto 80 con acme (antes de tener certificado). */
  httpOnly: boolean;
  /** APIs servidas bajo la web (same-domain). */
  mounts: MountTarget[];
}

const STATIC_EXT = 'js|mjs|css|woff2?|ttf|eot|otf|png|jpe?g|gif|svg|webp|avif|ico|map';

function idOf(u: ResolvedEnv) {
  return { app: u.app, ...(u.component ? { component: u.component } : {}), env: u.env };
}

function quote(v: string): string {
  return `"${v}"`;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Headers comunes: seguridad, noindex, propios y CORS. */
function headerLines(sys: Sys, u: ResolvedEnv, extra: Record<string, string> = {}): string[] {
  const out = [`include ${path.posix.join(snippetsDir(sys), 'security-headers.conf')};`];
  if (u.nginx.noindex) out.push('add_header X-Robots-Tag "noindex, nofollow" always;');
  for (const [k, v] of Object.entries({ ...u.nginx.headers, ...extra })) out.push(`add_header ${k} ${quote(v)} always;`);
  if (u.nginx.cors_origins.length > 0) {
    out.push(
      'add_header Access-Control-Allow-Origin $hangar_cors_origin always;',
      'add_header Access-Control-Allow-Credentials "true" always;',
      'add_header Access-Control-Allow-Methods "GET, POST, PUT, PATCH, DELETE, OPTIONS" always;',
      'add_header Access-Control-Allow-Headers "Authorization, Content-Type, Accept, Origin, X-Requested-With" always;',
      'add_header Vary Origin always;',
    );
  }
  return out;
}

function snippetsDir(sys: Sys): string {
  return sys.paths.root === '/' ? sys.paths.activeSnippetsDir : '/etc/hangar/snippets';
}

function proxyLines(port: number, timeout: string, websockets: boolean, stripPrefix = false): string[] {
  return [
    `proxy_pass http://127.0.0.1:${port}${stripPrefix ? '/' : ''};`,
    'proxy_http_version 1.1;',
    'proxy_set_header Host $host;',
    'proxy_set_header X-Real-IP $remote_addr;',
    'proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;',
    'proxy_set_header X-Forwarded-Proto $scheme;',
    ...(websockets ? ['proxy_set_header Upgrade $http_upgrade;', 'proxy_set_header Connection $hangar_connection_upgrade;'] : ['proxy_set_header Connection "";']),
    'proxy_connect_timeout 10s;',
    `proxy_read_timeout ${timeout};`,
    `proxy_send_timeout ${timeout};`,
  ];
}

function accessLines(sys: Sys, u: ResolvedEnv, loc: NginxLocation | undefined, serverHasAuth: boolean): string[] {
  const out: string[] = [];
  if (loc?.basic_auth === true && !serverHasAuth) {
    out.push('auth_basic "Acceso restringido";', `auth_basic_user_file ${htpasswdPath(sys, u)};`);
  } else if (loc?.basic_auth === false && serverHasAuth) {
    out.push('auth_basic off;');
  }
  if (loc?.allow_ips && loc.allow_ips.length > 0) out.push(...loc.allow_ips.map((ip) => `allow ${ip};`), 'deny all;');
  return out;
}

function htpasswdPath(sys: Sys, u: ResolvedEnv): string {
  return sys.paths.root === '/' ? sys.paths.htpasswdFile(u.vhost) : `/etc/hangar/secrets/htpasswd/${u.vhost}`;
}

function corsPreflight(u: ResolvedEnv, headers: string[]): string[] {
  if (u.nginx.cors_origins.length === 0) return [];
  return ['if ($request_method = OPTIONS) {', ...headers.map((h) => `  ${h}`), '  return 204;', '}'];
}

function limitLine(zone: string | undefined, burst: number): string[] {
  return zone ? [`limit_req zone=${zone} burst=${burst} nodelay;`] : [];
}

/** Locations de una API (propia o montada bajo la web con un prefijo). */
function apiLocations(sys: Sys, u: ResolvedEnv, port: number, prefix: string, serverHasAuth: boolean): LocationBlock[] {
  const blocks: LocationBlock[] = [];
  const baseZone = u.nginx.rate_limit ? limitReqZone(idOf(u)) : undefined;
  const headers = headerLines(sys, u);
  Object.entries(u.nginx.locations).forEach(([locPath, loc], i) => {
    const zone = loc.rate_limit ? locationZoneName(u, i) : baseZone;
    const burst = loc.rate_limit_burst ?? u.nginx.rate_limit_burst;
    const locHeaders = loc.headers ? headerLines(sys, u, loc.headers) : headers;
    const full = prefix === '' ? locPath : `${prefix}${locPath}`;
    blocks.push({
      match: `^~ ${full}`,
      lines: [
        ...(loc.max_body_size ? [`client_max_body_size ${loc.max_body_size};`] : prefix !== '' ? [`client_max_body_size ${u.nginx.max_body_size};`] : []),
        ...accessLines(sys, u, loc, serverHasAuth),
        ...limitLine(zone, burst),
        ...locHeaders,
        ...corsPreflight(u, locHeaders),
        ...proxyLinesFor(port, loc.proxy_timeout ?? u.nginx.proxy_timeout, loc.websockets ?? u.nginx.websockets, prefix),
      ],
    });
  });
  const rootMatch = prefix === '' ? '/' : `^~ ${prefix}/`;
  blocks.push({
    match: rootMatch,
    lines: [
      ...(prefix !== '' ? [`client_max_body_size ${u.nginx.max_body_size};`] : []),
      ...(prefix !== '' && u.nginx.allow_ips.length > 0 ? [...u.nginx.allow_ips.map((ip) => `allow ${ip};`), 'deny all;'] : []),
      ...limitLine(baseZone, u.nginx.rate_limit_burst),
      ...headers,
      ...corsPreflight(u, headers),
      ...proxyLines(port, u.nginx.proxy_timeout, u.nginx.websockets, prefix !== ''),
    ],
  });
  return blocks;
}

/** Con prefijo, la API recibe la ruta sin el prefijo (`/api/x` → `/x`). */
function proxyLinesFor(port: number, timeout: string, websockets: boolean, prefix: string): string[] {
  if (prefix === '') return proxyLines(port, timeout, websockets);
  const lines = proxyLines(port, timeout, websockets);
  lines[0] = `rewrite ^${escapeRegex(prefix)}(/.*)$ $1 break;`;
  lines.splice(1, 0, `proxy_pass http://127.0.0.1:${port};`);
  return lines;
}

function redirectLocations(u: ResolvedEnv): LocationBlock[] {
  return Object.entries(u.nginx.redirects).map(([from, to]) => ({ match: `= ${from}`, lines: [`return 301 ${to};`] }));
}

function staticLocations(sys: Sys, u: ResolvedEnv, mounts: MountTarget[], serverHasAuth: boolean): LocationBlock[] {
  const headers = headerLines(sys, u);
  const noCache = (match: string): LocationBlock => ({ match, lines: ['add_header Cache-Control "no-cache";', ...headers] });
  const blocks: LocationBlock[] = [];
  for (const m of mounts) {
    const prefix = m.unit.mountedAt!.path.replace(/\/$/, '');
    if (prefix !== '') blocks.push({ match: `= ${prefix}`, lines: [`return 301 ${prefix}/;`] });
    if (m.paused) {
      blocks.push({ match: `^~ ${prefix}/`, lines: ['default_type application/json;', 'add_header Retry-After 300 always;', `return 503 '{"error":"en mantenimiento"}';`] });
      continue;
    }
    blocks.push(...apiLocations(sys, m.unit, m.port, prefix, serverHasAuth));
  }
  Object.entries(u.nginx.locations).forEach(([locPath, loc]) => {
    const locHeaders = loc.headers ? headerLines(sys, u, loc.headers) : headers;
    blocks.push({
      match: `^~ ${locPath}`,
      lines: [...accessLines(sys, u, loc, serverHasAuth), ...locHeaders, `try_files $uri $uri/ ${u.spa ? '/index.html' : '=404'};`],
    });
  });
  blocks.push(noCache('= /index.html'));
  blocks.push(noCache(`= /${u.public_config_path}`));
  if (u.nginx.cache_static) {
    blocks.push({
      match: `~* \\.(?:${STATIC_EXT})$`,
      lines: ['expires 1y;', 'add_header Cache-Control "public, immutable";', ...headers, 'try_files $uri =404;'],
    });
  }
  const zone = u.nginx.rate_limit ? limitReqZone(idOf(u)) : undefined;
  blocks.push({ match: '/', lines: [...limitLine(zone, u.nginx.rate_limit_burst), `try_files $uri $uri/ ${u.spa ? '/index.html' : '=404'};`] });
  return blocks;
}

export function buildVhostModel(sys: Sys, input: VhostInput): VhostModel {
  const u = input.unit;
  if (!u.domain) throw new Error(`${u.ref} no tiene dominio propio: no lleva vhost`);
  const redirectNames = u.redirect_aliases ? u.aliases : [];
  const serverNames = u.redirect_aliases ? [u.domain] : [u.domain, ...u.aliases];
  const serverHasAuth = u.nginx.basic_auth;
  const headers = headerLines(sys, u);
  const serverLines: string[] = [`client_max_body_size ${u.nginx.max_body_size};`];
  if (serverHasAuth) serverLines.push('auth_basic "Acceso restringido";', `auth_basic_user_file ${htpasswdPath(sys, u)};`);
  if (u.nginx.allow_ips.length > 0) serverLines.push(...u.nginx.allow_ips.map((ip) => `allow ${ip};`), 'deny all;');
  if (u.nginx.cors_origins.length > 0) {
    const re = u.nginx.cors_origins.map(escapeRegex).join('|');
    serverLines.push('set $hangar_cors_origin "";', `if ($http_origin ~* "^(${re})$") {`, '  set $hangar_cors_origin $http_origin;', '}');
  }
  let locations: LocationBlock[];
  if (input.paused) {
    locations = [
      { match: '= /maintenance.html', lines: ['root /var/www/hangar;', 'internal;', 'add_header Retry-After 300 always;', 'add_header Cache-Control "no-store" always;'] },
      { match: '/', lines: ['return 503;'] },
    ];
    serverLines.push('error_page 503 /maintenance.html;');
  } else if (u.type === 'api') {
    if (input.port === undefined) throw new Error(`${u.ref}: falta el puerto`);
    locations = [...redirectLocations(u), ...apiLocations(sys, u, input.port, '', serverHasAuth)];
  } else {
    locations = [...redirectLocations(u), ...staticLocations(sys, u, input.mounts, serverHasAuth)];
  }
  const logDir = '/var/log/nginx';
  const root = sys.paths.root === '/' ? sys.paths.currentLink(idOf(u)) : path.posix.join('/srv/hangar/apps', u.app, u.env, ...(u.component ? [u.component] : []), 'current');
  return {
    ref: u.ref,
    vhost: u.vhost,
    type: u.type,
    domain: u.domain,
    serverNames,
    redirectNames,
    allNames: [u.domain, ...u.aliases],
    httpOnly: input.httpOnly,
    paused: input.paused,
    ...(input.cert ? { cert: input.cert } : {}),
    snippets: snippetsDir(sys),
    accessLog: `${logDir}/hangar-${u.vhost}.access.log`,
    errorLog: `${logDir}/hangar-${u.vhost}.error.log`,
    maintenanceRoot: '/var/www/hangar',
    serverLines,
    headerLines: headers,
    locations,
    ...(u.nginx.extra ? { extraInclude: `/etc/hangar/snippets/extra/${u.vhost}.conf` } : {}),
    ...(u.type === 'static' ? { root } : {}),
    ...(input.port !== undefined ? { port: input.port } : {}),
  };
}

/** Rutas de certificado tal como aparecen en el vhost (siempre POSIX). */
function posixCert(sys: Sys, cert: CertPaths | undefined): CertPaths | undefined {
  if (!cert || sys.paths.root === '/') return cert;
  const rel = (p: string) => (p.startsWith(sys.paths.root) ? '/' + path.relative(sys.paths.root, p).split(path.sep).join('/') : p);
  return { fullchain: rel(cert.fullchain), privkey: rel(cert.privkey) };
}

/** Texto completo del vhost: server del 80, redirección de alias y server principal. */
export async function renderVhost(sys: Sys, input: VhostInput): Promise<string> {
  const model = buildVhostModel(sys, { ...input, ...(input.cert ? { cert: posixCert(sys, input.cert)! } : {}) });
  const parts = [await render(sys, 'nginx/http.conf', model)];
  if (!model.httpOnly) {
    if (model.redirectNames.length > 0) parts.push(await render(sys, 'nginx/redirect.conf', model));
    const custom = input.unit.nginx.template;
    if (custom) parts.push(renderString(await readCustomTemplate(sys, custom), model));
    else parts.push(await render(sys, model.type === 'api' ? 'nginx/api.conf' : 'nginx/static.conf', model));
  }
  return parts.join('\n');
}

/** Copia activa del snippet propio de un entorno. */
export function extraSnippetFile(sys: Sys, vhost: string): string {
  return path.join(sys.paths.activeSnippetsDir, 'extra', `${vhost}.conf`);
}
