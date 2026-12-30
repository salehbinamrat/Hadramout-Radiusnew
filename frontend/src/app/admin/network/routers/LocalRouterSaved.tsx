'use client'

import { useEffect, useState } from 'react'

type Props = {
  generated: string
  close: () => void
}

// Only a new key supplied in this form can be shown. Closing or navigating discards it.
export default function LocalRouterSaved({ generated, close }: Props) {
  const [visible, setVisible] = useState(false)
  const [message, setMessage] = useState('')
  useEffect(() => {
    if (!visible) return
    const hide = () => setVisible(false)
    const timer = window.setTimeout(hide, 30000)
    window.addEventListener('blur', hide)
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('blur', hide)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [visible])

  async function copy() {
    try {
      await navigator.clipboard.writeText(generated)
      setMessage('تم نسخ مفتاح RADIUS. احفظه في مدير كلمات المرور.')
    } catch {
      setMessage('تعذّر النسخ من المتصفح. أظهر المفتاح وانسخه يدويًا.')
    }
  }

  return <div className="space-y-2 border-b bg-primary/5 p-4 text-sm">
    <p>احفظ مفتاح RADIUS الجديد الآن. يتاح نسخه مع السكربت لمدة خمس دقائق ما دمت في هذه الصفحة.</p>
    <code dir="ltr" className="block select-all break-all rounded-lg bg-muted p-2">{visible ? generated : '••••••••••••••••'}</code>
    <div className="flex flex-wrap gap-4">
      <button type="button" className="min-h-11 underline" onClick={copy}>نسخ مفتاح RADIUS</button>
      <button type="button" className="min-h-11 underline" onClick={() => setVisible(!visible)}>{visible ? 'إخفاء المفتاح' : 'إظهار المفتاح مؤقتًا'}</button>
    </div>
    {message && <p role="status">{message}</p>}
    <button type="button" className="min-h-11 underline" onClick={close}>إزالة المفتاح من الصفحة</button>
  </div>
}
