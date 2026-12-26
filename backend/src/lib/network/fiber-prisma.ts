/**
 * Fiber Core Management Prisma Models Accessor
 *
 * This module provides safe access to fiber core management Prisma models.
 * These models will only be available after the fiber core management migration is applied.
 *
 * Migration file: prisma/migrations/20260122000000_add_fiber_core_management/migration.sql
 */

import { prisma } from '@/server/db/client';

// Type definitions for fiber management models
export interface FiberCableRecord {
  id: string;
  code: string;
  name: string;
  cableType: string;
  tubeCount: number;
  coresPerTube: number;
  totalCores: number;
  outerDiameter?: number;
  manufacturer?: string;
  partNumber?: string;
  status: string;
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
  tubes?: FiberTubeRecord[];
}

export interface FiberTubeRecord {
  id: string;
  cableId: string;
  tubeNumber: number;
  colorCode: string;
  colorHex: string;
  status: string;
  notes?: string;
  cores?: FiberCoreRecord[];
}

export interface FiberCoreRecord {
  id: string;
  tubeId: string;
  coreNumber: number;
  colorCode: string;
  colorHex: string;
  status: string;
  assignedToType?: string;
  assignedToId?: string;
  attenuation?: number;
  notes?: string;
}

export interface SplicePointRecord {
  id: string;
  deviceType: string;
  deviceId: string;
  trayNumber: number;
  incomingCoreId: string;
  outgoingCoreId?: string;
  spliceType: string;
  insertionLoss?: number;
  reflectance?: number;
  spliceDate?: Date;
  splicedBy?: string;
  status: string;
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CableSegmentRecord {
  id: string;
  cableId: string;
  segmentNumber: number;
  startDeviceType?: string;
  startDeviceId?: string;
  endDeviceType?: string;
  endDeviceId?: string;
  lengthMeters?: number;
  attenuation?: number;
  installationDate?: Date;
  status: string;
  notes?: string;
}

export interface CoreAssignmentHistoryRecord {
  id: string;
  coreId: string;
  action: string;
  assignedToType?: string;
  assignedToId?: string;
  previousStatus: string;
  newStatus: string;
  performedBy?: string;
  reason?: string;
  createdAt: Date;
}

export interface FiberMigrationErrorResponse {
  error: string;
  code: string;
}

// Error class for migration not applied scenarios
export class MigrationNotAppliedError extends Error {
  constructor(modelName: string) {
    super(`Fiber core management model '${modelName}' is not available. Please run the migration first.`);
    this.name = 'MigrationNotAppliedError';
  }
}

export type PrismaQueryArgs = Record<string, unknown>;

// Generic model accessor type
export type PrismaModel<TRecord = Record<string, unknown>> = {
  findMany: (args?: PrismaQueryArgs) => Promise<TRecord[]>;
  findUnique: (args: PrismaQueryArgs) => Promise<TRecord | null>;
  findFirst: (args?: PrismaQueryArgs) => Promise<TRecord | null>;
  create: (args: PrismaQueryArgs) => Promise<TRecord>;
  createMany: (args: PrismaQueryArgs) => Promise<{ count: number }>;
  update: (args: PrismaQueryArgs) => Promise<TRecord>;
  updateMany: (args: PrismaQueryArgs) => Promise<{ count: number }>;
  delete: (args: PrismaQueryArgs) => Promise<TRecord>;
  deleteMany: (args?: PrismaQueryArgs) => Promise<{ count: number }>;
  count: (args?: PrismaQueryArgs) => Promise<number>;
  aggregate: (args: PrismaQueryArgs) => Promise<Record<string, unknown>>;
  groupBy?: (args: PrismaQueryArgs) => Promise<Record<string, unknown>[]>;
};

interface PrismaWithFiberModels {
  fiber_cables?: PrismaModel<FiberCableRecord>;
  fiber_tubes?: PrismaModel<FiberTubeRecord>;
  fiber_cores?: PrismaModel<FiberCoreRecord>;
  splice_points?: PrismaModel<SplicePointRecord>;
  cable_segments?: PrismaModel<CableSegmentRecord>;
  core_assignment_history?: PrismaModel<CoreAssignmentHistoryRecord>;
}

function getPrismaFiberClient(): PrismaWithFiberModels {
  return prisma as unknown as PrismaWithFiberModels;
}

function isMissingTableError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const err = error as { code?: unknown; message?: unknown };
  return (
    err.code === 'P2021' ||
    (typeof err.message === 'string' && err.message.includes('does not exist'))
  );
}

// Cache for model availability check
let _modelsAvailable: boolean | null = null;

/**
 * Check if fiber core management models are available
 */
export async function checkFiberModelsAvailable(): Promise<boolean> {
  if (_modelsAvailable !== null) {
    return _modelsAvailable;
  }

  try {
    // Try to query the fiber_cables table
    const model = getPrismaFiberClient().fiber_cables;
    if (!model) {
      _modelsAvailable = false;
      return false;
    }

    // Try a simple count query
    await model.count();
    _modelsAvailable = true;
    return true;
  } catch (error: unknown) {
    // If table doesn't exist, migration not applied
    if (isMissingTableError(error)) {
      _modelsAvailable = false;
      return false;
    }
    // Other errors - assume models are available but there's a different issue
    _modelsAvailable = true;
    return true;
  }
}

/**
 * Reset the cached model availability check
 * Useful after running migrations
 */
export function resetModelAvailabilityCache(): void {
  _modelsAvailable = null;
}

/**
 * Get fiber_cables Prisma model
 */
export async function getFiberCablesModel(): Promise<PrismaModel<FiberCableRecord>> {
  const model = getPrismaFiberClient().fiber_cables;
  if (!model) {
    throw new MigrationNotAppliedError('fiber_cables');
  }
  return model;
}

/**
 * Get fiber_tubes Prisma model
 */
export async function getFiberTubesModel(): Promise<PrismaModel<FiberTubeRecord>> {
  const model = getPrismaFiberClient().fiber_tubes;
  if (!model) {
    throw new MigrationNotAppliedError('fiber_tubes');
  }
  return model;
}

/**
 * Get fiber_cores Prisma model
 */
export async function getFiberCoresModel(): Promise<PrismaModel<FiberCoreRecord>> {
  const model = getPrismaFiberClient().fiber_cores;
  if (!model) {
    throw new MigrationNotAppliedError('fiber_cores');
  }
  return model;
}

/**
 * Get splice_points Prisma model
 */
export async function getSplicePointsModel(): Promise<PrismaModel<SplicePointRecord>> {
  const model = getPrismaFiberClient().splice_points;
  if (!model) {
    throw new MigrationNotAppliedError('splice_points');
  }
  return model;
}

/**
 * Get cable_segments Prisma model
 */
export async function getCableSegmentsModel(): Promise<PrismaModel<CableSegmentRecord>> {
  const model = getPrismaFiberClient().cable_segments;
  if (!model) {
    throw new MigrationNotAppliedError('cable_segments');
  }
  return model;
}

/**
 * Get core_assignment_history Prisma model
 */
export async function getCoreAssignmentHistoryModel(): Promise<PrismaModel<CoreAssignmentHistoryRecord>> {
  const model = getPrismaFiberClient().core_assignment_history;
  if (!model) {
    throw new MigrationNotAppliedError('core_assignment_history');
  }
  return model;
}

const DEFAULT_MIGRATION_ERROR: FiberMigrationErrorResponse = {
  error: 'Fiber core management not available. Please run the migration first.',
  code: 'MIGRATION_REQUIRED',
};

/**
 * Safe wrapper for API routes that require fiber core management
 * Returns appropriate error response if migration not applied
 */
export async function withFiberModels<T, E = FiberMigrationErrorResponse>(
  handler: () => Promise<T>,
  errorResponse: E = DEFAULT_MIGRATION_ERROR as unknown as E
): Promise<T | E> {
  try {
    // Quick check if models exist in prisma client
    if (!getPrismaFiberClient().fiber_cables) {
      return Promise.resolve(errorResponse);
    }
    return await handler();
  } catch (error: unknown) {
    if (error instanceof MigrationNotAppliedError) {
      return Promise.resolve(errorResponse);
    }
    throw error;
  }
}

// Convenience export of strongly typed Prisma fiber model accessors
export const fiberPrisma = {
  fiber_cables: () => getFiberCablesModel(),
  fiber_tubes: () => getFiberTubesModel(),
  fiber_cores: () => getFiberCoresModel(),
  splice_points: () => getSplicePointsModel(),
  cable_segments: () => getCableSegmentsModel(),
  core_assignment_history: () => getCoreAssignmentHistoryModel(),
} as const;

export default fiberPrisma;
