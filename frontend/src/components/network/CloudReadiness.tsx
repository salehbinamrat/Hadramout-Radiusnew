'use client';

import { useState } from 'react';
import { markStage, stages, writers, type Topology } from '../../lib/cloud-readiness';

export function CloudReadiness() {
  const [mode, setMode] = useState<Topology>('aws');
  const [done, setDone] = useState(0);
  return <section className="space-y-3 rounded-lg border p-4 text-foreground">
    <label>نمط التشغيل
      <select className="min-h-11 w-full rounded-md border bg-background px-3" value={mode}
        onChange={e => { setMode(e.target.value as Topology); setDone(0); }}>
        <option value="aws">AWS فقط</option>
        <option value="gateway">Dell مع بوابة AWS</option>
        <option value="hybrid">هجين بنطاقات مستقلة</option>
      </select>
    </label>
    <p>{writers[mode]}</p>
    <p className="text-sm text-muted-foreground">قائمة يدوية مؤقتة لموقع واحد. لا تقيس حالة الشبكة ولا تغيّر إعداداتها. يحتاج الراوتر غير المتاح إلى تجهيز محلي أولًا.</p>
    <output aria-live="polite">راجعت {done} من {stages.length}</output>
    {stages.map((message, i) =>
      <label key={message} className="flex min-h-11 items-center gap-3 text-sm">
        <input type="checkbox" style={{width:20,height:20,flexShrink:0}} checked={done > i} disabled={done < i}
          onChange={() => setDone(markStage(done, i))}/>{message}
      </label>)}
    <button className="min-h-11 rounded border px-4" type="button" onClick={() => setDone(0)}>بدء مراجعة موقع آخر</button>
  </section>;
}
