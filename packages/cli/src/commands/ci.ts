import type { Command } from 'commander';
import { appKeys, ciConfig, ciSetup, InvalidInputError, type CiConfigInput, listDeployKeys, loadConfig, parseRef, RE, rotateKeys, SCOPES, type Scope } from '@hangar/core';
import { cliSys, readStdin, type GlobalOptions } from '../context';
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

  ci.command('config')
    .argument('<unidad>', '<app> o <proyecto>/<componente>')
    .description('Muestra o cambia cómo compila GitHub la unidad y desde qué rama despliega cada entorno')
    .option('--build <true|false>', 'web: false si el repo trae la carpeta ya compilada')
    .option('--build-command <comando>', 'web: comando de build (por defecto npm run build)')
    .option('--output <carpeta>', 'web: carpeta compilada (por defecto www; Vite: dist)')
    .option('--working-directory <carpeta>', 'carpeta del repo con el package.json (por defecto la raíz)')
    .option('--test-command <comando>', 'API: comando de pruebas (por defecto npm test --if-present)')
    .option('--node <versión>', 'web: versión de Node para compilar')
    .option('--branch <entorno=rama>', 'rama de un entorno (se puede repetir; rama vacía la quita)', (v: string, acc: string[]) => [...acc, v], [] as string[])
    .option('--reset <campo>', 'vuelve un campo de ci al valor por defecto (se puede repetir)', (v: string, acc: string[]) => [...acc, v], [] as string[])
    .option('--stdin', 'lee los cambios en JSON de la entrada estándar: {"ci":{...},"node":"22","branches":{"prod":"main"}}')
    .option('--dry-run', 'valida y muestra el resultado sin guardar')
    .action(
      action(async (refText: string, _o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<
          GlobalOptions & { dryRun?: boolean; build?: string; buildCommand?: string; output?: string; workingDirectory?: string; testCommand?: string; node?: string; branch: string[]; reset: string[]; stdin?: boolean }
        >();
        const { sys, out } = cliSys(g);
        let input: CiConfigInput;
        if (g.stdin) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(await readStdin());
          } catch {
            throw new InvalidInputError('la entrada estándar no es JSON válido');
          }
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new InvalidInputError('se espera un objeto JSON');
          const p = parsed as Record<string, unknown>;
          for (const k of Object.keys(p)) if (!['ci', 'node', 'branches'].includes(k)) throw new InvalidInputError(`campo desconocido: ${k}`);
          const isObj = (v: unknown) => v === undefined || (typeof v === 'object' && v !== null && !Array.isArray(v));
          if (!isObj(p.ci) || !isObj(p.branches)) throw new InvalidInputError('ci y branches deben ser objetos');
          input = p as CiConfigInput;
        } else {
          const ciIn: NonNullable<CiConfigInput['ci']> = {};
          if (g.build !== undefined) {
            if (g.build !== 'true' && g.build !== 'false') throw new InvalidInputError('--build recibe true o false');
            ciIn.build = g.build === 'true';
          }
          if (g.buildCommand !== undefined) ciIn.build_command = g.buildCommand;
          if (g.output !== undefined) ciIn.output = g.output;
          if (g.workingDirectory !== undefined) ciIn.working_directory = g.workingDirectory;
          if (g.testCommand !== undefined) ciIn.test_command = g.testCommand;
          for (const k of g.reset) {
            if (!['build', 'build_command', 'output', 'working_directory', 'test_command'].includes(k)) throw new InvalidInputError(`--reset: campo desconocido "${k}"`);
            (ciIn as Record<string, null>)[k] = null;
          }
          const branches: Record<string, string> = {};
          for (const b of g.branch) {
            const i = b.indexOf('=');
            if (i <= 0) throw new InvalidInputError(`--branch espera entorno=rama: "${b}"`);
            branches[b.slice(0, i)] = b.slice(i + 1);
          }
          input = {
            ...(Object.keys(ciIn).length > 0 ? { ci: ciIn } : {}),
            ...(g.node !== undefined ? { node: g.node } : {}),
            ...(Object.keys(branches).length > 0 ? { branches } : {}),
          };
        }
        const r = await ciConfig(sys, await loadConfig(sys.paths), parseRef(refText), input);
        out.result(r, () => {
          const e = r.effective;
          const mark = (k: keyof typeof r.ci) => (r.ci[k] === undefined ? ' (por defecto)' : '');
          const lines = [`${r.ref} (${r.type === 'api' ? 'API' : 'web'}):`, `  carpeta del repo: ${e.working_directory}${mark('working_directory')}`, `  Node: ${r.node}`];
          if (r.type === 'api') lines.push(`  pruebas: ${e.test_command}${mark('test_command')}`);
          else {
            lines.push(`  compilar en GitHub: ${e.build ? 'sí' : 'no, el repo trae la carpeta compilada'}${mark('build')}`);
            if (e.build) lines.push(`  comando de build: ${e.build_command}${mark('build_command')}`);
            lines.push(`  carpeta compilada: ${e.output}${mark('output')}`);
          }
          lines.push('', 'Entornos:');
          for (const x of r.envs) lines.push(`  ${x.env}: ${x.branch ? `rama ${x.branch}` : 'sin rama'}${x.deploy === 'manual' ? ', manual' : ''}${x.protected ? ', protegido' : ''}`);
          if (r.changed) lines.push('', sys.dryRun ? 'Es válido (no se guardó: --dry-run).' : `Guardado. Genera el workflow de nuevo con: sudo hangar ci setup ${r.ref}`);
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
