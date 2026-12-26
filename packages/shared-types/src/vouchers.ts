/**
 * Shared Hotspot Voucher & Batch DTO contracts (Phase 24).
 */
import type { VoucherLoginMode, VoucherStatus } from './index';

export interface VoucherListItemDto {
  id: string;
  code: string;
  status: VoucherStatus;
  profileId: string;
  profileName?: string;
  routerId: string | null;
  routerName?: string | null;
  agentId: string | null;
  batchCode: string | null;
  sellingPrice: number;
  createdAt: string;
  firstLoginAt: string | null;
  expiresAt: string | null;
  pausedAt: string | null;
}

export interface VoucherBatchGenerateRequestDto {
  profileId: string;
  quantity: number;
  routerId?: string | null;
  agentId?: string | null;
  loginMode?: VoucherLoginMode;
  prefix?: string;
  codeLength?: number;
}

export interface MultiRouterVoucherAggregationDto {
  routerId: string | null;
  routerName: string;
  totalCount: number;
  waitingCount: number;
  activeCount: number;
  expiredCount: number;
  totalValueYemeniRial: number;
}
