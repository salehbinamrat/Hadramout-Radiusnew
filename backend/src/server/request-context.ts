import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';

export interface RequestContext {
  requestId: string;
  tenantId?: string;
  actorId?: string;
}

const requestContextStorage = new AsyncLocalStorage<RequestContext>();

/**
 * Generates a compact, URL-safe correlation ID for HTTP requests or background jobs.
 */
export function generateRequestId(): string {
  return crypto.randomUUID();
}

/**
 * Returns the active request correlation context if called inside `runWithRequestContext`.
 */
export function getRequestContext(): RequestContext | undefined {
  return requestContextStorage.getStore();
}

/**
 * Convenience accessor for the active correlation `requestId`, or `undefined` outside a context.
 */
export function getRequestId(): string | undefined {
  return requestContextStorage.getStore()?.requestId;
}

/**
 * Executes an async or sync callback within an isolated `AsyncLocalStorage` request context.
 * All Pino logger calls executed inside `fn` automatically receive `requestId` (and optional metadata).
 */
export function runWithRequestContext<T>(
  context: Partial<RequestContext>,
  fn: () => T,
): T {
  const active: RequestContext = {
    requestId: context.requestId || generateRequestId(),
    ...(context.tenantId ? { tenantId: context.tenantId } : {}),
    ...(context.actorId ? { actorId: context.actorId } : {}),
  };
  return requestContextStorage.run(active, fn);
}
