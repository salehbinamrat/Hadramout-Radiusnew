import { z } from 'zod';

export const firstInvoicePreviewSchema = z.object({
  installationFee: z.coerce.number().finite().min(0).optional(),
  subscriptionType: z.enum(['PREPAID', 'POSTPAID']).optional(),
  profileId: z.string().trim().min(1, 'معرف الباقة مطلوب'),
  activationDate: z.string().trim().optional(),
  prorate: z.boolean().optional(),
  billingDay: z.coerce.number().int().min(1).max(31).optional(),
  discount: z.coerce.number().min(0).optional(),
});

export const whatsappBroadcastSchema = z.object({
  userIds: z.array(z.string().trim().min(1)).min(1, 'No users selected'),
  message: z.string().trim().min(1, 'Message is required'),
  subject: z.string().trim().optional(),
  channel: z.enum(['whatsapp', 'email', 'both']).optional().default('whatsapp'),
  delay: z.coerce.number().int().min(0).max(60000).optional().default(2000),
});

export const networkAutoConnectSchema = z
  .object({
    sourceId: z.string().trim().min(1, 'sourceId is required'),
    sourceType: z.string().trim().min(1, 'sourceType is required'),
    targetId: z.string().trim().min(1, 'targetId is required'),
    targetType: z.string().trim().min(1, 'targetType is required'),
    cableSpec: z
      .object({
        name: z.string().trim().optional(),
        tubeCount: z.coerce.number().int().min(1).max(288).optional(),
        coresPerTube: z.coerce.number().int().min(1).max(24).optional(),
        cableType: z.string().trim().optional(),
      })
      .optional(),
  })
  .refine((data) => data.sourceId !== data.targetId, {
    message: 'Source and target cannot be the same device',
    path: ['targetId'],
  });

export const vpnClientCreateSchema = z.object({
  name: z.string().trim().min(1, 'اسم عميل VPN مطلوب').max(128),
  description: z.string().trim().max(500).optional(),
  vpnServerId: z.string().trim().min(1, 'VPN Server selection is required'),
  vpnType: z.string().trim().optional().default('l2tp'),
  customVpnIp: z.string().trim().max(64).optional(),
});
