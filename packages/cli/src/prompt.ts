/** Preguntas interactivas (solo con TTY). */
import { createInterface } from 'node:readline/promises';

export function isInteractive(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

export async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

/** Confirmación sí/no. Sin TTY devuelve false (se exige --yes). */
export async function confirm(question: string): Promise<boolean> {
  if (!isInteractive()) return false;
  const a = (await ask(`${question} [s/N] `)).toLowerCase();
  return a === 's' || a === 'si' || a === 'sí' || a === 'y' || a === 'yes';
}

/** Pregunta sin mostrar lo que se escribe (contraseñas). */
export async function askHidden(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const write = (rl as unknown as { _writeToOutput?: (s: string) => void })._writeToOutput;
  (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s: string) => {
    if (s.includes(question)) process.stdout.write(question);
  };
  try {
    const answer = await rl.question(question);
    process.stdout.write('\n');
    return answer;
  } finally {
    if (write) (rl as unknown as { _writeToOutput: typeof write })._writeToOutput = write;
    rl.close();
  }
}
