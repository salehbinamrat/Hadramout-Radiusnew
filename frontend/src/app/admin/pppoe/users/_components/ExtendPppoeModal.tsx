'use client';

import { Info, Loader2, Zap } from 'lucide-react';
import {
  SimpleModal,
  ModalHeader,
  ModalTitle,
  ModalDescription,
  ModalBody,
  ModalFooter,
  ModalSelect,
  ModalLabel,
  ModalButton,
} from '@/components/cyberpunk';
import { formatWIB, isExpiredWIB as isExpired } from '@/lib/timezone';
import type { PppoeUser, Profile } from '../types';

export interface ExtendPppoeModalProps {
  isOpen: boolean;
  user: PppoeUser | null;
  profiles: Profile[];
  selectedProfileId: string;
  extensionProfile: Profile | undefined;
  extensionAmount: number | null;
  canExtend: boolean;
  extendingId: string | null;
  t: (key: string) => string;
  onProfileChange: (id: string) => void;
  onClose: () => void;
  onConfirm: () => void;
}

export function ExtendPppoeModal({
  isOpen,
  user,
  profiles,
  selectedProfileId,
  extensionProfile,
  extensionAmount,
  canExtend,
  extendingId,
  t,
  onProfileChange,
  onClose,
  onConfirm,
}: ExtendPppoeModalProps) {
  return (
    <SimpleModal isOpen={isOpen && !!user} onClose={onClose} size="md">
      <ModalHeader>
        <ModalTitle>{t('pppoe.extendSubscription')}</ModalTitle>
        <ModalDescription>
          {user?.name} ({user?.username})
        </ModalDescription>
      </ModalHeader>
      {user && (
        <ModalBody className="space-y-4">
          <div className="bg-muted/30 dark:bg-card/50 rounded-lg p-3 space-y-2 text-xs border border-border dark:border-border">
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t('pppoe.currentPackage')}:</span>
              <span className="font-medium text-foreground">{user.profile?.name || '-'}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t('pppoe.activeUntil')}:</span>
              <span
                className={
                  user.expiredAt && isExpired(user.expiredAt)
                    ? 'text-red-500 dark:text-red-500 font-medium'
                    : 'text-foreground'
                }
              >
                {user.expiredAt ? formatWIB(user.expiredAt, 'dd/MM/yyyy HH:mm') : '-'}
              </span>
            </div>
          </div>
          <div>
            <ModalLabel required>{t('pppoe.selectPackage')}</ModalLabel>
            <ModalSelect
              disabled={!!extendingId}
              value={selectedProfileId}
              onChange={(e) => onProfileChange(e.target.value)}
            >
              <option value="" disabled>
                {t('pppoe.selectPackage')}
              </option>
              {profiles.map((p) => (
                <option key={p.id} value={p.id} className="dark:bg-card">
                  {p.name} - {p.price.toLocaleString('en-US')} ر.ي
                  {p.id === user.profile?.id ? ` ${t('pppoe.currentPackageLabel')}` : ''}
                </option>
              ))}
            </ModalSelect>
            <p className="text-[11px] text-muted-foreground mt-1">
              {selectedProfileId !== user.profile?.id
                ? `${t('pppoe.packageWillChange')}`
                : t('pppoe.extendSamePackage')}
            </p>
          </div>
          <div className="bg-primary/10 dark:bg-brand-500/10 border border-primary/30 dark:border-brand-500/30 rounded-lg p-3 text-xs">
            <p className="text-primary dark:text-brand-300 flex items-start gap-1.5">
              <Info className="w-3.5 h-3.5 shrink-0" />
              <span>
                {extensionAmount && extensionProfile?.isActive !== false
                  ? `سيُسجَّل سداد نقدي بمبلغ ${extensionAmount.toLocaleString('en-US')} ر.ي بعد الخصم والضريبة. تأكد من استلام المبلغ قبل التجديد.`
                  : 'راجع الباقة والسعر قبل تسجيل السداد.'}
              </span>
            </p>
          </div>
        </ModalBody>
      )}
      <ModalFooter>
        <ModalButton variant="secondary" onClick={onClose}>
          {t('common.cancel')}
        </ModalButton>
        <ModalButton
          variant="primary"
          onClick={onConfirm}
          disabled={!canExtend || !extensionAmount || extensionProfile?.isActive === false || !!extendingId}
        >
          {user && extendingId === user.id ? (
            <>
              <Loader2 className="h-3 w-3 animate-spin mr-1" />
              {t('pppoe.processing')}
            </>
          ) : (
            <>
              <Zap className="h-3 w-3 mr-1" />
              {t('pppoe.extendNow')}
            </>
          )}
        </ModalButton>
      </ModalFooter>
    </SimpleModal>
  );
}
