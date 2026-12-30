'use client'

import { useEffect, useRef, useState } from 'react'
import { CheckCircle, Loader2, Upload } from 'lucide-react'
import { backupError, selectBackup, uploadBackup } from '@/lib/backup-upload'

export default function BackupUpload({ canUpload, onSaved }: { canUpload: boolean, onSaved: () => void }) {
  const [selection, setSelection] = useState<ReturnType<typeof selectBackup> | null>(null)
  const [proof, setProof] = useState<Awaited<ReturnType<typeof uploadBackup>> | null>(null)
  const [error, setError] = useState('')
  const [received, setReceived] = useState<number | null>(null)
  const active = useRef<AbortController | null>(null)
  const busy = received !== null
  useEffect(() => () => active.current?.abort(), [])

  function choose(files: File[]) {
    if (!files.length || active.current) return
    setProof(null)
    setError('')
    try {
      setSelection(selectBackup(files))
    } catch (e) {
      setSelection(null)
      setError(backupError(e))
    }
  }

  async function upload(save: boolean) {
    if (!canUpload || !selection || active.current) return
    const controller = new AbortController()
    active.current = controller
    setError('')
    setProof(null)
    setReceived(0)
    try {
      const result = await uploadBackup(selection, save, controller.signal, setReceived)
      if (controller.signal.aborted) return
      setProof(result)
      if (result.savedFilename) {
        setSelection(null)
        onSaved()
      }
    } catch (e) {
      if (!controller.signal.aborted) setError(backupError(e))
    } finally {
      active.current = null
      setReceived(null)
    }
  }

  return (
    <section className="ao-card min-w-0 space-y-3 p-4 sm:p-6" aria-labelledby="backup-upload-title">
      <h3 id="backup-upload-title" className="flex items-center gap-2 text-lg font-semibold text-foreground">
        <Upload className="h-5 w-5" /> رفع نسخة احتياطية
      </h3>
      <p className="text-sm text-muted-foreground">
        اختر نسخة من جهازك أو من البوت بصيغة SQL أو SQL.GZ أو ENC. إذا قسّمها البوت، اختر كل الأجزاء معًا.
        يُفحص الملف في قاعدة معزولة دون استبدال بيانات التشغيل.
      </p>
      {!canUpload ? <p role="status">يتطلب الرفع صلاحية تعديل الإعدادات للمشرف العام.</p> : <>
        {/* Android pickers can hide .enc and .partNN when restricted by accept. Validate after selection. */}
        <label className="block cursor-pointer rounded-lg border border-dashed border-primary p-3 text-center text-sm font-semibold text-primary focus-within:ring-2">
          {selection ? 'تغيير الملف أو الأجزاء' : 'اختيار ملف النسخة أو أجزائها'}
          <input type="file" multiple aria-label="اختيار ملف النسخة أو أجزائها" disabled={busy}
            onChange={event => {
              choose(Array.from(event.currentTarget.files ?? []))
              event.currentTarget.value = ''
            }}
            className="sr-only"
          />
        </label>
        {selection && (
          <div className="rounded-lg bg-muted p-3 text-sm">
            <bdi className="block break-all font-medium">{selection.name}</bdi>
            <span>{selection.count} ملف · <bdi dir="ltr">{selection.content.size.toLocaleString('en-US')} B</bdi></span>
          </div>
        )}
        {error && <p role="alert" className="break-words rounded-lg bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-300">{error}</p>}
        <div role="status" aria-live="polite" className="text-sm">
          {selection && !busy && !error && !proof && <p>النسخة جاهزة للرفع. اختر الحفظ أو الفحص فقط.</p>}
          {selection && busy && (
            <div className="space-y-2">
              <p className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" />
                {received === selection.content.size ? 'اكتمل الرفع. جارٍ فحص النسخة في قاعدة معزولة…'
                  : 'جارٍ رفع النسخة… ' + Math.floor(received * 100 / selection.content.size) + '%'}
              </p>
              <progress className="w-full" aria-label="تقدم رفع النسخة" max={selection.content.size} value={received} />
            </div>
          )}
          {proof && (
            <div className="space-y-2 rounded-lg bg-emerald-500/10 p-3">
              <p className="flex items-center gap-2 font-medium"><CheckCircle className="h-4 w-4 shrink-0" />
                {proof.savedFilename ? 'نجح الفحص وحُفظت النسخة مشفّرة في سجل النسخ الاحتياطية.' : 'نجح الفحص المعزول دون حفظ نسخة في السجل.'}
              </p>
              {proof.savedFilename && <bdi className="block break-all">{proof.savedFilename}</bdi>}
              <p>لم تُستبدل بيانات التشغيل. الاستعادة الفعلية تتطلب صيانة منفصلة.</p>
              <p>المشتركون {proof.counts.subscribers} · الفواتير {proof.counts.invoices} · الدفعات {proof.counts.payments}</p>
              <details>
                <summary className="cursor-pointer">بصمتا البيانات والمخطط</summary>
                <code dir="ltr" className="block break-all">SQL SHA-256 {proof.sha256}</code>
                <code dir="ltr" className="block break-all">Schema SHA-256 {proof.schema}</code>
              </details>
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={!selection || busy} onClick={() => upload(true)}
            className="grow rounded-lg bg-primary px-4 py-3 font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
            رفع النسخة وحفظها
          </button>
          <button type="button" disabled={!selection || busy} onClick={() => upload(false)}
            className="grow rounded-lg border border-border px-4 py-3 font-medium hover:bg-muted disabled:opacity-50">
            رفع للفحص فقط
          </button>
        </div>
      </>}
    </section>
  )
}
