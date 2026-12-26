/**
 * Provider-agnostic WhatsApp transport contract (Phase 23).
 * Decouples notification business logic from @whiskeysockets/baileys RC builds
 * so alternative transports (Meta Cloud API, Evolution API, or stable Baileys)
 * can be swapped without modifying callers.
 */

export type WhatsAppConnectionState = 'connected' | 'connecting' | 'disconnected' | 'qr_required';

export interface WhatsAppConnectionStatus {
  state: WhatsAppConnectionState;
  phoneNumber?: string | null;
  provider: string;
  lastError?: string | null;
}

export interface WhatsAppSendPayload {
  phone: string;
  message: string;
  mediaUrl?: string;
  caption?: string;
}

export interface WhatsAppSendResult {
  success: boolean;
  messageId?: string;
  provider: string;
  error?: string;
}

export interface WhatsAppProvider {
  readonly name: string;
  getStatus(): Promise<WhatsAppConnectionStatus>;
  getQrDataUri?(): Promise<string | null>;
  sendText(payload: WhatsAppSendPayload): Promise<WhatsAppSendResult>;
  restartSession?(): Promise<void>;
}
