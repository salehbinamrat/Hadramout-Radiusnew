/**
 * Shared Network, VPN & MikroTik Transport Contracts
 */

export type VpnType = 'WIREGUARD' | 'L2TP' | 'PPTP' | 'OVPN';
export type RouterAuthMode = 'radius' | 'local';

export interface VpnPeerSummary {
  publicKey: string;
  name?: string;
  endpoint?: string;
  allowedIps?: string;
  lastHandshake?: string;
  transfer?: string;
}

export interface MikroTikTlsOptions {
  tls?: boolean;
  tlsCaCert?: string;
  tlsAllowSelfSigned?: boolean;
}
