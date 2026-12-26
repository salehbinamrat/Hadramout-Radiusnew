import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'node:crypto';

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1', 'localhost']);

function safeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function extractRestSecret(request: NextRequest): string | null {
  const direct = request.headers.get('x-radius-rest-secret')?.trim();
  if (direct) return direct;

  const auth = request.headers.get('authorization')?.trim();
  if (!auth) return null;

  if (auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim() || null;
  }

  if (auth.toLowerCase().startsWith('basic ')) {
    try {
      const decoded = Buffer.from(auth.slice(6).trim(), 'base64').toString('utf8');
      const idx = decoded.indexOf(':');
      if (idx >= 0) {
        return decoded.slice(idx + 1) || null;
      }
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * FreeRADIUS's rlm_rest calls the /api/radius/* hooks directly on
 * http://localhost:3001 (freeradius-config/mods-available/rest). Public
 * traffic reaches the same routes only through nginx, which always sets
 * X-Real-IP / X-Forwarded-For to the client address. So a request is a
 * genuine local hook call only when every forwarded address is loopback.
 *
 * Defense-in-Depth (Phase 40): When RADIUS_REST_SECRET is configured in the
 * environment, the caller MUST also present the matching shared secret via
 * X-Radius-Rest-Secret, Authorization: Bearer <secret>, or HTTP Basic password.
 * When RADIUS_REST_SECRET is unset, existing local deployments continue working
 * seamlessly without breaking backward compatibility.
 */
export function isLocalHookCall(
  request: NextRequest,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const forwarded = request.headers.get('x-forwarded-for');
  const real = request.headers.get('x-real-ip');
  const addresses = [real, ...(forwarded ? forwarded.split(',') : [])]
    .map((v) => v?.trim())
    .filter((v): v is string => !!v);

  // Any forwarded/proxy header present MUST resolve exclusively to loopback.
  if (addresses.length > 0 && !addresses.every((a) => LOOPBACK.has(a))) {
    return false;
  }

  // Optional shared secret check (Defense-in-Depth against direct port 3001 exposure).
  const expectedSecret = env.RADIUS_REST_SECRET?.trim();
  if (expectedSecret) {
    const provided = extractRestSecret(request);
    if (!provided || !safeEquals(provided, expectedSecret)) {
      return false;
    }
  }

  return true;
}

export function rejectNonLocal(request: NextRequest): NextResponse | null {
  if (isLocalHookCall(request)) return null;
  return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
}
