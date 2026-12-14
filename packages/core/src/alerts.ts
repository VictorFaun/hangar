/**
 * Alertas por Telegram y email (especificación 12). Los secretos (token del bot y contraseña SMTP)
 * se leen de /etc/hangar/secrets; nunca van en server.yml ni en los mensajes.
 */
import type { AlertChannel, ServerConfig } from './config/types';
import { HangarError } from './errors';
import { readText } from './fsx';
import type { Sys } from './sys';

export interface Alert {
  subject: string;
  lines: string[];
}

export interface AlertDelivery {
  channel: 'telegram' | 'email';
  ok: boolean;
  error?: string;
}

const TELEGRAM_MAX = 4000;

export function alertChannel(server: ServerConfig): AlertChannel {
  return server.alerts?.channel ?? 'none';
}

async function secret(sys: Sys, name: string): Promise<string | undefined> {
  const v = (await readText(sys.paths.secretFile(name)))?.trim();
  return v ? v : undefined;
}

function formatText(server: ServerConfig, alert: Alert): string {
  return [`[hangar ${server.server.name}] ${alert.subject}`, '', ...alert.lines].join('\n');
}

async function sendTelegram(sys: Sys, server: ServerConfig, alert: Alert): Promise<void> {
  const chatId = server.alerts?.telegram?.chat_id;
  if (!chatId) throw new HangarError('falta alerts.telegram.chat_id en server.yml');
  const token = await secret(sys, 'telegram.token');
  if (!token) throw new HangarError(`falta el token del bot en ${sys.paths.secretFile('telegram.token')}`);
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(token)) throw new HangarError('el token de Telegram no tiene el formato <número>:<clave>');
  let text = formatText(server, alert);
  if (text.length > TELEGRAM_MAX) text = `${text.slice(0, TELEGRAM_MAX - 20)}\n… (recortado)`;
  const res = await sys.net.fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    // La respuesta de Telegram no incluye el token; se muestra su descripción.
    const body = (await res.json().catch(() => ({}))) as { description?: string };
    throw new HangarError(`Telegram respondió ${res.status}: ${body.description ?? 'sin detalle'}`);
  }
}

async function sendEmail(sys: Sys, server: ServerConfig, alert: Alert): Promise<void> {
  const e = server.alerts?.email;
  if (!e) throw new HangarError('falta el bloque alerts.email en server.yml');
  const port = e.smtp_port ?? 587;
  const password = e.smtp_user ? await secret(sys, 'smtp.password') : undefined;
  if (e.smtp_user && !password) throw new HangarError(`falta la contraseña SMTP en ${sys.paths.secretFile('smtp.password')}`);
  await sys.net.sendMail({
    host: e.smtp_host,
    port,
    secure: e.smtp_secure ?? port === 465,
    ...(e.smtp_user ? { user: e.smtp_user, password: password! } : {}),
    from: e.from,
    to: e.to,
    subject: `[hangar ${server.server.name}] ${alert.subject}`,
    text: formatText(server, alert),
  });
}

/**
 * Envía la alerta por los canales configurados. No lanza: devuelve el resultado de cada canal,
 * así un canal caído no impide usar el otro.
 */
export async function sendAlert(sys: Sys, server: ServerConfig, alert: Alert): Promise<AlertDelivery[]> {
  const channel = alertChannel(server);
  const channels: ('telegram' | 'email')[] = channel === 'both' ? ['telegram', 'email'] : channel === 'none' ? [] : [channel];
  const out: AlertDelivery[] = [];
  for (const c of channels) {
    if (sys.dryRun) {
      sys.log.info(`[dry-run] enviaría la alerta por ${c}: ${alert.subject}`);
      out.push({ channel: c, ok: true });
      continue;
    }
    try {
      await (c === 'telegram' ? sendTelegram(sys, server, alert) : sendEmail(sys, server, alert));
      out.push({ channel: c, ok: true });
    } catch (e) {
      out.push({ channel: c, ok: false, error: (e as Error).message });
    }
  }
  return out;
}

/** `hangar alert test`. */
export async function alertTest(sys: Sys, server: ServerConfig): Promise<AlertDelivery[]> {
  if (alertChannel(server) === 'none') throw new HangarError('alerts.channel es none: configura telegram, email o both en server.yml');
  return sendAlert(sys, server, {
    subject: 'alerta de prueba',
    lines: [`Si lees esto, las alertas de ${server.server.name} funcionan.`, `Enviada por ${sys.actor} el ${sys.now().toISOString()}.`],
  });
}
