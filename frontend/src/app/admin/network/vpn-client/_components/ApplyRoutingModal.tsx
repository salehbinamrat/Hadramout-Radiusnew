'use client';

import { Route, XCircle } from 'lucide-react';
import { NumberInput } from '@/components/ui/number-input';
import type { VpnClientSummary } from '../types';

export interface ApplyRoutingFormState {
  host: string;
  port: string;
  username: string;
  password: string;
}

export interface ApplyRoutingModalProps {
  isOpen: boolean;
  client: VpnClientSummary | null;
  form: ApplyRoutingFormState;
  output: string;
  running: boolean;
  onFormChange: (next: ApplyRoutingFormState) => void;
  onExecute: () => void;
  onClose: () => void;
}

export function ApplyRoutingModal({
  isOpen,
  client,
  form,
  output,
  running,
  onFormChange,
  onExecute,
  onClose,
}: ApplyRoutingModalProps) {
  if (!isOpen || !client) return null;

  return (
    <div className="fixed inset-0 bg-slate-950/45 dark:bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-2.5 sm:p-4">
      <div className="ao-card border border-brand-500/50 rounded-2xl max-w-xl w-full p-6 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-brand-500 rounded-lg flex items-center justify-center">
              <Route className="w-5 h-5 text-white" />
            </div>
            <h2 className="text-xl font-bold text-foreground">تطبيق مسارات الخادم</h2>
          </div>
          <button
            onClick={onClose}
            className="p-2 text-muted-foreground hover:text-foreground transition-colors"
            aria-label="إغلاق"
          >
            <XCircle className="w-6 h-6" />
          </button>
        </div>
        <p className="text-sm text-muted-foreground mb-4">
          تطبيق أوامر التوجيه على الخادم الافتراضي <span className="text-brand-500 font-medium">{client.name}</span>
        </p>

        <div className="p-4 rounded-xl border border-brand-500/30 bg-muted/50 dark:bg-slate-900/60 mb-4">
          <p className="text-xs font-bold text-brand-500 mb-3">بيانات اتصال SSH بخادم راديوس</p>
          <input
            className="w-full px-3 py-2 bg-input border border-border rounded-lg text-foreground text-sm mb-2"
            placeholder="عنوان IP خادم RADIUS"
            value={form.host}
            onChange={(e) => onFormChange({ ...form, host: e.target.value })}
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-2">
            <NumberInput
              className="px-3 py-2 bg-input border border-border rounded-lg text-foreground text-sm"
              placeholder="SSH Port"
              type="number"
              value={form.port}
              onChange={(e) => onFormChange({ ...form, port: e.target.value })}
            />
            <input
              className="px-3 py-2 bg-input border border-border rounded-lg text-foreground text-sm"
              placeholder="Username"
              value={form.username}
              onChange={(e) => onFormChange({ ...form, username: e.target.value })}
            />
          </div>
          <input
            className="w-full px-3 py-2 bg-input border border-border rounded-lg text-foreground text-sm"
            placeholder="Password"
            type="password"
            value={form.password}
            onChange={(e) => onFormChange({ ...form, password: e.target.value })}
          />
        </div>

        {output && (
          <div className="mb-4 p-3 bg-gray-100 dark:bg-slate-950 rounded-xl border border-brand-500/20 max-h-52 overflow-y-auto">
            <p className="text-brand-500 text-xs mb-1 font-bold">Output:</p>
            <pre className="text-xs text-green-700 dark:text-green-300 font-mono whitespace-pre-wrap">{output}</pre>
          </div>
        )}

        <div className="flex gap-3">
          <button
            onClick={onClose}
            className="flex-1 px-4 py-2.5 text-sm border border-border rounded-xl text-muted-foreground hover:text-foreground transition-colors"
          >
            إغلاق
          </button>
          <button
            onClick={onExecute}
            disabled={running}
            className="flex-1 px-4 py-2.5 text-sm font-bold bg-brand-500 text-black rounded-xl transition disabled:opacity-50"
          >
            {running ? 'جارٍ التنفيذ…' : 'تطبيق التوجيه'}
          </button>
        </div>
      </div>
    </div>
  );
}
