// All clients share the same scoped, rate-limited dispatch and confirmation path.
import { GET as read, POST as write } from '../route'
export const GET=read
export const POST=write
