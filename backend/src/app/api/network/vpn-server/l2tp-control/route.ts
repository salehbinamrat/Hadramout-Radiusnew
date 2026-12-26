import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { runVpnCtl } from '@/server/services/network/vpn-ctl.service';
import { logWarn } from '@/server/logger';

export const maxDuration = 90;

/**
 * Hardened L2TP/IPsec control endpoint (Phase 44).
 * Replaces legacy remote shell scripts and unencrypted plain-L2TP (which
 * disabled strongSwan) with the restricted local Control Panel helper hadramout-vpn-ctl.
 */
export async function POST(request: NextRequest) {
  const authCheck = await requireGlobalOperation(requirePermission('vpn.manage'));
  if (!authCheck.authorized) return authCheck.response;

  const body = await request.json().catch(() => null);
  const action = String(body?.action || '').trim();

  if (action === 'status') {
    const res = await runVpnCtl<{ l2tp?: { installed: boolean; xl2tpdActive: boolean; ipsecActive: boolean } }>(
      { action: 'status' },
      10_000,
    );
    if (!res.ok) {
      return NextResponse.json(
        { success: false, message: res.error || 'تعذر فحص حالة L2TP/IPsec.' },
        { status: 503, headers: { 'Cache-Control': 'private, no-store' } },
      );
    }
    const l2tp = res.data?.l2tp;
    const connected = Boolean(l2tp?.xl2tpdActive && l2tp?.ipsecActive);
    return NextResponse.json(
      {
        success: true,
        action: 'status',
        result: {
          connected,
          isRunning: connected,
          ipsecEstablished: Boolean(l2tp?.ipsecActive),
          xl2tpd: { active: Boolean(l2tp?.xl2tpdActive), status: l2tp?.xl2tpdActive ? 'running' : 'stopped' },
          ipsec: { active: Boolean(l2tp?.ipsecActive), status: l2tp?.ipsecActive ? 'running' : 'stopped' },
        },
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  }

  if (action === 'bootstrap' || action === 'configure') {
    const res = await runVpnCtl(
      {
        action: 'l2tp_bootstrap',
        subnet: body?.vpnSubnet || body?.subnet || '10.201.0.0/24',
        ipsecPsk: body?.ipsecPsk || '',
        publicIp: body?.publicIp || '',
      },
      85_000,
    );
    if (!res.ok) {
      return NextResponse.json(
        { success: false, message: res.error || 'تعذر تهيئة خادم L2TP/IPsec من لوحة التحكم.' },
        { status: 500, headers: { 'Cache-Control': 'private, no-store' } },
      );
    }
    return NextResponse.json(
      {
        success: true,
        action,
        message: 'تم تفعيل خادم L2TP/IPsec (strongSwan + xl2tpd) بنجاح من لوحة التحكم.',
        result: res.data,
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  }

  logWarn('[L2TP Control] Rejected legacy SSH/unencrypted L2TP action:', action);
  return NextResponse.json(
    {
      success: false,
      message:
        'يُدار L2TP/IPsec الآن محلياً من لوحة التحكم عبر الأداة المقيدة (status | bootstrap) مع تشفير IPsec إلزامي وبدون SSH.',
    },
    { status: 400, headers: { 'Cache-Control': 'private, no-store' } },
  );
}
