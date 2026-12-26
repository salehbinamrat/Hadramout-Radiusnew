import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import type { z } from 'zod';

export type ParsedBodyResult<T> =
  | { ok: true; data: T }
  | { ok: false; response: NextResponse };

/**
 * Parse and validate a JSON request body with a Zod schema.
 * Returns a consistent 400 Arabic/structured JSON response on invalid payloads (CWE-20).
 */
export async function parseJsonBody<TSchema extends z.ZodTypeAny>(
  request: Request,
  schema: TSchema,
  fallbackError = 'بيانات الطلب غير صالحة',
): Promise<ParsedBodyResult<z.infer<TSchema>>> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { success: false, error: 'صيغة JSON غير صالحة في جسم الطلب' },
        { status: 400 },
      ),
    };
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    return {
      ok: false,
      response: NextResponse.json(
        {
          success: false,
          error: firstIssue?.message || fallbackError,
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
        { status: 400 },
      ),
    };
  }

  return { ok: true, data: parsed.data };
}

/**
 * Constant-time comparison for API / Cron shared secrets (prevents timing attacks).
 */
export function timingSafeSecretEqual(provided: string | null | undefined, expected: string | undefined): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
