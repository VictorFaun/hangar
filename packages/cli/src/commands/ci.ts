import type { Command } from 'commander';
import { ciSetup, InvalidInputError, loadConfig, parseRef, rotateKeys, SCOPES, type Scope } from '@hangar/core';
import { cliSys, type GlobalOptions } from '../context';
import { confirm, isInteractive } from '../prompt';
import { action } from '../run';

export function registerCiCommands(program: Command): void {
  const ci = program.command('ci').description('GitHub Actions: secrets, environments y llaves de deploy');

  ci.command('setup')
    .argument('<unidad>', '<app>, <proyecto> o <proyecto>/<componente>')
    .description('Muestra qué crear en el repo de GitHub y el workflow a agregar')
    .action(
      action(async (refText: string, _o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<GlobalOptions>());
        const r = await ciSetup(sys, await loadConfig(sys.paths), parseRef(refText));
        out.result(r, () => {
          const lines = [`Repo de GitHub: ${r.repo ?? '(sin repo en el registro)'}`, '', '1. Environments del repo:'];
          for (const e of r.environments) lines.push(`   - ${e.name}: ${e.note}`);
          lines.push('', '2. Secrets (pueden ser de organización, salvo el protegido):');
          for (const s of r.secrets) lines.push(`   - ${s.name}${s.scope === 'production' ? ' [environment production]' : ''}: ${s.note}${s.value ? `\n       valor: ${s.value}` : ''}`);
          lines.push('', '   Para crearlos con la CLI gh, desde el repo de hangar:', `   ${r.command}`);
          for (const u of r.units) {
            lines.push('', `3. Workflow ${u.file} (${u.ref}): copia el archivo completo en el repo de la app`, '', ...u.yaml.trimEnd().split('\n').map((l) => `   ${l}`));
            if (u.manualEnvs.length > 0) lines.push('', `   Entornos manuales (Run workflow con el entorno): ${u.manualEnvs.join(', ')}`);
            if (u.protectedEnvs.length > 0) lines.push(`   Entornos protegidos (piden aprobación): ${u.protectedEnvs.join(', ')}`);
          }
          for (const w of r.warnings) lines.push('', `Aviso: ${w}`);
          return lines.join('\n');
        });
        return 0;
      }),
    );

  ci.command('rotate-keys')
    .option('--scope <alcance>', 'standard o protected (por defecto las dos)')
    .option('-y, --yes', 'no pide confirmación')
    .description('Genera llaves de deploy nuevas y muestra las privadas una sola vez')
    .action(
      action(async (opts: { scope?: string }, cmd: Command) => {
        const g = cmd.optsWithGlobals<GlobalOptions & { yes?: boolean }>();
        const { sys, out } = cliSys(g);
        if (opts.scope && !SCOPES.includes(opts.scope as Scope)) throw new InvalidInputError(`alcance inválido: ${opts.scope}`);
        const scopes = opts.scope ? [opts.scope as Scope] : SCOPES;
        let yes = Boolean(g.yes);
        if (!yes && !sys.dryRun && !g.json && isInteractive()) {
          yes = await confirm(`Las llaves ${scopes.join(' y ')} actuales dejarán de servir hasta que actualices los secrets de GitHub. ¿Seguir?`);
        }
        const r = await rotateKeys(sys, await loadConfig(sys.paths), scopes, { yes });
        out.result(r, () =>
          sys.dryRun
            ? `Se generarían llaves nuevas para: ${r.map((k) => k.scope).join(', ')}.`
            : r
                .map((k) => `Llave ${k.scope}: copia esta privada al secret ${k.secret}${k.scope === 'protected' ? ' del environment production de cada repo' : ''} (no se vuelve a mostrar):\n${k.privateKey}`)
                .join('\n'),
        );
        return 0;
      }),
    );
}
