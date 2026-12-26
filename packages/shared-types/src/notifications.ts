/**
 * Shared Broadcast & Notification Contracts (WhatsApp / Email / Telegram)
 */

export type NotificationChannel = 'whatsapp' | 'email' | 'both';

export interface BroadcastRequestPayload {
  userIds: string[];
  message: string;
  subject?: string;
  channel?: NotificationChannel;
  delay?: number;
}

export interface BroadcastDeliveryDetail {
  userId: string;
  name: string;
  username: string;
  recipient: string;
  success: boolean;
  error?: string;
}

export interface BroadcastChannelSummary {
  sent: number;
  failed: number;
  skipped: number;
  details: BroadcastDeliveryDetail[];
}

export interface BroadcastSummaryResponse {
  success: boolean;
  results?: {
    whatsapp?: BroadcastChannelSummary;
    email?: BroadcastChannelSummary;
  };
  error?: string;
}
