import { getErrorMessage } from '@/lib/error-utils';
/**
 * SNMP Client for OLT Monitoring
 * Uses system snmpget/snmpwalk CLI commands
 */

import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

const SAFE_SNMP_HOST_RE = /^[a-zA-Z0-9._:-]{1,253}$/;
const SAFE_SNMP_OID_RE = /^[a-zA-Z0-9._:-]{1,256}$/;

function validateSnmpInputs(config: SNMPConfig, oid: string): string | null {
  if (!config.host || !SAFE_SNMP_HOST_RE.test(config.host.trim())) return 'Invalid SNMP host';
  if (!oid || !SAFE_SNMP_OID_RE.test(oid.trim())) return 'Invalid SNMP OID';
  if (typeof config.community !== 'string' || config.community.length === 0 || config.community.length > 128) return 'Invalid SNMP community';
  return null;
}

export interface SNMPConfig {
  host: string;
  community: string;
  port?: number;
  version?: '1' | '2c' | '3';
  timeout?: number;
}

export interface SNMPResult {
  success: boolean;
  value?: string;
  error?: string;
}

export interface SNMPWalkResult {
  success: boolean;
  results?: Record<string, string>;
  error?: string;
}

/**
 * Get a single SNMP OID value
 */
export async function snmpGet(config: SNMPConfig, oid: string): Promise<SNMPResult> {
  const version = config.version || '2c';
  const port = config.port || 161;
  const timeout = config.timeout || 10;

  const invalid = validateSnmpInputs(config, oid);
  if (invalid) return { success: false, error: invalid };

  // -On forces numeric OID output (avoids "iso." prefix from MIB lookups)
  try {
    const { stdout, stderr } = await execFileAsync(
      'snmpget',
      ['-On', `-v${version}`, '-c', config.community, '-t', String(timeout), `${config.host.trim()}:${port}`, oid.trim()],
      { timeout: (timeout + 5) * 1000 },
    );
    const output = (stdout || stderr || '').trim();

    if (!output || output.includes('No Such Object') || output.includes('No Such Instance')) {
      return { success: false, error: 'OID not found' };
    }

    // Parse value — type may include hyphen (e.g. "Hex-STRING:", "Timeticks:")
    const match = output.match(/=\s*[\w-]+:\s*(.+)$/m);
    if (match) {
      return { success: true, value: match[1].trim().replace(/"/g, '') };
    }

    // For bare INTEGER values without type prefix
    const intMatch = output.match(/=\s*(\d+)$/m);
    if (intMatch) {
      return { success: true, value: intMatch[1] };
    }

    return { success: true, value: output };
  } catch (error: unknown) {
    return { success: false, error: getErrorMessage(error) };
  }
}

/**
 * Walk SNMP OID tree
 */
export async function snmpWalk(config: SNMPConfig, oid: string): Promise<SNMPWalkResult> {
  const version = config.version || '2c';
  const port = config.port || 161;
  const timeout = config.timeout || 30;

  const invalid = validateSnmpInputs(config, oid);
  if (invalid) return { success: false, error: invalid };

  // -On forces numeric OID output (avoids "iso." prefix and MIB name translations)
  try {
    const { stdout, stderr } = await execFileAsync(
      'snmpwalk',
      ['-On', `-v${version}`, '-c', config.community, '-t', String(timeout), `${config.host.trim()}:${port}`, oid.trim()],
      { timeout: (timeout + 10) * 1000, maxBuffer: 8 * 1024 * 1024 },
    );
    const output = (stdout || stderr || '').trim();

    if (!output) {
      return { success: false, error: 'No output from SNMP walk' };
    }

    const results: Record<string, string> = {};
    const lines = output.split('\n');

    for (const line of lines) {
      // "No Such Instance"/"No Such Object" is SNMP's response for an empty
      // subtree, not a data row — snmpGet already special-cases this, but
      // snmpWalk didn't, so this exact line matched the generic value regex
      // below and got stored as if it were a real result (keyed by the
      // queried OID itself, with the error text as its "value"). For an
      // empty/unprovisioned ZTE PON port, that phantom single row parsed as
      // a fake onuId=1 — every genuinely empty port showed one ghost ONU.
      if (/No Such (Instance|Object)/i.test(line)) continue;
      // Handle both ".1.3.6..." (with -On) and legacy "1.3.6..." numeric formats.
      // Type prefix may include hyphens (e.g. "Hex-STRING:", "Timeticks:").
      const match = line.match(/^\.?([\d][\d.]+)\s*=\s*(?:[\w-]+:\s*)?(.+)$/);
      if (match) {
        results[match[1].trim()] = match[2].trim().replace(/"/g, '');
      }
    }

    if (Object.keys(results).length === 0) {
      return { success: false, error: 'No parseable OIDs in SNMP walk output' };
    }

    return { success: true, results };
  } catch (error: unknown) {
    return { success: false, error: getErrorMessage(error) };
  }
}

/**
 * Test SNMP connectivity
 */
export async function testSNMP(config: SNMPConfig): Promise<SNMPResult> {
  return snmpGet(config, '1.3.6.1.2.1.1.1.0'); // sysDescr
}

/**
 * Get system information via SNMP
 */
export async function getSystemInfo(config: SNMPConfig): Promise<{
  description?: string;
  uptime?: number;
  hostname?: string;
} | null> {
  try {
    const [descResult, uptimeResult, hostnameResult] = await Promise.all([
      snmpGet(config, '1.3.6.1.2.1.1.1.0'), // sysDescr
      snmpGet(config, '1.3.6.1.2.1.1.3.0'), // sysUpTime
      snmpGet(config, '1.3.6.1.2.1.1.5.0'), // sysName
    ]);

    let uptime: number | undefined;
    if (uptimeResult.success && uptimeResult.value) {
      // Timeticks format: "(12345) 0:00:00.00"
      const tickMatch = uptimeResult.value.match(/\((\d+)\)/);
      if (tickMatch) {
        uptime = Math.floor(parseInt(tickMatch[1]) / 100); // convert centiseconds to seconds
      }
    }

    return {
      description: descResult.value,
      uptime,
      hostname: hostnameResult.value,
    };
  } catch {
    return null;
  }
}
