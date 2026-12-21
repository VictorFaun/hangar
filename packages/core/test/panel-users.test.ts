import { describe, expect, it } from 'vitest';
import { ForbiddenError } from '../src/errors';
import { PanelStore } from '../src/panel/store';
import { addPanelUser, listPanelUsers, removePanelUser, resetPanelUserTotp, setPanelUserRole } from '../src/panel/users';

const now = new Date('2026-12-21T12:00:00Z');
const ana = { username: 'ana', ip: '100.64.0.1' };

async function storeWith(...users: [string, 'admin' | 'operador' | 'lector'][]): Promise<PanelStore> {
  const s = new PanelStore(':memory:');
  for (const [u, r] of users) await s.addUser(u, r, 'una clave larga', now);
  return s;
}

describe('usuarios del panel desde la web (D-114)', () => {
  it('siempre queda un admin y nadie se cambia a sí mismo', async () => {
    const s = await storeWith(['ana', 'admin'], ['bea', 'admin'], ['luis', 'lector']);
    expect(() => setPanelUserRole(s, ana, 'ana', 'lector', now)).toThrow(ForbiddenError);
    expect(() => removePanelUser(s, ana, 'ana', now)).toThrow(ForbiddenError);
    expect(() => resetPanelUserTotp(s, ana, 'ana', now)).toThrow(/propio usuario/);
    setPanelUserRole(s, ana, 'bea', 'operador', now);
    // ana queda como única admin: otro admin no puede quitarla ni bajarla.
    const bea = { username: 'bea', ip: 'x' };
    expect(() => setPanelUserRole(s, bea, 'ana', 'lector', now)).toThrow(/único admin/);
    expect(() => removePanelUser(s, bea, 'ana', now)).toThrow(/único admin/);
    removePanelUser(s, ana, 'luis', now);
    expect(listPanelUsers(s, ana, now).map((u) => [u.username, u.role, u.me])).toEqual([
      ['ana', 'admin', true],
      ['bea', 'operador', false],
    ]);
    expect(s.events().map((e) => e.event)).toEqual(['usuario-quitado', 'usuario-rol']);
  });

  it('valida usuario y rol, y no repite usuarios', async () => {
    const s = await storeWith(['ana', 'admin']);
    await expect(addPanelUser(s, ana, 'Eva', 'lector', 'una clave larga', now)).rejects.toThrow(/usuario inválido/);
    await expect(addPanelUser(s, ana, 'eva', 'root', 'una clave larga', now)).rejects.toThrow(/rol inválido/);
    await expect(addPanelUser(s, ana, 'eva', 'lector', 'corta', now)).rejects.toThrow(/al menos/);
    const t = await addPanelUser(s, ana, 'eva', 'lector', 'una clave larga', now);
    expect(t.uri).toContain('eva');
    await expect(addPanelUser(s, ana, 'eva', 'lector', 'una clave larga', now)).rejects.toThrow(/ya existe/);
    expect(listPanelUsers(s, ana, now).find((u) => u.username === 'eva')).toMatchObject({ totp_pending: true, locked: false });
  });
});
