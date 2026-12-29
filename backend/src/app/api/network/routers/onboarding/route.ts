import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { localServers } from '@/server/services/network/direct-radius';

export async function GET() {
  const check=await requireGlobalOperation(requirePermission('routers.manage'));
  if(!check.authorized) return check.response;
  return Response.json({servers:localServers(),deployment:process.env.RADIUSPLUS_DEPLOYMENT_MODE||'unspecified'},
    {headers:{'Cache-Control':'private, no-store'}});
}
