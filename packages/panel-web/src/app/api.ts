import { HttpClient, HttpErrorResponse, type HttpInterceptorFn, HttpParams } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { catchError, firstValueFrom, throwError } from 'rxjs';
import { Dialogs } from './ui/dialogs';
import type { AppGroup, AuditEntry, BackupList, CiSetup, EnvDetail, Me, MeasureSetting, MigrateStatus, NewAppInput, PanelEvent, PanelUserRow, RegistryPreview, Role, SecurityChange, SecurityStatus, ServerReport, ServerSecret, SystemInfo, UpdateCheck, VarsList } from './types';

const RANK: Record<Role, number> = { lector: 0, operador: 1, admin: 2 };

/** Sesión actual. El token CSRF vive solo en memoria; la cookie de sesión es HttpOnly. */
@Injectable({ providedIn: 'root' })
export class Session {
  readonly me = signal<Me | null>(null);
  readonly checked = signal(false);
  readonly role = computed(() => this.me()?.role);
  can(role: Role): boolean {
    const r = this.role();
    return r !== undefined && RANK[r] >= RANK[role];
  }
}

export const apiInterceptor: HttpInterceptorFn = (req, next) => {
  const session = inject(Session);
  const router = inject(Router);
  let r = req;
  const csrf = session.me()?.csrf;
  if (req.method !== 'GET' && csrf) r = req.clone({ setHeaders: { 'x-csrf-token': csrf } });
  return next(r).pipe(
    catchError((e: unknown) => {
      if (e instanceof HttpErrorResponse && e.status === 401 && !req.url.startsWith('/api/auth/')) {
        session.me.set(null);
        void router.navigate(['/login'], { queryParams: { vencida: 1 } });
      }
      return throwError(() => e);
    }),
  );
};

/** Mensaje en español para mostrar de un error de la API. */
export function errorText(e: unknown): string {
  if (e instanceof HttpErrorResponse) {
    const msg = (e.error as { error?: string } | null)?.error;
    if (msg) return msg;
    if (e.status === 0) return 'no hay conexión con el panel';
    return `error ${e.status}`;
  }
  return e instanceof Error ? e.message : String(e);
}

@Injectable({ providedIn: 'root' })
export class Api {
  private readonly http = inject(HttpClient);
  private readonly session = inject(Session);
  private readonly dialogs = inject(Dialogs);

  private get<T>(url: string, params?: Record<string, string | number | undefined>): Promise<T> {
    let p = new HttpParams();
    for (const [k, v] of Object.entries(params ?? {})) if (v !== undefined && v !== '') p = p.set(k, String(v));
    return firstValueFrom(this.http.get<T>(url, { params: p }));
  }

  async loadMe(): Promise<Me | null> {
    try {
      const me = await this.get<Me>('/api/auth/me');
      this.session.me.set(me);
      return me;
    } catch {
      this.session.me.set(null);
      return null;
    } finally {
      this.session.checked.set(true);
    }
  }

  login(username: string, password: string): Promise<{ next: 'totp' }> {
    return firstValueFrom(this.http.post<{ next: 'totp' }>('/api/auth/login', { username, password }));
  }

  async totp(code: string): Promise<Me> {
    const me = await firstValueFrom(this.http.post<Me>('/api/auth/totp', { code }));
    this.session.me.set(me);
    return me;
  }

  async logout(): Promise<void> {
    try {
      await firstValueFrom(this.http.post('/api/auth/logout', {}));
    } finally {
      this.session.me.set(null);
    }
  }

  system = () => this.get<SystemInfo>('/api/system');
  apps = () => this.get<AppGroup[]>('/api/apps');
  app = (app: string) => this.get<AppGroup>(`/api/apps/${enc(app)}`);
  env = (app: string, env: string, component?: string) => this.get<EnvDetail>(`/api/apps/${unitPath(app, env, component)}`);
  backups = (app?: string) => this.get<BackupList>('/api/backups', { app });
  audit = (f: { app?: string; user?: string; command?: string; origin?: string; limit?: number }) => this.get<AuditEntry[]>('/api/audit', f);
  access = () => this.get<PanelEvent[]>('/api/access');
  users = () => this.get<PanelUserRow[]>('/api/users');
  report = () => this.get<ServerReport>('/api/report');
  security = () => this.get<SecurityStatus>('/api/security');
  /** Lo que haría activar o apagar una medida, sin cambiar nada (admin). */
  securityCheck = (measure: string, value: MeasureSetting) => firstValueFrom(this.http.post<SecurityChange>(`/api/security/${enc(measure)}/check`, { value }));
  migrations = (app: string, env: string, component?: string) => this.get<MigrateStatus>(`/api/apps/${unitPath(app, env, component)}/migrations`);

  /**
   * Acción del panel (POST). Si el servidor pide confirmar con TOTP (428), muestra el diálogo,
   * confirma el código y reintenta una vez. Devuelve undefined si la persona cancela.
   */
  act<T = unknown>(url: string, body: object = {}, reason = 'Esta acción necesita tu código TOTP.'): Promise<T | undefined> {
    return this.send<T>('POST', url, body, reason);
  }

  /** Como act, con cualquier método (PUT, PATCH, DELETE). */
  async send<T = unknown>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body: object = {}, reason = 'Esta acción necesita tu código TOTP.'): Promise<T | undefined> {
    const call = () => firstValueFrom(this.http.request<T>(method, url, { body }));
    try {
      return await call();
    } catch (e) {
      if (!(e instanceof HttpErrorResponse) || e.status !== 428) throw e;
      const code = await this.dialogs.totp(reason);
      if (!code) return undefined;
      await firstValueFrom(this.http.post('/api/auth/reauth', { code }));
      return await call();
    }
  }

  // nivel 3 (admin): lecturas y vistas previas, sin cambios
  secrets = () => this.get<ServerSecret[]>('/api/secrets');
  connect = (app: string) => this.get<CiSetup>(`/api/apps/${enc(app)}/connect`);
  updateCheck = (version: string) => this.get<UpdateCheck>('/api/update/check', { version });
  vars = (app: string, env: string, component?: string) => this.get<VarsList>(`/api/apps/${unitPath(app, env, component)}/vars`);
  registry = (app: string) => this.get<{ app: string; text: string }>(`/api/registry/${enc(app)}`);
  previewEdit = (app: string, text: string) => firstValueFrom(this.http.post<RegistryPreview>(`/api/registry/${enc(app)}/preview`, { text }));
  previewNew = (input: NewAppInput) => firstValueFrom(this.http.post<RegistryPreview & { text: string }>('/api/apps/preview', input));
}

const enc = encodeURIComponent;
export const unitPath = (app: string, env: string, component?: string) => [app, env, component].filter(Boolean).map((x) => enc(x!)).join('/');
