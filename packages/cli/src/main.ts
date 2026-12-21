import { Command } from 'commander';
import { VERSION } from '@hangar/core';
import { registerAppCommands } from './commands/apps';
import { registerBasicAuthCommands } from './commands/basicauth';
import { registerCiCommands } from './commands/ci';
import { registerConfigCommands } from './commands/config';
import { registerDbCommands } from './commands/db';
import { registerDeployCommands } from './commands/deploy';
import { registerInsightCommands } from './commands/insights';
import { registerOpsCommands } from './commands/ops';
import { registerPanelCommands } from './commands/panel';
import { registerRegistryCommands } from './commands/registry';
import { registerSecretCommands } from './commands/secret';
import { registerSecurityCommands } from './commands/security';
import { registerSystemCommands } from './commands/system';

const program = new Command();
program
  .name('hangar')
  .description('Hangar (by The Difference): despliegue de webs y APIs en tu VPS')
  .version(VERSION, '-v, --version', 'muestra la versión')
  .option('--json', 'salida en JSON estable')
  .helpOption('-h, --help', 'muestra la ayuda')
  .addHelpCommand('help [comando]', 'muestra la ayuda de un comando')
  .showHelpAfterError('(usa --help para ver las opciones)')
  .configureOutput({
    outputError: (str, write) => write(str.replace(/^error: /, 'error: ')),
  })
  .exitOverride((err) => {
    if (err.code === 'commander.helpDisplayed' || err.code === 'commander.version' || err.code === 'commander.help') process.exit(0);
    process.exit(2);
  });

registerConfigCommands(program);
registerRegistryCommands(program);
registerAppCommands(program);
registerDeployCommands(program);
registerDbCommands(program);
registerBasicAuthCommands(program);
registerCiCommands(program);
registerSecretCommands(program);
registerSecurityCommands(program);
registerOpsCommands(program);
registerInsightCommands(program);
registerPanelCommands(program);
registerSystemCommands(program);

await program.parseAsync(process.argv);
