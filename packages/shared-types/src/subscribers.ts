/**
 * Shared PPPoE Subscribers, Sessions & Invoice Contracts
 */

import type { InvoiceStatus } from './finance';

export type SubscriptionType = 'PREPAID' | 'POSTPAID';
export type ConnectionType = 'PPPOE' | 'STATIC_IP' | 'HOTSPOT' | 'DHCP';
export type SubscriberStatus = 'active' | 'isolated' | 'suspended' | 'expired' | 'pending';
export type InvoiceCollectionKind = 'SUBSCRIPTION' | 'TOPUP' | 'PACKAGE' | 'INSTALLATION' | null;

export interface PppoeSubscriberSummary {
  id: string;
  customerId: string;
  username: string;
  name: string;
  phone: string | null;
  email: string | null;
  status: SubscriberStatus;
  subscriptionType: SubscriptionType;
  connectionType: ConnectionType;
  profileId: string | null;
  profileName: string | null;
  areaName: string | null;
  expiredAt: string | null;
}

export interface ActiveRadiusSessionSummary {
  username: string;
  ipAddress: string | null;
  macAddress: string | null;
  sessionId: string | null;
  uptime: string | null;
  sessionTimeLeft: string | null;
  rxBytes: number;
  txBytes: number;
  routerId: string;
  routerName: string;
  type: 'pppoe' | 'hotspot';
}

export interface InvoiceRecordSummary {
  id: string;
  invoiceNumber: string;
  status: InvoiceStatus;
  amount: number;
  dueDate: string;
  createdAt: string;
  customerName: string | null;
  customerPhone: string | null;
  collectionKind: InvoiceCollectionKind;
  paymentLink: string | null;
}
