/**
 * Vista previa de un registro nuevo o editado (plan 2.2, asistente de nueva app, y 2.3,
 * POST /api/apps/preview): qué archivos, vhosts y bases crearía `apply`, sin cambiar nada,
 * y si los dominios ya apuntan al servidor.
 */
import type { ConfigModel } from './config/load';
import type { ResolvedEnv } from './config/types';
import { ForbiddenError } from './errors';
import { renderNewApp, withFreeNames, type NewAppSpec } from './newapp';
import { checkDomains, dnsCheckEnabled, serverAddresses, type DnsCheck } from './dns';
import { apply } from './provision/apply';
import { modelWithRegistry } from './registry';
import { withSys, type Change, type Sys } from './sys';

export interface RegistryPreview {
  app: string;
  /** Cambios que haría `apply`, en orden, con su diff cuando es un archivo. */
  changes: Change[];
  /** Dominios del registro y si apuntan al servidor (vacío si `dns.check: false`). */
  dns: DnsCheck[];
  /** IP a la que deben apuntar los registros A. */
  ip?: string;
  /** El registro agrega, quita o cambia dominios respecto del actual. */
  domainsChanged: boolean;
  /** Error de `apply` en seco, si lo hubo (por ejemplo, un puerto ocupado). */
  applyError?: string;
}

function unitDomains(u: ResolvedEnv): string[] {
  return [...(u.domain ? [u.domain] : []), ...u.aliases];
}

export function appDomains(model: ConfigModel, app: string): string[] {
  const a = model.apps.get(app);
  return a ? [...new Set(a.units.flatMap(unitDomains))].sort() : [];
}

/** Muestra lo que haría guardar `text` como registro de `app` y aplicarlo. Valida el texto. */
export async function previewRegistry(sys: Sys, model: ConfigModel, app: string, text: string): Promise<RegistryPreview> {
  const next = modelWithRegistry(model, app, text);
  const domains = appDomains(next, app);
  const before = appDomains(model, app);
  const domainsChanged = domains.join(' ') !== before.join(' ');
  const dns = dnsCheckEnabled(model.server) ? await checkDomains(sys, model.server, domains) : [];
  // La comprobación de DNS se informa aparte: el apply en seco no se corta por ella.
  const dry = withSys(sys, { dryRun: true, changes: [] });
  const noDns: ConfigModel = { ...next, server: { ...next.server, dns: { ...next.server.dns, check: false } } };
  let applyError: string | undefined;
  try {
    await apply(dry, noDns, { app });
  } catch (e) {
    applyError = (e as Error).message;
  }
  const ip = serverAddresses(sys, model.server)[0];
  return { app, changes: dry.changes, dns, ...(ip ? { ip } : {}), domainsChanged, ...(applyError ? { applyError } : {}) };
}

/** `hangar new --preview`: el registro que se escribiría y lo que haría aplicarlo. */
export async function previewNewApp(sys: Sys, model: ConfigModel, spec: NewAppSpec): Promise<RegistryPreview & { text: string; notes?: string[] }> {
  if (model.apps.has(spec.name)) throw new ForbiddenError(`ya existe el registro de "${spec.name}"`);
  renderNewApp(spec);
  const free = await withFreeNames(sys, model, spec);
  const text = renderNewApp(free.spec);
  return { ...(await previewRegistry(sys, model, spec.name, text)), text, ...(free.notes.length > 0 ? { notes: free.notes } : {}) };
}
