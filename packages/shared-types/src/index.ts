/**
 * Hadramout RADIUS Shared Contracts
 *
 * Shared TypeScript contracts between frontend and backend.
 */

export * from './finance';
export * from './health';
export * from './network';
export * from './theme';
export * from './notifications';
export * from './subscribers';
export * from './pagination';
export * from './vouchers';

// === API Response Wrappers ===
export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
}

export interface PaginatedResponse<T = unknown> {
  success: boolean;
  data: T[];
  total: number;
  limit: number;
  offset: number;
}

// === Auth Types ===
export type UserRole = 'SUPER_ADMIN' | 'ADMIN' | 'STAFF' | 'AGENT' | 'TECHNICIAN' | 'COLLECTOR' | 'CUSTOMER';

export interface AuthSession {
  user: {
    id: string;
    username: string;
    role: UserRole;
    name?: string;
    email?: string;
  };
  expires: string;
}

// === RADIUS & Voucher Contracts ===
export type VoucherLoginMode = 'username-only' | 'same' | 'different';
export type VoucherStatus = 'WAITING' | 'ACTIVE' | 'EXPIRED' | 'DISABLED';
export type VoucherExpiryReason =
  | 'DATA_QUOTA_EXCEEDED'
  | 'USAGE_DURATION_EXCEEDED'
  | 'CALENDAR_EXPIRED'
  | 'ADMIN_DISABLED'
  | 'SIMULTANEOUS_LIMIT';

export interface VoucherQuotaSummary {
  code: string;
  status: VoucherStatus;
  totalQuotaBytes: string | null;
  usedBytes: string;
  remainingBytes: string | null;
  totalDurationSeconds: number | null;
  usedDurationSeconds: number;
  remainingDurationSeconds: number | null;
  firstLoginAt: string | null;
  expiresAt: string | null;
}
