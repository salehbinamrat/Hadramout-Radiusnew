'use client';

import { useState, useEffect } from 'react';
import { useSession } from 'next-auth/react';
import { apiAdmin } from '@/lib/api';

/**
 * Hook to check user permissions on client side
 * Usage:
 *
 * const { hasPermission, permissions, loading } = usePermissions();
 *
 * if (hasPermission('users.delete')) {
 *   return <button>Delete</button>
 * }
 */
export function usePermissions() {
  const { data: session, status } = useSession();
  const userId = status === 'authenticated' ? session?.user?.id : undefined;
  const role = session?.user?.role;
  // NextAuth rolls expires forward on a timer, tab focus and cross-tab notifications.
  // Renew scoped reads then, but keep the current operator's editor mounted during the check.
  const operatorKey = userId && JSON.stringify([userId, role]);
  const cacheScope = userId && JSON.stringify([userId, role, session?.expires]);
  const [grants, setGrants] = useState<{ operatorKey: string; keys: string[]; global: boolean } | null>(null);

  useEffect(() => {
    setGrants(previous => previous?.operatorKey === operatorKey ? previous : null);
    if (!userId || !operatorKey) return;
    const controller = new AbortController();
    const read = async () => {
      let keys: string[] = [];
      let global = false;
      try {
        const data = await apiAdmin<{ success?: boolean; permissions?: string[]; userId?: string; global?: boolean }>(
          `/api/admin/users/${encodeURIComponent(userId)}/permissions`, { signal: controller.signal, cache: 'no-store' },
        );
        if (data.success === true && data.userId === userId && Array.isArray(data.permissions) &&
            data.permissions.every(key => typeof key === 'string')) {
          keys = data.permissions;
          global = data.global === true;
        }
      } catch {
        // A failed check, like a malformed reply, grants no access.
      }
      if (!controller.signal.aborted) setGrants({ operatorKey, keys, global });
    };
    void read();
    return () => controller.abort();
  }, [userId, operatorKey, cacheScope]);

  // Effects run after rendering. Never expose a stale account for even one render.
  const current = grants && grants.operatorKey === operatorKey ? grants : null;
  const permissions = current?.keys ?? [];
  const loading = status === 'loading' || Boolean(userId && !current);

  const hasPermission = (permissionKey: string): boolean => {
    return permissions.includes(permissionKey);
  };

  const hasAnyPermission = (permissionKeys: string[]): boolean => {
    return permissionKeys.some((key) => permissions.includes(key));
  };

  const hasAllPermissions = (permissionKeys: string[]): boolean => {
    return permissionKeys.every((key) => permissions.includes(key));
  };

  return {
    operatorKey,
    isSuperAdmin: current?.global === true && role === 'SUPER_ADMIN',
    cacheScope,
    permissions,
    hasPermission,
    hasAnyPermission,
    hasAllPermissions,
    loading,
  };
}
