'use client';

import { Trash2 } from 'lucide-react';
import { SimpleModal, ModalBody, ModalFooter, ModalButton } from '@/components/cyberpunk';

export interface DeletePppoeUserModalProps {
  isOpen: boolean;
  password: string;
  deleting: boolean;
  title: string;
  confirmText: string;
  cancelLabel: string;
  deleteLabel: string;
  onPasswordChange: (value: string) => void;
  onClose: () => void;
  onConfirm: () => void;
}

export function DeletePppoeUserModal({
  isOpen,
  password,
  deleting,
  title,
  confirmText,
  cancelLabel,
  deleteLabel,
  onPasswordChange,
  onClose,
  onConfirm,
}: DeletePppoeUserModalProps) {
  return (
    <SimpleModal isOpen={isOpen} onClose={onClose} size="sm">
      <ModalBody className="text-center py-6">
        <div className="w-14 h-14 bg-red-500/20 rounded-full flex items-center justify-center mx-auto mb-4 border border-red-500/50">
          <Trash2 className="w-7 h-7 text-rose-700 dark:text-rose-400" />
        </div>
        <h2 className="text-base font-bold text-foreground mb-2">{title}</h2>
        <p className="text-xs text-muted-foreground mb-4">{confirmText}</p>
        <div className="text-left">
          <label className="block text-xs font-medium text-muted-foreground mb-1">
            كلمة مرور المدير العام
          </label>
          <input
            type="password"
            value={password}
            onChange={(e) => onPasswordChange(e.target.value)}
            placeholder="أدخل كلمة مرور المدير العام"
            className="w-full px-3 py-2 text-sm bg-background border border-border rounded dark:bg-card dark:border-border focus:ring-2 focus:ring-destructive/30"
            autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !deleting) onConfirm();
            }}
          />
          <p className="text-[11px] text-muted-foreground mt-1">
            لدواعي الأمان، أدخل كلمة مرور المشرف العام لتأكيد حذف المشترك. المشرف العام فقط يمكنه حذف المشتركين.
          </p>
        </div>
      </ModalBody>
      <ModalFooter className="justify-center">
        <ModalButton variant="secondary" onClick={onClose}>
          {cancelLabel}
        </ModalButton>
        <ModalButton variant="danger" onClick={onConfirm} disabled={deleting || !password.trim()}>
          {deleting ? 'جاري الحذف...' : deleteLabel}
        </ModalButton>
      </ModalFooter>
    </SimpleModal>
  );
}
