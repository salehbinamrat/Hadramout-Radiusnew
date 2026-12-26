'use client';

import { FileText, Printer } from 'lucide-react';
import {
  SimpleModal,
  ModalHeader,
  ModalTitle,
  ModalDescription,
  ModalBody,
  ModalFooter,
  ModalButton,
} from '@/components/cyberpunk';
import type { PppoeUser } from '../types';

export interface PrintPppoeInvoiceModalProps {
  user: PppoeUser | null;
  cancelLabel: string;
  onClose: () => void;
  onPrint: (user: PppoeUser, format: 'standard' | 'thermal') => void;
}

export function PrintPppoeInvoiceModal({
  user,
  cancelLabel,
  onClose,
  onPrint,
}: PrintPppoeInvoiceModalProps) {
  return (
    <SimpleModal isOpen={user !== null} onClose={onClose} size="sm">
      <ModalHeader>
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-full bg-primary/15 border border-primary/30">
            <Printer className="w-4 h-4 text-primary" />
          </div>
          <div>
            <ModalTitle>اختر نوع الطابعة</ModalTitle>
            <ModalDescription className="font-mono">{user?.name}</ModalDescription>
          </div>
        </div>
      </ModalHeader>
      <ModalBody className="space-y-2 pb-2">
        <button
          onClick={() => user && onPrint(user, 'standard')}
          className="flex items-center gap-3 w-full px-4 py-3 rounded-xl ao-gradient-primary text-white hover:brightness-110 transition-colors"
        >
          <FileText className="w-5 h-5 flex-shrink-0" />
          <div className="text-left">
            <div className="text-sm font-bold">طابعة عادية (A4)</div>
            <div className="text-[11px] opacity-80">A4 / Letter &mdash; فاتورة كاملة</div>
          </div>
        </button>
        <button
          onClick={() => user && onPrint(user, 'thermal')}
          className="flex items-center gap-3 w-full px-4 py-3 rounded-xl bg-card text-foreground border border-border hover:bg-muted transition-colors"
        >
          <Printer className="w-5 h-5 flex-shrink-0" />
          <div className="text-left">
            <div className="text-sm font-bold">طابعة حرارية</div>
            <div className="text-[11px] opacity-80">58mm / 80mm &mdash; إيصال حراري</div>
          </div>
        </button>
      </ModalBody>
      <ModalFooter>
        <ModalButton variant="secondary" onClick={onClose}>
          {cancelLabel}
        </ModalButton>
      </ModalFooter>
    </SimpleModal>
  );
}
