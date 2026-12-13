/** Funciones que usa install.sh una vez que el runtime de Node está instalado. */
import { readFile } from 'node:fs/promises';
import { InvalidInputError } from './errors';
import { parseServerYaml } from './config/load';
import { formatIssue } from './config/source';
import type { ServerConfig } from './config/types';

/**
 * Valida un server.yml y devuelve líneas `CLAVE=valor` para el instalador.
 * Todos los valores ya pasaron por las expresiones del schema, así que no tienen
 * saltos de línea ni caracteres de shell peligrosos; el instalador igual los lee sin eval.
 */
export async function installerConfig(file: string): Promise<{ server: ServerConfig; lines: string[] }> {
  const text = await readFile(file, 'utf8');
  const { server, issues } = parseServerYaml(file, text);
  const errors = issues.filter((i) => i.level === 'error');
  if (!server || errors.length > 0) throw new InvalidInputError(`server.yml inválido:\n${errors.map(formatIssue).join('\n')}`);
  const s = server.server;
  const lines = [
    `SERVER_NAME=${s.name}`,
    `ADMIN_USER=${s.admin_user}`,
    `SSH_PORT=${s.ssh_port ?? 22}`,
    `EMAIL=${s.email}`,
    `TIMEZONE=${s.timezone}`,
    `MODULE_MYSQL=${server.modules?.mysql === false ? 'false' : 'true'}`,
    ...(s.admin_keys ?? []).map((k) => `ADMIN_KEY=${k}`),
  ];
  return { server, lines };
}
