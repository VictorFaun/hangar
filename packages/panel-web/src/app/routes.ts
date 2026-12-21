import { inject } from '@angular/core';
import { type CanActivateFn, Router, type Routes } from '@angular/router';
import { Api, Session } from './api';

/**
 * Exige sesión (pregunta a la API una vez al cargar); sin sesión, lleva al login.
 * Todo inject() va antes del await: después ya no hay contexto de inyección (NG0203) y la
 * navegación fallaba, dejando la pantalla en negro.
 */
const authed: CanActivateFn = async () => {
  const session = inject(Session);
  const api = inject(Api);
  const router = inject(Router);
  if (!session.checked()) await api.loadMe();
  return session.me() ? true : router.createUrlTree(['/login']);
};

const admin: CanActivateFn = () => (inject(Session).can('admin') ? true : inject(Router).createUrlTree(['/']));

export const routes: Routes = [
  { path: 'login', loadComponent: () => import('./pages/login').then((m) => m.LoginPage) },
  {
    path: '',
    canActivate: [authed],
    children: [
      { path: '', loadComponent: () => import('./pages/home').then((m) => m.HomePage) },
      { path: 'apps', data: { list: true }, loadComponent: () => import('./pages/home').then((m) => m.HomePage) },
      { path: 'nueva-app', canActivate: [admin], loadComponent: () => import('./pages/new-app').then((m) => m.NewAppPage) },
      { path: 'apps/:app/conectar', canActivate: [admin], loadComponent: () => import('./pages/connect').then((m) => m.ConnectPage) },
      { path: 'apps/:app', loadComponent: () => import('./pages/app-detail').then((m) => m.AppDetailPage) },
      { path: 'backups', loadComponent: () => import('./pages/backups').then((m) => m.BackupsPage) },
      { path: 'estado', loadComponent: () => import('./pages/status').then((m) => m.StatusPage) },
      { path: 'seguridad', loadComponent: () => import('./pages/security').then((m) => m.SecurityPage) },
      { path: 'auditoria', loadComponent: () => import('./pages/audit').then((m) => m.AuditPage) },
      { path: 'servidor', canActivate: [admin], loadComponent: () => import('./pages/server').then((m) => m.ServerPage) },
      { path: 'usuarios', canActivate: [admin], loadComponent: () => import('./pages/users').then((m) => m.UsersPage) },
      { path: 'accesos', canActivate: [admin], loadComponent: () => import('./pages/access').then((m) => m.AccessPage) },
    ],
  },
  { path: '**', redirectTo: '' },
];
