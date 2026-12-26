import { createLogger } from '@/server/logger';

const log = createLogger('mikrotik-rest');

export interface RouterOsRestConfig {
  /** Hostname or IP address of the MikroTik RouterOS v7 device. */
  host: string;
  /** REST API port (default 443 for HTTPS, 80 for HTTP when explicitly allowed). */
  port?: number;
  username: string;
  password: string;
  /** Enforce HTTPS by default. Set false only for isolated lab testing. */
  useTls?: boolean;
  /** Must be explicitly true to allow unencrypted HTTP requests. */
  allowInsecureHttp?: boolean;
  /** Request timeout in milliseconds (default 10000ms). */
  timeoutMs?: number;
}

export interface RouterOsSystemResource {
  version?: string;
  'board-name'?: string;
  uptime?: string;
  'cpu-load'?: string;
  'free-memory'?: string;
  'total-memory'?: string;
}

export interface RouterOsHotspotActiveSession {
  '.id': string;
  user?: string;
  address?: string;
  'mac-address'?: string;
  uptime?: string;
  'bytes-in'?: string;
  'bytes-out'?: string;
  server?: string;
}

export class RouterOsRestError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly endpoint?: string,
  ) {
    super(message);
    this.name = 'RouterOsRestError';
  }
}

/**
 * Optional MikroTik RouterOS v7 HTTPS REST API client (`/rest/...`).
 * Designed to coexist with the legacy RouterOS binary API client (`./client.ts`).
 */
export class RouterOsRestClient {
  private readonly baseUrl: string;
  private readonly authHeader: string;
  private readonly timeoutMs: number;
  private readonly host: string;

  constructor(config: RouterOsRestConfig) {
    const useTls = config.useTls ?? true;
    if (!useTls && !config.allowInsecureHttp) {
      throw new RouterOsRestError(
        'RouterOS REST API requires HTTPS by default. Set allowInsecureHttp: true only for lab networks.',
      );
    }

    const protocol = useTls ? 'https' : 'http';
    const port = config.port ?? (useTls ? 443 : 80);
    this.host = config.host.trim();
    this.baseUrl = `${protocol}://${this.host}:${port}/rest`;
    this.authHeader = `Basic ${Buffer.from(`${config.username}:${config.password}`, 'utf8').toString('base64')}`;
    this.timeoutMs = config.timeoutMs ?? 10_000;
  }

  async request<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    body?: Record<string, unknown>,
  ): Promise<T> {
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    const url = `${this.baseUrl}${normalizedPath}`;

    const headers: Record<string, string> = {
      Authorization: this.authHeader,
      Accept: 'application/json',
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      log.warn({ host: this.host, method, path: normalizedPath, err: err instanceof Error ? err.message : String(err) }, 'RouterOS REST request failed');
      throw new RouterOsRestError(`RouterOS REST request failed for ${normalizedPath}`, undefined, normalizedPath);
    }

    if (!response.ok) {
      log.warn({ host: this.host, method, path: normalizedPath, status: response.status }, 'RouterOS REST non-OK response');
      throw new RouterOsRestError(
        `RouterOS REST returned HTTP ${response.status} for ${normalizedPath}`,
        response.status,
        normalizedPath,
      );
    }

    if (response.status === 204) {
      return undefined as T;
    }
    return (await response.json()) as T;
  }

  async getSystemResource(): Promise<RouterOsSystemResource> {
    return this.request<RouterOsSystemResource>('GET', '/system/resource');
  }

  async listHotspotActive(): Promise<RouterOsHotspotActiveSession[]> {
    return this.request<RouterOsHotspotActiveSession[]>('GET', '/ip/hotspot/active');
  }

  async removeHotspotActiveById(sessionId: string): Promise<void> {
    const encodedId = encodeURIComponent(sessionId);
    await this.request<void>('DELETE', `/ip/hotspot/active/${encodedId}`);
  }

  async listHotspotUsers(): Promise<Array<Record<string, unknown>>> {
    return this.request<Array<Record<string, unknown>>>('GET', '/ip/hotspot/user');
  }
}
