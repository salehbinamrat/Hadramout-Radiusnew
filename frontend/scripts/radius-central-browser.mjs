// Component test. No network clients or router credentials.
import { build } from 'esbuild';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
const root = path.resolve(process.argv[2] || '.', 'frontend');
const { outputFiles } = await build({
  stdin: {
    contents: `
    import {createRoot} from 'react-dom/client'
    import Connections from './src/components/network/RadiusConnectionStatusPanel'
    import {VoucherAccess} from './src/app/admin/hotspot/voucher/_components/VoucherAccess'
    import {RadiusStockAudit} from './src/app/admin/hotspot/voucher/_components/RadiusStockAudit'
    createRoot(document.getElementById('root')).render(<><Connections/><RadiusStockAudit
      routers={[{id:'n',name:'المختبر'}]} globalAdmin={false}/>
      <section id="paused"><VoucherAccess card={{id:'a',code:'lab',status:'ACTIVE',
        pausedAt:new Date().toISOString(),disconnectState:'awaiting_stop'}}
        canManage={false} refresh={()=>{}}/></section>
      <section id="review-stop"><VoucherAccess card={{id:'b',code:'lab-b',status:'ACTIVE',
        pausedAt:new Date().toISOString(),disconnectState:'pending'}}
        canManage={false} refresh={()=>{}}/></section></>)
  `,
    resolveDir: root,
    loader: 'tsx',
  },
  bundle: true,
  jsx: 'automatic',
  write: false,
  format: 'iife',
  platform: 'browser',
  tsconfig: path.join(root, 'tsconfig.json'),
  define: { 'process.env': '{}', 'process.env.NODE_ENV': '"production"' },
  plugins: [
    {
      name: 'isolated-session',
      setup(builder) {
        builder.onResolve({ filter: /^next-auth\/react$/ }, () => ({ path: 'session', namespace: 'stub' }));
        builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: 'export const useSession=()=>({status:"authenticated",data:{user:{id:"test"}}})',
        }));
      },
    },
  ],
});
const isolation = await build({
  stdin:{contents:`
    import {createRoot} from 'react-dom/client';
    import Preview from './src/app/admin/settings/isolation/mikrotik/page';
    const root=createRoot(document.getElementById('root'));
    window.preview = data=>{ window.settings=data; root.render(<Preview/>); };
  `,resolveDir:root,loader:'tsx'},
  bundle:true,jsx:'automatic',write:false,format:'iife',platform:'browser',
  tsconfig:path.join(root,'tsconfig.json'),define:{'process.env.NODE_ENV':'"production"'},
  plugins:[{name:'preview',setup(b){
    b.onResolve({filter:/^@\//},()=>({path:'settings',namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`
      export const useTranslation=()=>({t:key=>key});
      export const useToast=()=>({addToast(){}});
      export const useApiQuery=()=>({data:{success:true,data:window.settings}});
      export const formatWIB=()=>'lab';
    `}));
  }}],
});
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
try {
  for (const width of [360, 768, 1280, 1440]) {
    const preview=await browser.newPage({viewport:{width,height:850}});
    await preview.setContent('<html dir="rtl"><div id="root"></div></html>');
    await preview.addScriptTag({content:isolation.outputFiles[0].text});
    const data={isolationEnabled:true,isolationIpPool:'10.20.5.128/28',isolationRateLimit:'1M/1M',
      ipRangeInfo:{startIp:'10.20.5.130',endIp:'10.20.5.142',gateway:'10.20.5.129'},
      billingAddress:null,standalone:true,baseUrl:'https://panel.invalid'};
    await preview.evaluate(d=>window.preview(d),data);
    await preview.getByRole('alert').waitFor();
    assert.equal(await preview.locator('button').count(),0);
    await preview.evaluate(d=>window.preview(d),{...data,billingAddress:'10.31.4.10'});
    await preview.getByText('معاينة AWS فقط').waitFor();
    const rules=await preview.locator('pre').allTextContents();
    assert.match(rules.join('\n'),/10\.20\.5\.130-10\.20\.5\.142/);
    assert.match(rules.join('\n'),/to-addresses=10\.31\.4\.10 /);
    assert.doesNotMatch(rules.join('\n'),/panel\.invalid|dst-port=53\b|Redirect HTTPS|api\.midtrans\.com/);
    await preview.close();
    const p = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = [];
    p.setDefaultTimeout(6000);
    p.on('pageerror', (e) => errors.push(e.message));
    await p.setContent('<!doctype html><main id="root" lang="ar" dir="rtl"></main>');
    await p.evaluate(() => {
      window.calls = [];
      window.fetch = async (url, options) => {
        const plane = { labelAr: 'غير مؤكدة', status: 'unverified' };
        if (url === '/api/radius/connection-status')
          return Response.json({
            success: true,
            routers: [
              {
                routerId: 'n',
                routerName: 'مختبر',
                nasname: '192.0.2.10',
                authMode: 'radius',
                planes: {
                  radiusAuth: plane,
                  radiusAccounting: plane,
                  mikrotikApi: plane,
                  coaDisconnect: plane,
                },
                attempts: [
                  {
                    ref: '1234abcd',
                    accepted: true,
                    card: true,
                    label: 'قُبل الدخول',
                    time: new Date().toISOString(),
                    source: '192.0.2.10',
                    declared: '192.0.2.20',
                    elapsed: 12,
                    accounted: null,
                  },
                  ...['other-stop','mismatch'].map((state, i) => ({
                    ref: i ? 'beef9999' : 'beef8888',
                    accepted: true, card: true, label: 'قُبل الدخول', time: new Date().toISOString(),
                    source: '192.0.2.10', declared: null, elapsed: 9, accounted: new Date().toISOString(),
                    stopped: new Date().toISOString(), disconnectAck: true, disconnectEvidence: state,
                    disconnectLabel: i ? 'تعذرت مطابقة محاسبة الفصل مع الجلسة' : 'انتهت الجلسة دون إثبات أن الفصل إداري',
                  })),
                  ...[true, false].map((ack) => ({
                    ref: ack ? 'aaaabbbb' : 'ccccdddd',
                    accepted: true,
                    card: true,
                    label: 'قُبل الدخول',
                    time: new Date().toISOString(),
                    source: '192.0.2.10',
                    declared: '192.0.2.10',
                    elapsed: 9,
                    accounted: new Date().toISOString(),
                    stopped: ack ? null : new Date().toISOString(),
                    disconnectAck: ack,
                  })),
                ],
              },
            ],
          });
        if (url.startsWith('/api/radius/field-check?')) {
          const params = new URL(url, 'https://example.invalid').searchParams;
          if (params.get('routerId') !== 'n' || options.cache !== 'no-store') throw Error();
          const start = '2026-12-21T10:00:00.000Z';
          const since = params.get('since');
          if (since !== null && Number(since) !== Date.parse(start)) throw Error();
          return Response.json({
            start,
            checkedAt: since ? '2026-12-21T10:01:00.000Z' : start,
            truncated: false,
            samples: since
              ? [
                  {
                    ref: 'feed1234',
                    source: '192.0.2.10',
                    status: 'active',
                    decision: 'قُبل الدخول',
                    label: 'جلسة مفتوحة بقراءة حديثة',
                    differentAddress: true,
                    ack: true,
                    inputBytes: '9007199254740993',
                    outputBytes: '0',
                    lastReading: '2026-12-21T10:00:50.000Z',
                    time: '2026-12-21T10:00:01.000Z',
                    privateField: 'excluded',
                  },
                  {
                    ref: 'feed5678',
                    source: '192.0.2.10',
                    status: 'reboot',
                    decision: 'قُبل الدخول',
                    label: 'إغلاق مرتبط بإعادة تشغيل الراوتر دون وصول محاسبة النهاية',
                    differentAddress: false,
                    ack: null,
                    inputBytes: null,
                    outputBytes: null,
                    lastReading: null,
                    time: '2026-12-21T10:00:01.000Z',
                  },
                ]
              : [],
          });
        }
        const body = JSON.parse(options.body);
        window.calls.push({ url, ...body });
        return Response.json({
          scanned: 5,
          healthy: 3,
          conflicts: 1,
          checks: 1,
          replies: 0,
          memberships: 0,
          repairable: 1,
          next: 'next',
          snapshot: 'receipt',
          repaired: body.action === 'repair' ? 1 : 0,
        });
      };
    });
    await p.addScriptTag({ content: outputFiles[0].text });
    const attempts = p.locator('details').filter({ has: p.locator('summary', {hasText:'تتبّع الدخول'}) });
    await attempts.locator('summary').filter({ hasText: 'تتبّع الدخول' }).click();
    await p.getByText(/لم تتأكد محاسبة/).waitFor();
    await p.getByText(/العنوانان مختلفان/).waitFor();
    await p.getByText(/دون إثبات أن الفصل إداري/).waitFor();
    const mismatch = p.getByText(/تعذرت مطابقة محاسبة الفصل مع الجلسة/);
    await mismatch.waitFor();
    assert.doesNotMatch(await mismatch.locator('..').innerText(), /انتهت الجلسة|أكّد الراوتر/);
    await attempts
      .getByText(/بانتظار المحاسبة النهائية/)
      .waitFor();
    await attempts
      .getByText(/انتهت الجلسة دون تأكيد طلب الفصل/)
      .waitFor();
    await p.locator('#paused summary').click();
    await p
      .locator('#paused')
      .getByText(/بانتظار المحاسبة النهائية/)
      .waitFor();
    assert.equal(await p.locator('#paused :is(button,select)').count(), 0);
    await p.locator('#review-stop summary').click();
    await p.locator('#review-stop').getByText(/الفصل غير مؤكد.*سجل المحاسبة/).waitFor();
    assert.equal(await p.locator('#review-stop :is(button,select)').count(), 0);
    await p.locator('summary').filter({ hasText: 'مطابقة الكروت' }).click();
    assert.equal(await p.locator('option[value="*"]').count(), 0);
    await p.locator('select').selectOption('n');
    await p.getByText('معاينة الصفحة').click();
    await p.getByText(/تأكيد استكمال/).click();
    await p.getByText(/استُكملت قواعد/).waitFor();
    await p.getByText('الصفحة التالية').click();
    await p.getByText(/الصفحة 2/).waitFor();
    const calls = await p.evaluate(() => window.calls);
    assert.ok(calls.every((c) => c.routerId === 'n' && c.url === '/api/hotspot/voucher/resync'));
    assert.deepEqual(
      calls.map((c) => [c.action, c.after, c.snapshot]),
      [
        ['preview', '', undefined],
        ['repair', '', 'receipt'],
        ['preview', 'next', undefined],
      ],
    );
    const field = p.locator('details').filter({ hasText: 'تجربة الربط الميدانية' });
    await field.locator('summary').click();
    await field.getByText('بدء جولة').click();
    await field.locator('select').selectOption('3');
    await p.getByText('تحديث الحالة').click();
    await field.getByText('قراءة نتائج الجولة').click();
    await field.getByText(/غياب المحاولة عن السجل/).waitFor();
    await field.getByText('9007199254740993').waitFor();
    await field.getByText(/لم يتأكد انتهاء الجلسة/).waitFor();
    await field.getByText(/راجع سجل إقلاع الراوتر/).waitFor();
    await field.getByText(/دون وصول محاسبة النهاية/).waitFor();
    const pending = p.waitForEvent('download');
    await field.getByText(/حفظ تقرير/).click();
    const raw = await readFile(await (await pending).path(), 'utf8');
    assert.doesNotMatch(raw, /192\.0|excluded|privateField/);
    const downloaded = JSON.parse(raw);
    assert.equal(downloaded.manualCount, 3);
    assert.equal(downloaded.samples[0].disconnectAck, true);
    assert.equal(downloaded.samples[0].status, 'active');
    assert.equal(downloaded.samples[1].status, 'reboot');
    assert.equal(downloaded.samples[1].inputBytes, null);
    assert.equal(downloaded.samples[1].outputBytes, null);
    assert.equal(downloaded.samples[0].inputBytes, '9007199254740993');
    await field.getByRole('button', { name: 'إنهاء الجولة' }).click();
    assert.equal(await field.getByText('feed1234').count(), 0);
    // Exercise the offline worksheet with the actual component download.
    const sheet = await browser.newPage({
      viewport: { width, height: 900 }, colorScheme: width===360 || width===1280 ? 'dark' : 'light',
    });
    sheet.on('pageerror', e => errors.push(e.message));
    sheet.setDefaultTimeout(4000);
    await sheet.setContent(await readFile(new URL('../../docs/qualification/field-53-ar.html', import.meta.url), 'utf8'));
    const save = sheet.locator('#save');
    assert.ok(await save.isDisabled());
    await sheet.locator('#sha').fill('0'.repeat(40));
    assert.ok(await save.isDisabled());
    await sheet.locator('#sha').fill('b'.repeat(40));
    assert.ok(await save.isDisabled(), 'never label a different build as this kit');
    const fieldRevision=await sheet.locator('#expected-revision').textContent();
    await sheet.locator('#sha').fill(fieldRevision.toUpperCase());
    assert.ok(await save.isEnabled());
    assert.equal(await sheet.locator('#identity').count(),1);
    await sheet.locator('select#identity').selectOption('observed');
    const upload = (id, file) => sheet.locator('#'+id).setInputFiles({
      name: 'private-name.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)),
    });
    await sheet.getByText('فحص أولي اختياري', { exact:false }).click();
    const inventory = {schema:'radiusnew-debian13-lab/v1',release:'HOLD',status:'INVENTORY_ONLY',
      layout:'no-known-markers',debian13:true,systemd:true,clock:'synced',architecture:'aarch64',
      varFreeMiB:16000,missingTools:[],issues:[]};
    await upload('inventory',inventory);
    await sheet.locator('#host').filter({hasText:'اكتمل الجرد الأولي'}).waitFor();
    await upload('inventory',{...inventory,layout:'existing-or-partial'});
    await sheet.locator('#host').filter({hasText:'تعذرت قراءة الجرد'}).waitFor();
    await upload('inventory',{...inventory,missingTools:['private-name'],status:'REVIEW',issues:['check-tools']});
    await sheet.locator('#host').filter({hasText:'تعذرت قراءة الجرد'}).waitFor();
    await upload('inventory',{...inventory,layout:'existing-or-partial',status:'REVIEW',issues:['review-existing-host']});
    await sheet.locator('#host').filter({hasText:'أوقف مسار التثبيت'}).waitFor();
    assert.ok(await sheet.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await upload('a', {...downloaded,samples:[]});
    await upload('b', {...downloaded,samples:[]});
    await sheet.getByText(/التقرير نفسه/).waitFor();
    assert.ok(await save.isDisabled());
    await sheet.getByRole('button', {name:'إزالة تقرير B'}).click();
    await upload('a', downloaded);
    await sheet.getByText(/إقرار دون نهاية مكتملة 1/).waitFor();
    assert.match(await sheet.locator('#outa').innerText(),/اختلاف العدد اليدوي/);
    await upload('b', downloaded);
    await sheet.getByText(/التقرير نفسه/).waitFor();
    assert.ok(await save.isDisabled());
    // Reading the same attempts again changes checkedAt and can return a subset.
    await upload('b', {...downloaded,checkedAt:'2026-12-21T10:02:00.000Z',samples:downloaded.samples.slice(0,1)});
    await sheet.locator('#outb').filter({hasText:'المحاولات 1'}).waitFor();
    assert.ok(await save.isDisabled(), 'a second read of A cannot be evidence for B');
    await sheet.getByRole('button', {name:'إزالة تقرير B'}).click();
    assert.ok(await save.isEnabled(), 'one-router observations can be saved as partial');
    for (const bad of [
      { ...downloaded, samples:[{...downloaded.samples[0],lastReading:downloaded.start}] },
      { ...downloaded, samples:[{...downloaded.samples[0],inputBytes:'18446744073709551616'}] },
      { ...downloaded, samples:[{...downloaded.samples[1],inputBytes:'100'}] },
      { ...downloaded, samples:[{...downloaded.samples[0],status:['ended']}] },
      { ...downloaded, samples:[{...downloaded.samples[0],differentAddress:'yes'}] },
      { ...downloaded, source:'192.0.2.1' },
      { ...downloaded, samples: [downloaded.samples[0],downloaded.samples[0]] },
      { ...downloaded, samples: [{}] },
      { ...downloaded, checkedAt:'invalid' },
    ]) {
      await upload('b', bad);
      await sheet.locator('#outb').filter({hasText:'تعذرت مطابقة الملف'}).waitFor();
      assert.ok(await save.isDisabled(), 'an invalid selection must not silently disappear from the summary');
    }
    await upload('b', {...downloaded,manualCount:1,samples:[{...downloaded.samples[0],ref:'0000beef',status:'ended'}]});
    await sheet.locator('#outb').filter({hasText:'إقرار مع نهاية وعدادات 1'}).waitFor();
    assert.ok(await sheet.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await sheet.locator('#disconnectA').selectOption('issue');
    const receipt = sheet.waitForEvent('download');
    await save.click();
    const summary = await readFile(await (await receipt).path(),'utf8');
    assert.doesNotMatch(summary,/feed1234|private-name|beef|9007199254740993|aarch64|existing-or-partial|192\.0/);
    const record = JSON.parse(summary);
    assert.equal(record.release,'HOLD');
    assert.equal(record.reportedRevision,fieldRevision);
    assert.equal(record.observations.identity,'observed');
    assert.equal(Object.keys(record.observations).length,11);
    assert.equal(record.observations.disconnectA,'issue');
    assert.equal(record.observations.disconnectB,'unrun');
    assert.equal(record.reports.a.ackWithoutEnd,1);
    assert.equal(record.reports.b.ackAndEnd,1);
    assert.equal(record.reports.a.addressDifferences,1);
    assert.equal(record.reports.a.reasons.includes('count-mismatch'),true);
    assert.equal(record.reports.a.reasons.includes('ack-without-end'),true);
    assert.equal(record.reports.a.reasons.includes('unmatched'),true);
    assert.equal(record.reports.b.reasons.includes('count-mismatch'),false);
    await sheet.goto('about:blank');
    await sheet.setContent(await readFile(new URL('../../docs/audit/field-kit-ar.html',import.meta.url),'utf8'));
    await sheet.getByText('قراءة فحوص AWS المحلية',{exact:true}).click();
    assert.ok(await sheet.locator('#updates').isVisible());
    assert.ok(await sheet.locator('#updates').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
    const preflight={schema:'radiusnew-aws/v1',release:'HOLD',status:'PASS',
      checks:{mode:true,domain:true,staticIPv4:true,privateRadius:true,bound:true,dns:true,tlsFiles:true}};
    const runtime={...preflight,revision:await sheet.locator('#revision').textContent(),
      checks:{...preflight.checks,webCommit:true,apiAndDb:true,httpsApiAndDb:true,redirect:true,
        nginx:true,mariadb:true,freeradius:true,'pm2-salfanet':true}};
    assert.equal(runtime.revision,fieldRevision);
    await upload('preflight',preflight);
    await sheet.locator('#preflight-result').filter({hasText:'اجتاز الملف'}).waitFor();
    await upload('preflight',{...preflight,checks:{...preflight.checks,bound:false}});
    await sheet.locator('#preflight-result').filter({hasText:'غير متوافق'}).waitFor();
    await upload('runtime',{...runtime,revision:'0'.repeat(40)});
    await sheet.locator('#runtime-result').filter({hasText:'غير متوافق'}).waitFor();
    await upload('runtime',{...runtime,status:'REVIEW',checks:{...runtime.checks,httpsApiAndDb:false}});
    await sheet.locator('#runtime-result').filter({hasText:'بوابة HTTPS'}).waitFor();
    await upload('runtime',{...runtime,credentials:'PRIVATE'});
    await sheet.locator('#runtime-result').filter({hasText:'غير متوافق'}).waitFor();
    await upload('runtime',runtime);
    await sheet.locator('#runtime-result').filter({hasText:'اجتاز الملف'}).waitFor();
    await upload('reboot',{...runtime,revision:'b'.repeat(40)});
    await sheet.locator('#reboot-result').filter({hasText:'غير متوافق'}).waitFor();
    await upload('reboot',runtime);
    await sheet.locator('#boot-result').filter({hasText:'بيانات الإقلاع'}).waitFor();
    const first={...runtime,boot:{fingerprint:'c'.repeat(64),sampledAt:1710000000}};
    const second={...runtime,boot:{fingerprint:'d'.repeat(64),sampledAt:1710000555}};
    await upload('runtime',first);
    await upload('reboot',first);
    await sheet.locator('#boot-result').filter({hasText:'الإقلاع نفسه'}).waitFor();
    const [duplicate]=await Promise.all([sheet.waitForEvent('download'),sheet.locator('footer button').click()]);
    assert.equal(JSON.parse(await readFile(await duplicate.path(),'utf8')).aws.reboot,'review');
    await upload('reboot',second);
    await sheet.locator('#boot-result').filter({hasText:'اختلفت بصمتا'}).waitFor();
    await upload('runtime',{...first,boot:{...first.boot,sampledAt:1710000600}});
    await sheet.locator('#boot-result').filter({hasText:'ترتيب'}).waitFor();
    await upload('runtime',{...first,boot:{...first.boot,extra:'PRIVATE'}});
    await sheet.locator('#runtime-result').filter({hasText:'غير متوافق'}).waitFor();
    await upload('runtime',first);
    await sheet.locator('#boot-result').filter({hasText:'اختلفت بصمتا'}).waitFor();
    await upload('reboot',{...second,status:'REVIEW',checks:{...runtime.checks,freeradius:false}});
    await sheet.locator('#reboot-result').filter({hasText:'FreeRADIUS'}).waitFor();
    assert.equal(await sheet.locator('#s2').inputValue(),'pending');
    assert.equal(await sheet.locator('select[id^=s]').count(),18);
    assert.equal(await sheet.locator('#hybrid select').count(),9);
    await sheet.locator('#hybrid-enroll').selectOption('failed');
    await sheet.locator('#hybrid-identity').selectOption('observed');
    await sheet.locator('#hybrid-accounting').selectOption('blocked');
    await sheet.locator('#hybrid-isolation').selectOption('observed');
    await sheet.locator('#hybrid-outage').selectOption('failed');
    await sheet.locator('#hybrid-restart').selectOption('blocked');
    assert.ok(await sheet.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    const [exported]=await Promise.all([sheet.waitForEvent('download'),
      sheet.getByRole('button',{name:'تنزيل ملخص المراجعة'}).click()]);
    const journal=await readFile(await exported.path(),'utf8');
    assert.doesNotMatch(journal,/PRIVATE|private-name|tlsFiles|nginx|fingerprint|sampledAt|c{64}|d{64}/);
    assert.deepEqual(JSON.parse(journal).aws,{preflight:'invalid',runtime:'local-pass',reboot:'review'});
    assert.equal(JSON.parse(journal).release,'HOLD');
    assert.equal(JSON.parse(journal).code,runtime.revision);
    assert.deepEqual(JSON.parse(journal).hybrid,{identity:'observed',enroll:'failed',management:'pending',
      isolation:'observed',accounting:'blocked',outage:'failed',restart:'blocked',recovery:'pending',retire:'pending'});
    assert.deepEqual(JSON.parse(journal).items,Array.from({length:18},(_,i)=>({id:i+1,state:'pending'})));
    await sheet.close();
    assert.deepEqual(errors, []);
    await p.close();
    console.log(
      'Diagnostics, disconnect evidence, private field export, offline worksheet, scoped preview, repair and next page passed at',
      width,
    );
  }
} finally {
  await browser.close();
}
