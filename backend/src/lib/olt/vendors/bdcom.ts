/**
 * BDCOM OLT SNMP/Telnet/SSH Integration
 */

import { SNMPConfig, snmpGet } from '../snmp';
import { TelnetConfig, executeCommand } from '../telnet';
import { SSHConfig, executeCommand as sshExecute } from '../ssh';
import { discoverFirstWorking, type DiscoveredOnu } from '../pon-snmp';

export interface BdcomOnuRecord {
  frame: number;
  slot: number;
  port: number;
  onuId: number;
  serialNumber: string;
  status: string;
}

export interface BdcomOpticalInfo {
  rxPower?: number;
}
import { BDCOM_NMS } from '../profiles';

export async function getTemperature(config: SNMPConfig): Promise<number | null> {
  const result = await snmpGet(config, '1.3.6.1.4.1.3320.9.48.1.5.0');
  if (result.success && result.value) return parseFloat(result.value) / 10;
  return null;
}

export async function getCpuUsage(config: SNMPConfig): Promise<number | null> {
  const result = await snmpGet(config, '1.3.6.1.4.1.3320.9.48.1.1.0');
  if (result.success && result.value) return parseInt(result.value);
  return null;
}

export async function getMemoryUsage(config: SNMPConfig): Promise<number | null> {
  const result = await snmpGet(config, '1.3.6.1.4.1.3320.9.48.1.2.0');
  if (result.success && result.value) return parseInt(result.value);
  return null;
}

function parseOnuInfo(output: string, frame: number, slot: number, port: number): BdcomOnuRecord[] {
  const onus: BdcomOnuRecord[] = [];
  const lines = output.split('\n');
  for (const line of lines) {
    const match = line.match(/^\s*(\d+)\s+(\S+)\s+(online|offline|dying-gasp)/i);
    if (match) {
      const [, onuId, id, status] = match;
      onus.push({ frame, slot, port, onuId: parseInt(onuId), serialNumber: id.trim(), status: status.toLowerCase().replace('-', '_') });
    }
  }
  return onus;
}

/** Read by the poller only when Telnet and SSH found no ONU. */
export function discoverSnmpFallback(config: SNMPConfig): Promise<DiscoveredOnu[]> {
  return discoverFirstWorking(config, [BDCOM_NMS]);
}

export async function discoverONUs(config: TelnetConfig): Promise<BdcomOnuRecord[]> {
  const onus: BdcomOnuRecord[] = [];
  for (let port = 0; port <= 7; port++) {
    const result = await executeCommand(config, `show interface gpon 0/${port} onu`);
    if (result.success && result.output) {
      onus.push(...parseOnuInfo(result.output, 0, 0, port));
    }
  }
  return onus;
}

export async function discoverONUsSSH(config: SSHConfig): Promise<BdcomOnuRecord[]> {
  const onus: BdcomOnuRecord[] = [];
  for (let port = 0; port <= 7; port++) {
    const result = await sshExecute(config, `show interface gpon 0/${port} onu`);
    if (result.success && result.output) {
      onus.push(...parseOnuInfo(result.output, 0, 0, port));
    }
  }
  return onus;
}

export async function getOnuOpticalInfo(
  config: TelnetConfig, frame: number, slot: number, port: number, onuId: number
): Promise<BdcomOpticalInfo | null> {
  const result = await executeCommand(config, `show interface gpon 0/${port} onu ${onuId} optical`);
  if (result.success && result.output) {
    const info: BdcomOpticalInfo = {};
    const rxMatch = result.output.match(/receive.*?power.*?:\s*([-\d.]+)/i);
    if (rxMatch) info.rxPower = parseFloat(rxMatch[1]);
    return info;
  }
  return null;
}

export async function getOnuOpticalInfoSSH(
  config: SSHConfig, frame: number, slot: number, port: number, onuId: number
): Promise<BdcomOpticalInfo | null> {
  const result = await sshExecute(config, `show interface gpon 0/${port} onu ${onuId} optical`);
  if (result.success && result.output) {
    const info: BdcomOpticalInfo = {};
    const rxMatch = result.output.match(/receive.*?power.*?:\s*([-\d.]+)/i);
    if (rxMatch) info.rxPower = parseFloat(rxMatch[1]);
    return info;
  }
  return null;
}

export async function getTrafficStats(_config: SNMPConfig): Promise<{ rxBytes?: bigint; txBytes?: bigint }> {
  return {};
}
