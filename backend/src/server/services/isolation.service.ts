import 'server-only'
import type { Prisma } from '@prisma/client';
import { usableRadiusIPv4 } from '@/server/network/radius-endpoint';
import { isValidIpv4Cidr } from '@/lib/image-magic';
import { logError } from '@/server/logger';
import { prisma } from '@/server/db/client';

// Cache pentru isolation settings
let isolationSettingsCache: {
  isolationEnabled: boolean;
  isolationIpPool: string;
  isolationServerIp?: string;
  isolationRateLimit: string;
  isolationRedirectUrl?: string;
  isolationAllowDns: boolean;
  isolationAllowPayment: boolean;
  gracePeriodDays: number;
  lastFetched: number;
} | null = null;

const CACHE_TTL = 5 * 60 * 1000; // 5 minutes cache

/**
 * Get isolation settings from database with caching
 */
export async function getIsolationSettings(fresh = false) {
  try {
    if (!fresh && isolationSettingsCache &&
        (Date.now() - isolationSettingsCache.lastFetched) < CACHE_TTL) {
      return isolationSettingsCache;
    }

    const company = await prisma.company.findFirst({
      select: {
        isolationEnabled: true,
        isolationIpPool: true,
        isolationServerIp: true,
        isolationRateLimit: true,
        isolationRedirectUrl: true,
        isolationAllowDns: true,
        isolationAllowPayment: true,
        gracePeriodDays: true,
      }
    });

    if (!company) {
      // Default settings if no company record
      const defaultSettings = {
        isolationEnabled: true,
        isolationIpPool: '192.168.200.0/24',
        isolationServerIp: undefined as string | undefined,
        isolationRateLimit: '64k/64k',
        isolationRedirectUrl: '',
        isolationAllowDns: true,
        isolationAllowPayment: true,
        gracePeriodDays: 0,
        lastFetched: Date.now(),
      };
      isolationSettingsCache = defaultSettings;
      return defaultSettings;
    }

    // Cache the settings
    isolationSettingsCache = {
      isolationEnabled: company.isolationEnabled ?? true,
      isolationIpPool: company.isolationIpPool ?? '192.168.200.0/24',
      isolationServerIp: company.isolationServerIp ?? undefined,
      isolationRateLimit: company.isolationRateLimit ?? '128k/128k',
      isolationRedirectUrl: company.isolationRedirectUrl ?? '',
      isolationAllowDns: company.isolationAllowDns ?? true,
      isolationAllowPayment: company.isolationAllowPayment ?? true,
      gracePeriodDays: company.gracePeriodDays ?? 0,
      lastFetched: Date.now(),
    };

    return isolationSettingsCache;
  } catch (error) {
    logError('[Isolation Settings] Error fetching settings:', error);
    
    const defaultSettings = {
      isolationEnabled: true,
      isolationIpPool: '192.168.200.0/24',
      isolationServerIp: undefined as string | undefined,
      isolationRateLimit: '128k/128k',
      isolationRedirectUrl: '',
      isolationAllowDns: true,
      isolationAllowPayment: true,
      gracePeriodDays: 0,
      lastFetched: Date.now(),
    };
    
    return defaultSettings;
  }
}

/**
 * Check if an IP address is in the isolation pool
 */
export function isIpInIsolationPool(ipAddress: string, isolationPool: string): boolean {
  try {
    if (!ipAddress || !isolationPool) return false;

    // Parse CIDR notation (e.g., "192.168.200.0/24")
    const [networkAddr, subnetMask] = isolationPool.split('/');
    if (!networkAddr || !subnetMask) {
      // Fallback: simple prefix matching
      return ipAddress.startsWith(networkAddr.split('.').slice(0, 3).join('.'));
    }

    const mask = parseInt(subnetMask);
    
    // Guard edge cases: mask=0 matches all, mask=32 is exact match
    // JavaScript bit shifts > 31 produce 0, so handle explicitly
    if (mask === 0) return true;
    if (mask === 32) return ipAddress === networkAddr;
    
    // Convert IP addresses to numbers
    const ipToNumber = (ip: string) => {
      return ip.split('.').reduce((acc, octet) => (acc << 8) + parseInt(octet), 0);
    };

    const networkNumber = ipToNumber(networkAddr);
    const ipNumber = ipToNumber(ipAddress);
    
    const subnetNumber = (0xFFFFFFFF << (32 - mask)) >>> 0;
    
    return (ipNumber & subnetNumber) === (networkNumber & subnetNumber);
  } catch (error) {
    logError('[Isolation] Error checking IP in pool:', error);
    // Fallback: simple prefix matching for common cases
    if (isolationPool.startsWith('192.168.200')) {
      return ipAddress.startsWith('192.168.200');
    }
    return false;
  }
}

/** Preserve the historic .100–.200 window when it fits. Reserve the gateway,
 * network and broadcast on small networks and on non-zero subnet boundaries. */
export function getCidrRange(cidr: string) {
  if (typeof cidr !== 'string' || !isValidIpv4Cidr(cidr)) throw new Error('Invalid isolation network');
  const [network, mask] = cidr.split('/');
  const size = 2 ** (32 - Number(mask));
  const base = network.split('.').reduce((n,part) => n*256 + Number(part), 0);
  if (size < 4 || base % size !== 0 || !usableRadiusIPv4(network)) throw new Error('Invalid isolation network');
  const ip = (n: number) => [24,16,8,0].map(shift => (n >>> shift) & 255).join('.');
  return { startIp: ip(base + (size > 100 ? 100 : 2)),
    endIp: ip(base + Math.min(200, size - 2)), gateway: ip(base + 1) };
}

export function legacyIsolationRoutes(mode = process.env.RADIUSPLUS_DEPLOYMENT_MODE) {
  return !mode || mode === 'hybrid' || mode === 'gateway';
}

export function validIsolationRate(value: unknown): value is string {
  return typeof value === 'string' && /^\d+[kmg]?\/\d+[kmg]?$/i.test(value) && value.length <= 50;
}

export function isolationTarget(ip: unknown, pool: string) {
  return typeof ip === 'string' && usableRadiusIPv4(ip) && !isIpInIsolationPool(ip, pool) ? ip : null;
}

export const isolationFields = {
  isolationEnabled:true, isolationIpPool:true, isolationServerIp:true, isolationRateLimit:true,
  isolationRedirectUrl:true, isolationMessage:true, isolationAllowDns:true, isolationAllowPayment:true,
  isolationNotifyWhatsapp:true, isolationNotifyEmail:true, gracePeriodDays:true, postpaidIsolirMode:true,
  baseUrl:true,
} as const;

export class IsolationInputError extends Error {}

// Only a single global policy can own the shared FreeRADIUS group. Lock before
// reading existing values so concurrent partial edits cannot undo one another.
export async function saveIsolationSettings(body: Record<string,unknown>, templates = false) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new IsolationInputError('راجع بيانات العزل.');
  const data: Prisma.companyUncheckedUpdateInput = {};
  for (const key of ['isolationEnabled','isolationAllowDns','isolationAllowPayment',
    'isolationNotifyWhatsapp','isolationNotifyEmail'] as const) {
    if (body[key] == null) continue;
    if (typeof body[key] !== 'boolean') throw new IsolationInputError('راجع خيارات العزل.');
    data[key] = body[key];
  }
  for (const key of ['isolationIpPool','isolationRateLimit','isolationRedirectUrl','isolationMessage','isolationServerIp',
    'isolationWhatsappTemplateId','isolationEmailTemplateId','isolationHtmlTemplateId'] as const) {
    if (!templates && key.endsWith('TemplateId')) continue;
    if (body[key] === undefined) continue;
    if (body[key] !== null && typeof body[key] !== 'string') throw new IsolationInputError('راجع حقول العزل.');
    if (key === 'isolationServerIp' || key.endsWith('TemplateId')) data[key] = body[key] || null;
    else if (body[key] != null) data[key] = body[key];
  }
  const grace = body.gracePeriodDays;
  if (grace != null) {
    if (typeof grace !== 'number' || !Number.isInteger(grace) || grace < 0 || grace > 30)
      throw new IsolationInputError('فترة السماح يجب أن تكون بين 0 و30 يوماً');
    data.gracePeriodDays = grace;
  }
  if (body.postpaidIsolirMode === 'DUE_DATE' || body.postpaidIsolirMode === 'PAYMENT_DATE')
    data.postpaidIsolirMode = body.postpaidIsolirMode;

  const saved = await prisma.$transaction(async tx => {
    const rows = await tx.$queryRaw<{id:string}[]>`SELECT id FROM companies ORDER BY id LIMIT 2 FOR UPDATE`;
    if (rows.length !== 1) throw new IsolationInputError('يلزم سجل شركة واحد لسياسة العزل العامة.');
    const where = {id:rows[0].id};
    const current = await tx.company.findUniqueOrThrow({where, select:isolationFields});
    const pool = body.isolationIpPool ?? current.isolationIpPool ?? '192.168.200.0/24';
    if (typeof pool !== 'string') throw new IsolationInputError('راجع نطاق العزل.');
    try { getCidrRange(pool); } catch { throw new IsolationInputError('أدخل عنوان شبكة صحيحًا مع مساحة للبوابة والمشترك.'); }
    const target = data.isolationServerIp === undefined ? current.isolationServerIp : data.isolationServerIp;
    if (target != null && !isolationTarget(target, pool))
      throw new IsolationInputError('حدّد عنوان IPv4 صالحًا لخادم الفوترة خارج نطاق العزل.');
    const rate = body.isolationRateLimit ?? current.isolationRateLimit ?? '64k/64k';
    if (!validIsolationRate(rate)) throw new IsolationInputError('راجع سرعة العزل، مثل 64k/64k.');
    const updated = await tx.company.update({where,data,select:isolationFields});
    // No unique key on radgroupreply. Reconcile only attributes owned here.
    const attributes = {'Mikrotik-Rate-Limit':rate,'Mikrotik-Group':'isolir',
      'Framed-Pool':'pool-isolir','Mikrotik-Address-List':'isolir'};
    await tx.radgroupreply.deleteMany({where:{groupname:'isolir',attribute:{in:Object.keys(attributes)}}});
    await tx.radgroupreply.createMany({data:Object.entries(attributes).map(([attribute,value]) =>
      ({groupname:'isolir',attribute,op:':=',value}))});
    return {updated,oldPool:current.isolationIpPool};
  });
  clearIsolationSettingsCache();
  return saved;
}

/**
 * Clear isolation settings cache (useful after settings update)
 */
export function clearIsolationSettingsCache() {
  isolationSettingsCache = null;
}