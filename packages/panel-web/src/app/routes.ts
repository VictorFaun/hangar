import { inject } from '@angular/core';
import { type CanActivateFn, Router, type Routes } from '@angular/router';
import { Api, Session } from './api';

/** Exige sesión (pregunta a la API una vez al cargar). */
const authed: CanActivateFn = async () => {
  const session = inject(Session);
  if (!session.checked()) await inject(Api).loadMe();
  return session.me() ? true : inject(Router).createUrlTree(['/login']);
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
      { path: 'apps/:app', loadComponent: () => import('./pages/app-detail').then((m) => m.AppDetailPage) },
      { path: 'backups', loadComponent: () => import('./pages/backups').then((m) => m.BackupsPage) },
      { path: 'auditoria', loadComponent: () => import('./pages/audit').then((m) => m.AuditPage) },
      { path: 'accesos', canActivate: [admin], loadComponent: () => import('./pages/access').then((m) => m.AccessPage) },
    ],
  },
  { path: '**', redirectTo: '' },
];
