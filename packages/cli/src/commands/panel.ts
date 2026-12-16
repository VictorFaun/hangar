import type { Command } from 'commander';
import QRCode from 'qrcode';
import { audited, ForbiddenError, InvalidInputError, openPanelStore, ROLES, type PanelRole, type Sys } from '@hangar/core';
import { cliSys, type GlobalOptions } from '../context';
import { askHidden, confirm, isInteractive } from '../prompt';
import { action } from '../run';

type Opts = GlobalOptions & { role?: string; passwordStdin?: boolean; yes?: boolean };

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(Buffer.from(c as Buffer));
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}

/** Contraseña por --password-stdin o preguntada dos veces sin mostrarla. */
async function password(g: Opts): Promise<string> {
  if (g.passwordStdin) return readStdin();
  if (!isInteractive()) throw new InvalidInputError('sin terminal usa --password-stdin');
  const a = await askHidden('Contraseña (mínimo 12 caracteres): ');
  const b = await askHidden('Repite la contraseña: ');
  if (a !== b) throw new InvalidInputError('las contraseñas no coinciden');
  return a;
}

function requireRoot(sys: Sys): void {
  if (!sys.isRoot) throw new ForbiddenError('la administración de usuarios del panel se hace como root (sudo hangar panel …)');
}

async function showTotp(out: ReturnType<typeof cliSys>['out'], username: string, t: { secret: string; uri: string }): Promise<void> {
  const qr = await QRCode.toString(t.uri, { type: 'terminal', small: true, errorCorrectionLevel: 'M' });
  out.info(
    [
      `Escanea este código con tu app de autenticación (Google Authenticator, Authy…) para ${username}.`,
      'Se muestra una sola vez: no lo guardes en ningún otro lado.',
      '',
      qr,
      `Si no puedes escanearlo, ingresa a mano este secreto: ${t.secret.replace(/(.{4})/g, '$1 ').trim()}`,
    ].join('\n'),
  );
}

export function registerPanelCommands(program: Command): void {
  const panel = program.command('panel').description('Panel web (Etapa 2): usuarios y accesos');
  const user = panel.command('user').description('Usuarios del panel');

  user
    .command('add')
    .description('Crea un usuario y muestra el QR de su 2FA')
    .argument('<usuario>')
    .option('--role <rol>', `rol: ${ROLES.join(', ')}`, 'lector')
    .option('--password-stdin', 'lee la contraseña de la entrada estándar')
    .action(
      action(async (username: string, _o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<Opts>();
        const { sys, out } = cliSys(g);
        requireRoot(sys);
        const role = g.role as PanelRole;
        if (!ROLES.includes(role)) throw new InvalidInputError(`rol inválido: ${g.role} (${ROLES.join(', ')})`);
        const pass = await password(g);
        const store = await openPanelStore(sys);
        try {
          const t = await audited(sys, 'panel user add', { user: username, role }, () => store.addUser(username, role, pass, sys.now()));
          if (g.json) out.result({ username, role, secret: t.secret, uri: t.uri }, () => '');
          else {
            await showTotp(out, username, t);
            out.info(`Usuario ${username} creado con rol ${role}.`);
          }
        } finally {
          store.close();
        }
        return 0;
      }),
    );

  user
    .command('list')
    .description('Usuarios con su rol, último acceso y bloqueos')
    .action(
      action(async (_o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<Opts>());
        requireRoot(sys);
        const store = await openPanelStore(sys);
        try {
          const rows = store.listUsers();
          out.result(rows, () =>
            out.table(
              rows.map((u) => ({ ...u, totp: u.totp_pending ? 'sin confirmar' : 'activo' })),
              [
                { key: 'username', label: 'USUARIO' },
                { key: 'role', label: 'ROL' },
                { key: 'totp', label: '2FA' },
                { key: 'last_login', label: 'ÚLTIMO ACCESO' },
                { key: 'locked_until', label: 'BLOQUEADO HASTA' },
              ],
            ),
          );
        } finally {
          store.close();
        }
        return 0;
      }),
    );

  user
    .command('remove')
    .description('Quita un usuario y cierra sus sesiones')
    .argument('<usuario>')
    .option('-y, --yes', 'no pide confirmación')
    .action(
      action(async (username: string, _o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<Opts>();
        const { sys, out } = cliSys(g);
        requireRoot(sys);
        if (!g.yes && !(isInteractive() && (await confirm(`¿Quitar el usuario ${username} del panel?`)))) {
          out.info('Cancelado (usa --yes para confirmar sin preguntar).');
          return 0;
        }
        const store = await openPanelStore(sys);
        try {
          await audited(sys, 'panel user remove', { user: username }, async () => store.removeUser(username));
          out.result({ removed: username }, () => `Usuario ${username} eliminado.`);
        } finally {
          store.close();
        }
        return 0;
      }),
    );

  user
    .command('reset-totp')
    .description('Genera un 2FA nuevo (por ejemplo, si perdió el celular) y cierra sus sesiones')
    .argument('<usuario>')
    .action(
      action(async (username: string, _o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<Opts>();
        const { sys, out } = cliSys(g);
        requireRoot(sys);
        const store = await openPanelStore(sys);
        try {
          const t = await audited(sys, 'panel user reset-totp', { user: username }, async () => store.resetTotp(username));
          if (g.json) out.result({ username, secret: t.secret, uri: t.uri }, () => '');
          else await showTotp(out, username, t);
        } finally {
          store.close();
        }
        return 0;
      }),
    );

  user
    .command('password')
    .description('Cambia la contraseña de un usuario y cierra sus sesiones')
    .argument('<usuario>')
    .option('--password-stdin', 'lee la contraseña de la entrada estándar')
    .action(
      action(async (username: string, _o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<Opts>();
        const { sys, out } = cliSys(g);
        requireRoot(sys);
        const pass = await password(g);
        const store = await openPanelStore(sys);
        try {
          await audited(sys, 'panel user password', { user: username }, () => store.setPassword(username, pass));
          out.result({ username }, () => `Contraseña de ${username} cambiada.`);
        } finally {
          store.close();
        }
        return 0;
      }),
    );

  panel
    .command('events')
    .description('Accesos al panel: logins, fallos y bloqueos')
    .option('-n, --limit <n>', 'cuántos eventos', '50')
    .action(
      action(async (_o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<Opts & { limit: string }>();
        const { sys, out } = cliSys(g);
        requireRoot(sys);
        const store = await openPanelStore(sys);
        try {
          const rows = store.events(Number(g.limit) || 50);
          out.result(rows, () =>
            out.table(rows as unknown as Record<string, unknown>[], [
              { key: 'ts', label: 'FECHA (UTC)' },
              { key: 'username', label: 'USUARIO' },
              { key: 'ip', label: 'IP' },
              { key: 'event', label: 'EVENTO' },
              { key: 'detail', label: 'DETALLE' },
            ]),
          );
        } finally {
          store.close();
        }
        return 0;
      }),
    );
}
