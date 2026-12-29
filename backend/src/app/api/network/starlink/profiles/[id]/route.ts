import type { NextRequest } from 'next/server'
import { directory } from '../directory'
export const runtime = 'nodejs'
export const GET = async (req: NextRequest, ctx: { params: Promise<{ id: string }> }) =>
  directory(req, (await ctx.params).id)
export const PATCH = GET
export const DELETE = GET
