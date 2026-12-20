/**
 * Revisión del workflow con que llegó el último deploy de cada unidad (D-107), en
 * /var/lib/hangar/workflows.json. La escribe ci-gate (como hangar-apps) y la leen doctor y el panel
 * para avisar cuándo el workflow de una app quedó antiguo. Es un archivo propio: no cambia el
 * formato de state.json.
 */
import { WORKFLOW_REVISION } from './ci';
import { readText, writeFile } from './fsx';
import type { Sys } from './sys';

export interface WorkflowRecord {
  revision: number;
  repo: string;
  at: string;
}

export async function readWorkflowRecords(sys: Sys): Promise<Record<string, WorkflowRecord>> {
  const text = await readText(sys.paths.workflowsFile);
  if (!text?.trim()) return {};
  try {
    const data = JSON.parse(text) as unknown;
    return data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, WorkflowRecord>) : {};
  } catch {
    return {};
  }
}

/**
 * Anota la revisión para cada unidad del deploy. Dos deploys a la vez pueden pisarse la lectura:
 * se pierde a lo más una anotación, que vuelve en el próximo deploy de esa app.
 */
export async function recordWorkflow(sys: Sys, refs: string[], rec: { revision: number; repo: string }): Promise<void> {
  const all = await readWorkflowRecords(sys);
  const at = sys.now().toISOString();
  for (const ref of refs) all[ref] = { revision: rec.revision, repo: rec.repo, at };
  await writeFile(sys, sys.paths.workflowsFile, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o660 });
}

/** Unidades cuyo último deploy llegó con un workflow anterior al que genera esta versión. */
export async function outdatedWorkflows(sys: Sys): Promise<string[]> {
  const all = await readWorkflowRecords(sys);
  return Object.entries(all)
    .filter(([, r]) => typeof r.revision === 'number' && r.revision < WORKFLOW_REVISION)
    .map(([ref]) => ref)
    .sort();
}
