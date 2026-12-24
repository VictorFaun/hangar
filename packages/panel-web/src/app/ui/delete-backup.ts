import { inject, Injectable } from '@angular/core';
import { Api, unitPath } from '../api';
import { ago } from '../format';
import type { BackupFile } from '../types';
import { Dialogs } from './dialogs';

const REF = /^([a-z][a-z0-9-]*)(?:\/([a-z][a-z0-9]*))?@([a-z][a-z0-9-]*)$/;

/** Eliminar un respaldo (D-124): confirmar, código TOTP y, en un entorno protegido, el nombre de la app. */
@Injectable({ providedIn: 'root' })
export class DeleteBackup {
  private readonly api = inject(Api);
  private readonly dialogs = inject(Dialogs);

  /** Devuelve false si se canceló. `files` son los respaldos a la vista, para avisar si es el último. */
  async run(f: BackupFile, files: BackupFile[]): Promise<boolean> {
    const m = REF.exec(f.ref);
    if (!m) throw new Error(`entorno inválido: ${f.ref}`);
    const [, app, component, env] = m as unknown as [string, string, string | undefined, string];
    const prot = (await this.api.env(app, env, component)).config['protected'] === true;
    const isDb = f.file.endsWith('.sql.gz');
    const last = isDb && files.filter((x) => x.ref === f.ref && x.file.endsWith('.sql.gz')).length === 1;
    const ok = await this.dialogs.confirm({
      title: `Eliminar ${f.file}`,
      body: `Borra del servidor este respaldo de ${f.ref} (${ago(f.at)}). No se puede deshacer. Pide tu código TOTP.`,
      points: [
        ...(last ? [{ text: `Es el único respaldo de la base de ${f.ref}: te quedas sin ninguno en el servidor.`, warn: true }] : []),
        ...(f.kind !== 'snapshot' ? [{ text: 'Si tienes copia externa, también se borra de ahí en el próximo respaldo.', warn: true }] : []),
      ],
      detail: `hangar backup delete ${f.ref} ${f.kind} ${f.file}`,
      confirmText: 'Eliminar',
      danger: true,
      icon: 'trash',
      ...(prot ? { typeToConfirm: app } : {}),
    });
    if (!ok) return false;
    const r = await this.api.send('DELETE', `/api/backups/${unitPath(app, env, component)}`, { kind: f.kind, file: f.file, ...(prot ? { confirm: app } : {}) }, `Eliminar un respaldo de ${f.ref} necesita tu código TOTP.`);
    return r !== undefined;
  }
}
