import type { NextRequest } from 'next/server';
import { rateLimit } from '@/server/middleware/rate-limit';
import { enrollmentOrigin, receiveCandidate, submission } from '@/server/services/network/site-enrollment';

const reply = (status:number,body='')=>new Response(body,{status,headers:{
  'Cache-Control':'private, no-store','Content-Type':'text/plain; charset=utf-8','X-Content-Type-Options':'nosniff',
}});

// Public, opt-in, one-way bootstrap. Only the exact TLS virtual host forwards requests here.
// Do not echo invalid bodies or report whether the site, gateway or invitation exists.
export async function POST(req:NextRequest) {
  const origin=enrollmentOrigin();
  const h=req.headers;
  if (!origin || h.get('host')!==new URL(origin).host || h.get('x-forwarded-proto')!=='https' ||
      new URL(req.url).search || h.has('authorization') || h.has('cookie') || h.has('origin')) return reply(404);
  if (await rateLimit(req,{max:24,windowMs:60000})) return reply(429);
  const size=Number(h.get('content-length'));
  if (!Number.isInteger(size) || size<1 || size>512 || h.has('content-encoding') ||
      h.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json') return reply(400);
  try {
    const text=await req.text();
    if (Buffer.byteLength(text)!==size) return reply(400);
    const input=submission.safeParse(JSON.parse(text));
    if (!input.success) return reply(400);
    const code=await receiveCandidate(input.data,origin);
    return code ? reply(200,code) : reply(404);
  } catch { return reply(400); }
}
