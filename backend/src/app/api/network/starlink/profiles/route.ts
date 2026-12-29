import type { NextRequest } from 'next/server'
import { directory } from './directory'
export const runtime = 'nodejs'
export const GET = (req: NextRequest) => directory(req)
export const POST = GET
