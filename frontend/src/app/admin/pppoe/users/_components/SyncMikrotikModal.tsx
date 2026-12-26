'use client';

import { Download, Info, RefreshCcw, Search } from 'lucide-react';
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
import type { Profile, Router, SyncImportResult, SyncPreviewResult, SyncPreviewSecretExtended } from '../types';

export interface SyncMikrotikModalProps {
  isOpen: boolean;
  routers: Router[];
  profiles: Profile[];
  routerId: string;
  profileId: string;
  loading: boolean;
  syncing: boolean;
  preview: SyncPreviewResult | null;
  result: SyncImportResult | null;
  selectedUsers: Set<string>;
  t: (key: string) => string;
  onRouterChange: (id: string) => void;
  onProfileChange: (id: string) => void;
  onPreview: () => void;
  onToggleSelectAll: (select: boolean) => void;
  onToggleSelectUser: (username: string) => void;
  onImport: () => void;
  onClose: () => void;
}

export function SyncMikrotikModal({
  isOpen,
  routers,
  profiles,
  routerId,
  profileId,
  loading,
  syncing,
  preview,
  result,
  selectedUsers,
  t,
  onRouterChange,
  onProfileChange,
  onPreview,
  onToggleSelectAll,
  onToggleSelectUser,
  onImport,
  onClose,
}: SyncMikrotikModalProps) {
  return (
    <SimpleModal isOpen={isOpen} onClose={onClose} size="xl">
      <ModalHeader>
        <ModalTitle className="flex items-center gap-2">
          <RefreshCcw className="h-4 w-4 text-brand-500" />
          {t('pppoe.syncPppoeTitle')}
        </ModalTitle>
        <ModalDescription>{t('pppoe.syncPppoeDesc')}</ModalDescription>
      </ModalHeader>
      <ModalBody className="space-y-4 max-h-[60vh] overflow-y-auto">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <ModalLabel required>{t('pppoe.selectRouter')}</ModalLabel>
            <ModalSelect value={routerId} onChange={(e) => onRouterChange(e.target.value)}>
              <option value="" className="dark:bg-card">
                -- اختر الراوتر --
              </option>
              {routers.map((r) => (
                <option key={r.id} value={r.id} className="dark:bg-card">
                  {r.name} ({r.ipAddress})
                </option>
              ))}
            </ModalSelect>
          </div>
          <div>
            <ModalLabel required>{t('pppoe.targetProfile')}</ModalLabel>
            <ModalSelect value={profileId} onChange={(e) => onProfileChange(e.target.value)}>
              <option value="" className="dark:bg-card">
                {t('pppoe.selectProfile')}
              </option>
              {profiles.map((p) => (
                <option key={p.id} value={p.id} className="dark:bg-card">
                  {p.name} - {p.price.toLocaleString('en-US')} ر.ي
                </option>
              ))}
            </ModalSelect>
          </div>
        </div>
        <button
          onClick={onPreview}
          disabled={!routerId || loading}
          className="w-full px-3 py-2 text-xs ao-gradient-primary text-white hover:brightness-110 rounded-xl shadow-md disabled:opacity-50 disabled:shadow-none flex items-center justify-center gap-2 transition dark:text-white"
        >
          {loading ? (
            <>
              <RefreshCcw className="h-3 w-3 animate-spin" />
              {t('pppoe.fetchingFromMikrotik')}
            </>
          ) : (
            <>
              <Search className="h-3 w-3" />
              {t('pppoe.previewSecrets')}
            </>
          )}
        </button>
        {preview && (
          <div className="border border-border dark:border-border rounded-lg overflow-hidden bg-muted/30 dark:bg-card/50">
            <div className="px-3 py-2 bg-muted/50 dark:bg-primary/10 border-b border-border dark:border-border flex items-center justify-between">
              <div className="text-xs">
                <span className="font-medium text-foreground">{preview.router?.name}</span>
                <span className="text-muted-foreground ml-2">
                  الإجمالي: {preview.data?.total} | جديد:{' '}
                  <span className="text-green-600 dark:text-green-500 font-medium">{preview.data?.new}</span> | موجود
                  مسبقًا:{' '}
                  <span className="text-orange-500 dark:text-warn-orange">{preview.data?.existing}</span>
                </span>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => onToggleSelectAll(true)}
                  className="text-[11px] text-primary dark:text-brand-500 hover:underline"
                >
                  {t('pppoe.selectAllNew')}
                </button>
                <button
                  onClick={() => onToggleSelectAll(false)}
                  className="text-[11px] text-muted-foreground hover:underline"
                >
                  {t('pppoe.deselectAll')}
                </button>
              </div>
            </div>
            <div className="max-h-60 overflow-y-auto">
              <table className="ao-table w-full text-xs">
                <thead className="bg-muted dark:bg-card sticky top-0">
                  <tr>
                    <th className="px-2 py-1.5 w-8"></th>
                    <th className="px-2 py-1.5 text-left text-foreground">{t('pppoe.username')}</th>
                    <th className="px-2 py-1.5 text-left text-foreground">{t('pppoe.profileMikrotik')}</th>
                    <th className="px-2 py-1.5 text-left text-foreground">{t('pppoe.ipAddress')}</th>
                    <th className="px-2 py-1.5 text-left text-foreground">{t('pppoe.statusLabel')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border dark:divide-violet-500/20">
                  {preview.data?.secrets?.map((secret: SyncPreviewSecretExtended) => (
                    <tr
                      key={secret.username}
                      className={`${secret.isNew ? 'bg-green-50 dark:bg-green-500/5' : 'bg-muted/50 dark:bg-primary/10'} ${secret.disabled ? 'opacity-50' : ''}`}
                    >
                      <td className="px-2 py-1.5 text-center">
                        <input
                          type="checkbox"
                          checked={selectedUsers.has(secret.username)}
                          onChange={() => onToggleSelectUser(secret.username)}
                          disabled={!secret.isNew || secret.disabled}
                          className="w-3 h-3 rounded accent-primary dark:accent-brand-500"
                        />
                      </td>
                      <td className="px-2 py-1.5 font-mono text-foreground">{secret.username}</td>
                      <td className="px-2 py-1.5 text-muted-foreground">{secret.profile}</td>
                      <td className="px-2 py-1.5 text-muted-foreground">{secret.remoteAddress || '-'}</td>
                      <td className="px-2 py-1.5">
                        {secret.disabled ? (
                          <span className="px-1.5 py-0.5 bg-muted text-muted-foreground rounded text-[11px]">
                            {t('pppoe.disabledLabel')}
                          </span>
                        ) : secret.isNew ? (
                          <span className="px-1.5 py-0.5 bg-green-100 text-green-600 dark:bg-green-500/20 dark:text-green-500 rounded text-[11px]">
                            {t('pppoe.new')}
                          </span>
                        ) : (
                          <span className="px-1.5 py-0.5 bg-orange-100 text-orange-600 dark:bg-warn-orange/20 dark:text-warn-orange rounded text-[11px]">
                            {t('pppoe.existing')}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {selectedUsers.size > 0 && (
              <div className="px-3 py-2 bg-primary/10 dark:bg-brand-500/10 border-t border-primary/30 dark:border-brand-500/30 text-xs text-primary dark:text-brand-500">
                ✓ {selectedUsers.size} {t('pppoe.usersSelectedToImport')}
              </div>
            )}
          </div>
        )}
        {result && (
          <div
            className={`p-3 rounded-lg border ${
              result.stats?.failed > 0
                ? 'bg-orange-50 dark:bg-warn-orange/10 border-orange-300 dark:border-warn-orange/30'
                : 'bg-green-50 dark:bg-green-500/10 border-green-300 dark:border-green-500/30'
            }`}
          >
            <div className="text-xs space-y-1">
              <div className="font-medium text-foreground">{result.message}</div>
              <div className="flex gap-4 text-[11px]">
                <span className="text-green-600 dark:text-green-500">✓ تم الاستيراد: {result.stats?.imported}</span>
                <span className="text-orange-500 dark:text-warn-orange">⊘ تم التخطي: {result.stats?.skipped}</span>
                <span className="text-red-500 dark:text-red-500">✗ فشل: {result.stats?.failed}</span>
              </div>
              {result.errors && result.errors.length > 0 && (
                <div className="mt-2 text-[11px] text-red-500 dark:text-red-500">
                  أخطاء:{' '}
                  {result.errors.map((e: { username: string; error: string }) => `${e.username}: ${e.error}`).join(', ')}
                </div>
              )}
            </div>
          </div>
        )}
        <div className="p-3 bg-primary/10 dark:bg-brand-500/10 border border-primary/30 dark:border-brand-500/30 rounded-lg text-[11px] text-primary dark:text-brand-300">
          <p className="font-medium mb-1 flex items-center gap-1.5">
            <Info className="w-3.5 h-3.5 shrink-0" />
            <span>{t('pppoe.infoTitle')}</span>
          </p>
          <ul className="list-disc list-inside space-y-0.5 text-primary/90 dark:text-brand-200/90">
            <li>{t('pppoe.syncInfo1')}</li>
            <li>{t('pppoe.syncInfo2')}</li>
            <li>{t('pppoe.syncInfo3')}</li>
            <li>{t('pppoe.syncInfo4')}</li>
            <li>{t('pppoe.syncInfo5')}</li>
          </ul>
        </div>
      </ModalBody>
      <ModalFooter>
        <ModalButton variant="secondary" onClick={onClose}>
          {t('common.cancel')}
        </ModalButton>
        <ModalButton variant="primary" onClick={onImport} disabled={!profileId || selectedUsers.size === 0 || syncing}>
          {syncing ? (
            <>
              <RefreshCcw className="h-3 w-3 animate-spin mr-1" />
              {t('pppoe.importing')}
            </>
          ) : (
            <>
              <Download className="h-3 w-3 mr-1" />
              {t('pppoe.importUsers')} {selectedUsers.size}
            </>
          )}
        </ModalButton>
      </ModalFooter>
    </SimpleModal>
  );
}
