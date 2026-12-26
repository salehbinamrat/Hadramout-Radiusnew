import pino from 'pino';
import { getRequestContext } from '@/server/request-context';

const REDACT_PATHS = [
  'password',
  'secret',
  'token',
  'apiKey',
  'apiPassword',
  'privateKey',
  'clientPrivateKey',
  'authorization',
  'cookie',
  '*.password',
  '*.secret',
  '*.token',
  '*.apiKey',
  '*.apiPassword',
  '*.privateKey',
  '*.authorization',
  '*.cookie',
  'req.headers.authorization',
  'req.headers.cookie',
];

export const logger = pino({
  name: 'hadramout-radius-backend',
  level: process.env.LOG_LEVEL || (process.env.NODE_ENV === 'production' ? 'info' : 'debug'),
  redact: {
    paths: REDACT_PATHS,
    censor: '[REDACTED]',
  },
  timestamp: pino.stdTimeFunctions.isoTime,
  mixin() {
    const ctx = getRequestContext();
    if (!ctx) return {};
    return {
      requestId: ctx.requestId,
      ...(ctx.tenantId ? { tenantId: ctx.tenantId } : {}),
      ...(ctx.actorId ? { actorId: ctx.actorId } : {}),
    };
  },
});

export function createLogger(component: string) {
  return logger.child({ component });
}

function formatArgs(args: unknown[]): { msg: string; meta?: Record<string, unknown> } {
  if (args.length === 0) return { msg: '' };
  if (args.length === 1) {
    const first = args[0];
    if (typeof first === 'string') return { msg: first };
    if (first && typeof first === 'object') return { msg: 'event', meta: first as Record<string, unknown> };
    return { msg: String(first) };
  }
  const [first, ...rest] = args;
  const msg = typeof first === 'string' ? first : String(first);
  if (rest.length === 1 && rest[0] && typeof rest[0] === 'object' && !Array.isArray(rest[0])) {
    return { msg, meta: rest[0] as Record<string, unknown> };
  }
  return { msg, meta: { details: rest } };
}

export function logInfo(...args: unknown[]): void {
  const { msg, meta } = formatArgs(args);
  if (meta) logger.info(meta, msg);
  else logger.info(msg);
}

export function logDebug(...args: unknown[]): void {
  const { msg, meta } = formatArgs(args);
  if (meta) logger.debug(meta, msg);
  else logger.debug(msg);
}

export function logWarn(...args: unknown[]): void {
  const { msg, meta } = formatArgs(args);
  if (meta) logger.warn(meta, msg);
  else logger.warn(msg);
}

export function logError(...args: unknown[]): void {
  const { msg, meta } = formatArgs(args);
  if (meta) logger.error(meta, msg);
  else logger.error(msg);
}
