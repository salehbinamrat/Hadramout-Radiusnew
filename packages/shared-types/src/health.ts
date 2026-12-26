/**
 * Shared Operational Health & NAS Diagnostics Contracts
 */

export type ServiceHealthState = 'connected' | 'degraded' | 'disconnected' | 'untested';

export interface RuntimeMemorySnapshot {
  rssMb: number;
  heapUsedMb: number;
  heapTotalMb: number;
}

export interface ApiHealthResponse {
  name: string;
  version: string;
  releaseTag: string;
  status: 'ok' | 'unavailable';
  dbReady: boolean;
  memory: RuntimeMemorySnapshot;
  commit: string;
  timestamp: string;
  uptimeSeconds: number;
}

export interface NasDiagnosticsResult {
  routerId: string;
  routerName: string;
  authMode: 'radius' | 'local';
  api: {
    state: ServiceHealthState;
    latencyMs: number | null;
    lastSuccessAt: string | null;
    error: string | null;
  };
  radiusAuth: {
    state: ServiceHealthState;
    latencyMs: number | null;
    lastSuccessAt: string | null;
    error: string | null;
  };
  radiusAccounting: {
    state: ServiceHealthState;
    lastPacketAt: string | null;
    error: string | null;
  };
  overallSummaryAr: string;
}
