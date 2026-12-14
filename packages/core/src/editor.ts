/** Abre un archivo en el editor de la persona (vars edit). */
import { execa } from 'execa';
import { HangarError } from './errors';

/** Comando del editor: $VISUAL, $EDITOR o nano. Se separa por espacios (por ejemplo "code -w"); nunca pasa por un shell. */
export function editorCommand(env: NodeJS.ProcessEnv = process.env): [string, string[]] {
  const raw = (env.VISUAL || env.EDITOR || 'nano').trim();
  const [file, ...args] = raw.split(/\s+/);
  return [file!, args];
}

export async function openEditor(file: string): Promise<void> {
  const [cmd, args] = editorCommand();
  const r = await execa(cmd, [...args, file], { stdio: 'inherit', reject: false });
  if (r.exitCode !== 0) throw new HangarError(`el editor (${cmd}) terminó con error`);
}
