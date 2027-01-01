import { activeAddresses, presencePlan, samplePlan, summarizeCoverage } from '@/server/services/presence';
import { readLiveSessionCounts } from '@/server/services/live-sessions';
import { resolveSessionOperatorScope } from '@/server/auth/resolve-operator-scope';
import type { OperatorScope } from '@/server/auth/tenant-scope';
import { getErrorMessage } from '@/lib/error-utils';
import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { prisma } from '@/server/db/client';
import { sendHealthReport } from '@/server/services/notifications/telegram.service';
import { workloadGuard } from '@/server/runtime/workload-guard';

interface SizeRow {
  size_mb: number | string | null;
}

interface CountRow {
  count: number | bigint | string;
}

interface StatusRow {
  Variable_name: string;
  Value: string;
}

// POST - Send unified database & operational health report to Telegram
export async function POST(_request: NextRequest) {
  try {
    const authCheck = await requirePermission('settings.edit');
    if (!authCheck.authorized) return authCheck.response;

    const scope=await resolveSessionOperatorScope(authCheck.session);
    if(scope.isDenied||!scope.isGlobal)return NextResponse.json({error:'التقرير الشامل للمدير العام فقط.'},{status:403});
    const settings = await prisma.telegramBackupSettings.findFirst({
      where: { enabled: true },
      orderBy: { createdAt: 'desc' },
    });

    if (!settings) {
      return NextResponse.json(
        { error: 'Telegram backup is not enabled or configured' },
        { status: 400 },
      );
    }

    const health = await getUnifiedHealthMetrics(scope);

    const result = await sendHealthReport(
      {
        botToken: settings.botToken,
        chatId: settings.chatId,
        topicId: settings.healthTopicId || undefined,
      },
      health,
    );

    if (!result.success) {
      return NextResponse.json(
        { error: result.error || 'Failed to send health report to Telegram' },
        { status: 500 },
      );
    }

    return NextResponse.json({
      success: true,
      message: 'Health report sent to Telegram successfully!',
    });
  } catch (error: unknown) {
    logError('[Telegram Send Health] Error:', error);
    return NextResponse.json(
      { error: getErrorMessage(error) || 'Failed to send health report' },
      { status: 500 },
    );
  }
}

async function sessionHealth(scope:OperatorScope){
  const now=new Date();
  const routers=await prisma.router.findMany({select:{id:true,name:true,ipAddress:true,nasname:true,isActive:true,authMode:true}});
  const plan=await presencePlan(prisma,routers,now);
  const [central,sample]=await Promise.all([
    readLiveSessionCounts(prisma,scope,null,activeAddresses(plan),now),samplePlan(plan).catch(()=>null),
  ]);
  const coverage=summarizeCoverage(plan,sample?.freshness??null,now);
  const labels={complete:'مكتمل',waiting:'لا توجد شبكات مرتبطة',partial:'جزئي',unavailable:'تعذّر التحقق',disconnected:'منقطع'};
  return {activeSessions:coverage.canCount?central.pppoe+central.hotspot+(sample?.sessions.length??0):undefined,
    coverage:labels[coverage.state as keyof typeof labels]+' · '+coverage.ready+' / '+coverage.linked};
}

async function getUnifiedHealthMetrics(scope:OperatorScope) {
  try {
    const [
      sizeResult,
      tableResult,
      connectionResult,
      uptimeResult,
      snapshot,
      totalUsers,
      activeUsers,
      pendingInvoices,
    ] = await Promise.all([
      prisma.$queryRaw<SizeRow[]>`
        SELECT ROUND(SUM(data_length + index_length) / 1024 / 1024, 2) AS size_mb
        FROM information_schema.TABLES
        WHERE table_schema = DATABASE()
      `,
      prisma.$queryRaw<CountRow[]>`
        SELECT COUNT(*) AS count
        FROM information_schema.TABLES
        WHERE table_schema = DATABASE()
      `,
      prisma.$queryRaw<StatusRow[]>`SHOW STATUS LIKE 'Threads_connected'`,
      prisma.$queryRaw<StatusRow[]>`SHOW STATUS LIKE 'Uptime'`,
      sessionHealth(scope),
      prisma.pppoeUser.count(),
      prisma.pppoeUser.count({ where: { status: 'active' } }),
      prisma.invoice.count({ where: { status: { in: ['PENDING', 'OVERDUE'] } } }),
    ]);

    const sizeMB = Number(sizeResult[0]?.size_mb ?? 0);
    const tableCount = Number(tableResult[0]?.count ?? 0);
    const connectionsNum = Number(connectionResult[0]?.Value ?? 0);
    const connections = String(connectionsNum);
    const uptimeSeconds = Number(uptimeResult[0]?.Value ?? 0);

    const days = Math.floor(uptimeSeconds / 86400);
    const hours = Math.floor((uptimeSeconds % 86400) / 3600);
    const uptime = `${days}d ${hours}h`;

    const issuesList: string[] = [];
    let status: 'healthy' | 'warning' | 'critical' = 'healthy';

    if (sizeMB > 5000) {
      status = 'critical';
      issuesList.push(`حجم قاعدة البيانات مرتفع جداً (${sizeMB} MB)`);
    } else if (sizeMB > 1000) {
      status = 'warning';
      issuesList.push(`حجم قاعدة البيانات يتجاوز 1 GB (${sizeMB} MB)`);
    }

    if (connectionsNum > 100) {
      status = 'critical';
      issuesList.push(`اتصالات قاعدة البيانات مرتفعة جداً (${connectionsNum})`);
    } else if (connectionsNum > 50) {
      if (status === 'healthy') status = 'warning';
      issuesList.push(`اتصالات قاعدة البيانات مرتفعة (${connectionsNum})`);
    }

    const saturatedLanes = workloadGuard
      .getTelemetry()
      .filter((lane) => lane.activeGlobal >= lane.maxGlobal);
    if (saturatedLanes.length > 0) {
      if (status === 'healthy') status = 'warning';
      issuesList.push(
        `مسارات الأحمال المشبعة: ${saturatedLanes.map((l) => l.labelAr).join('، ')}`,
      );
    }

    return {
      status,
      size: `${sizeMB} MB`,
      tables: tableCount,
      connections,
      uptime,
      ...snapshot,
      totalUsers,
      activeUsers,
      pendingInvoices,
      issues: issuesList.length > 0 ? issuesList.join(' | ') : undefined,
    };
  } catch (error) {
    logError('[Database Health] Error:', error);
    return {
      status: 'unknown',
      size: 'N/A',
      tables: 0,
      connections: 'N/A',
      uptime: 'N/A',
    };
  }
}
