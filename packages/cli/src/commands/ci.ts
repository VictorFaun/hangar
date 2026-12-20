import type { Command } from 'commander';
import { appKeys, ciSetup, InvalidInputError, listDeployKeys, loadConfig, parseRef, RE, rotateKeys, SCOPES, type Scope } from '@hangar/core';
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
          if (r.keys.app.length === 0) lines.push('', `Llaves: ${r.app} todavía no tiene llaves propias. Créalas con: sudo hangar ci keys ${r.app}`);
          if (r.last_deploy) lines.push('', `Último deploy desde GitHub: ${r.last_deploy.at.slice(0, 16).replace('T', ' ')} (${r.last_deploy.ref}, workflow revisión ${r.last_deploy.revision})`);
          for (const w of r.warnings) lines.push('', `Aviso: ${w}`);
          return lines.join('\n');
        });
        return 0;
      }),
    );

  ci.command('keys')
    .argument('<app>', 'app o proyecto')
    .option('-y, --yes', 'reemplaza sin preguntar las llaves que ya tenga la app')
    .description('Crea las llaves de deploy propias de una app y muestra las privadas una sola vez')
    .action(
      action(async (app: string, _o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<GlobalOptions & { yes?: boolean }>();
        const { sys, out } = cliSys(g);
        if (!RE.name.test(app)) throw new InvalidInputError(`app inválida: "${app}"`);
        let yes = Boolean(g.yes);
        if (!yes && !sys.dryRun && !g.json && isInteractive() && (await listDeployKeys(sys)).some((k) => k.app === app)) {
          yes = await confirm(`${app} ya tiene llaves. Las nuevas reemplazan a las actuales y sus deploys fallan hasta que actualices los secrets de su repo. ¿Seguir?`);
        }
        const r = await appKeys(sys, await loadConfig(sys.paths), app, { yes });
        out.result(r, () =>
          sys.dryRun
            ? `Se generarían las llaves standard y protected de ${r.app}.`
            : [
                `Llaves de ${r.app}${r.replaced ? ' (las anteriores ya no sirven)' : ''}. Solo sirven para desplegar ${r.app}. No se vuelven a mostrar:`,
                ...r.keys.map((k) => `\nSecret ${k.secret}${k.scope === 'protected' ? ' (en el environment production del repo)' : ' (del repo)'}:\n${k.privateKey ?? ''}`),
              ].join('\n'),
        );
        return 0;
      }),
    );

  ci.command('rotate-keys')
    .option('--scope <alcance>', 'standard o protected (por defecto las dos)')
    .option('-y, --yes', 'no pide confirmación')
    .description('Genera llaves de deploy del servidor nuevas y muestra las privadas una sola vez')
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
