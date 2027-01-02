// Real editor, local image files and downloads in isolated Chromium.
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const frontend=path.join(process.argv[2],'frontend');
const tmp=path.dirname(fileURLToPath(import.meta.url));
const bundle=await build({
 stdin:{contents:"import React from 'react';import {createRoot} from 'react-dom/client';import Editor from './src/components/hotspot/VoucherVisualEditor';createRoot(document.getElementById('root')).render(<Editor onValidateDesign={async d=>{if(d.background?.type!=='image/png')throw new Error('expected image');}}/>);",resolveDir:frontend,loader:'tsx'},
 bundle:true,write:false,jsx:'automatic',platform:'browser',format:'iife',
 nodePaths:[path.join(tmp,'node_modules')],
 plugins:[{name:'local-source',setup(b){
  b.onResolve({filter:/^@\/lib\/(voucher-visual-layout|voucher-design-file|voucher-print-preview|voucher-sheet)$/},args=>({path:path.join(frontend,'src',args.path.slice(2)+'.ts')}));
 }}]
});
const js=bundle.outputFiles[0].text;
const server=createServer((req,res)=>{
 if(req.url==='/'){res.writeHead(200,{'content-type':'text/html; charset=utf-8'});return res.end('<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body><div id="root"></div><script src="/bundle.js"></script></body></html>');}
 if(req.url==='/bundle.js'){res.writeHead(200,{'content-type':'text/javascript'});return res.end(js);}
 res.writeHead(404);res.end();
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined});
try{
 const page=await browser.newPage({viewport:{width:393,height:870},acceptDownloads:true});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 if(process.env.OWNERS_CSS)await page.route('**/fixture.css',route=>route.fulfill({path:process.env.OWNERS_CSS,contentType:'text/css'}));
 await page.goto('http://127.0.0.1:'+server.address().port+'/#voucher-visual-editor');
 if(process.env.OWNERS_CSS)await page.addStyleTag({url:'/fixture.css'});
 const name=page.getByLabel('اسم القالب',{exact:true});
 const width=page.getByLabel('عرض الكرت (mm)',{exact:true});
 const mode=page.getByRole('combobox',{name:'نمط معاينة الكرت',exact:true});
 const image=page.getByAltText('خلفية الكرت',{exact:true});
 const upload=page.getByLabel('صورة خلفية الكرت',{exact:true});
 const restore=page.getByLabel('استيراد قالب JSON',{exact:true});
 await name.waitFor();
 await name.fill('قالب صورة تجريبي');
 const height=page.getByLabel('ارتفاع الكرت (mm)',{exact:true});
 for (const screen of [393,1440]) {
   await page.setViewportSize({width:screen,height:870});
   assert.equal(await height.inputValue(),'35');
   await height.selectOption('19');
   assert.equal(await height.inputValue(),'19');
   await height.selectOption('custom');
   const field=page.getByRole('textbox',{name:'القيمة المخصّصة'});
   await field.fill('');
   await field.pressSequentially('1');
   assert.equal(await field.inputValue(),'1');
   assert.equal(await height.inputValue(),'19');
   assert.equal(await page.getByRole('button',{name:'تطبيق',exact:true}).isDisabled(),true);
   await field.fill('١٩٫٥');
   await field.press('Enter');
   assert.equal(await height.inputValue(),'19.5');
   await height.selectOption('custom');
   await field.fill('111');
   await field.press('Escape');
   assert.equal(await height.inputValue(),'19.5');
   await height.selectOption('35');
 }
 await page.setViewportSize({width:393,height:870});
 await height.selectOption('19');
 const capacity=page.getByTestId('sheet-capacity');
 const readings=async(expected,max)=>assert.deepEqual(await capacity.locator('strong').allTextContents(),[String(expected),String(max)]);
 const columns=page.getByLabel('الأعمدة (A4)',{exact:true});
 const rows=page.getByLabel('الصفوف (A4)',{exact:true});
 const margin=page.getByLabel('الهوامش (mm)',{exact:true});
 const gap=page.getByLabel('المسافة (mm)',{exact:true});
 // A hidden manual grid must not replace the displayed automatic axis.
 await width.selectOption('custom');
 const widthEntry=page.getByRole('textbox',{name:'القيمة المخصّصة'});
 await widthEntry.fill('٤٢');await widthEntry.press('Enter');
 await height.selectOption('33');
 await columns.selectOption('3'); await rows.selectOption('7');
 await margin.selectOption('0'); await gap.selectOption('0');
 const auto=()=>capacity.getByRole('button',{name:'تلقائي',exact:true}).click();
 await auto(); await readings(45,45);
 await columns.selectOption('4');
 await readings(36,45);
 assert.equal(await rows.inputValue(),'9');
 assert.match(await capacity.textContent(),/صفحات 28 /);
 await auto();await rows.selectOption('7');
 assert.equal(await columns.inputValue(),'5');
 await readings(35,45);
 await auto();await capacity.getByRole('button',{name:'يدوي',exact:true}).click();
 await readings(45,45);
 console.log('PASS HRN-13 auto 5x9 to 4x9 (28 pages per 1000), then 5x7 and explicit manual 5x9');
 await height.selectOption('19');
 await width.selectOption('60');
 await margin.selectOption('1');
 await gap.selectOption('0');
 await columns.selectOption('3');
 await rows.selectOption('7');
 await readings(21,45);
 await columns.selectOption('4');
 await readings('—',45);
 await capacity.getByRole('button',{name:/تصحيح التوزيع/}).click();
 await readings(45,45);
 await rows.selectOption('6');
 await readings(18,45);
 await capacity.getByRole('button',{name:/استخدام أقصى/}).click();
 await readings(45,45);
 await capacity.getByRole('button',{name:'تلقائي',exact:true}).click();
 await width.selectOption('50');
 await margin.selectOption('5');
 await readings(60,60);
 await gap.selectOption('1');
 await readings(42,42);
 await gap.selectOption('0');
 await height.selectOption('20');
 await readings(56,56);
 await height.selectOption('19');
 await margin.selectOption('0');
 await readings(60,60);
 await width.selectOption('90');
 await readings(30,30);
 console.log('PASS G11 immediate capacity, overflow correction and auto layout for all six controls in Chromium');
 // Use Chromium's own encoder to create a valid raster image, no remote asset.
 const png=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=180;c.height=70;const ctx=c.getContext('2d');ctx.fillStyle='#176e61';ctx.fillRect(0,0,180,70);return c.toDataURL('image/png').split(',')[1];});
 const bordered=await page.evaluate(()=>{
   const c=document.createElement('canvas');c.width=180;c.height=70;
   const ctx=c.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,180,70);
   ctx.fillStyle='#176e61';ctx.fillRect(3,4,170,61);
   return c.toDataURL().split(',')[1];
 });
 const fit=page.getByRole('combobox',{name:'ملاءمة الصورة'});
 await fit.selectOption('fill');
 await upload.setInputFiles({name:'border.png',mimeType:'image/png',buffer:Buffer.from(bordered,'base64')});
 const crop=page.getByRole('button',{name:/قص الحواف البيضاء إلى 170 × 61/});
 await crop.waitFor();
 assert.equal(await image.evaluate(img=>img.naturalWidth),180);
 await crop.click();
 await page.waitForFunction(()=>document.querySelector('img')?.naturalWidth===170);
 assert.deepEqual([await fit.inputValue(),await width.inputValue(),await height.inputValue()],['fill','90','19']);
 await page.getByRole('button',{name:'تراجع عن قص الخلفية'}).click();
 await crop.waitFor();
 assert.equal(await image.evaluate(img=>img.naturalWidth),180);
 console.log('PASS original raster untouched until explicit trim, undo restores pixels without changing size or fill');
 await upload.setInputFiles({name:'fixture.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
 await image.waitFor({state:'visible'});
 console.log('CHECK: image decoded; select accessible preview mode');
 await mode.selectOption('username-only');
 assert.equal(await page.getByRole('button',{name:'كلمة المرور',exact:true}).count(),0);
 await page.getByRole('button',{name:'فحص التصميم',exact:true}).click();
 await page.getByText('اجتازت النسخة فحص الخادم بنجاح.',{exact:true}).waitFor();
 if(process.env.PLAN_SHOTS){
   const cap=page.getByTestId('sheet-capacity');
   await cap.getByRole('button',{name:'تلقائي',exact:true}).click();
   await cap.screenshot({path:path.join(process.env.PLAN_SHOTS,'auto.png')});
   assert.equal(await cap.locator('strong').first().innerText(),await cap.locator('strong').last().innerText());
   await page.route('**/api/voucher-templates/preview-pdf*',async route=>{
     const body=route.request().postDataJSON();
     assert.equal(body.a4.distribution,'auto');
     const {execFileSync}=await import('node:child_process');
     const output=path.join(process.env.PLAN_SHOTS,'../pdf/editor-unsaved.pdf');
     execFileSync(process.execPath,['--conditions=react-server','--import','tsx','-e',`
       const fs=require('node:fs');
       require('./src/server/services/voucher-preview-pdf.ts').previewPdf(JSON.parse(fs.readFileSync(0,'utf8')),10)
       .then(({bytes})=>fs.writeFileSync(process.argv[1],bytes));
     `,output],{cwd:path.join(frontend,'../backend'),input:JSON.stringify(body),env:{...process.env,RADIUSPLUS_LAB_MARIADB:'1'}});
     const pdf=await readFile(output);assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
     await route.fulfill({contentType:'application/pdf',body:pdf});
   });
   await page.evaluate(()=>{window.open=()=>null;});
   await page.getByRole('button',{name:'معاينة PDF',exact:true}).click();
   await page.getByText('تنزيل المعاينة',{exact:true}).waitFor();
   await page.getByText('فتح ملف PDF',{exact:true}).scrollIntoViewIfNeeded();
   await page.screenshot({path:path.join(process.env.PLAN_SHOTS,'preview.png')});
   await cap.getByRole('button',{name:'يدوي',exact:true}).click();
 }
 console.log('CHECK: export portable image design');
 const downloaded=page.waitForEvent('download');
 await page.getByRole('button',{name:'تصدير JSON',exact:true}).click();
 const download=await downloaded;
 assert.equal(download.suggestedFilename(),'قالب-صورة-تجريبي.json');
 const data=await readFile(await download.path());
 const design=JSON.parse(data.toString('utf8'));
 assert.equal(design.version,2);assert.ok(design.a4);assert.equal(design.name,'قالب صورة تجريبي');assert.equal(design.size.width,90);assert.equal(design.size.height,19);assert.equal(design.mode,'username-only');assert.equal(design.background.base64,png);
 console.log('CHECK: malformed import preserves the current image and name');
 await restore.setInputFiles({name:'bad-with-image.json',mimeType:'application/json',buffer:Buffer.from('{"version":999}')});
 await page.getByText('ملف التصميم غير صالح أو الصورة غير قابلة للقراءة.',{exact:false}).waitFor();
 assert.equal(await name.inputValue(),'قالب صورة تجريبي');
 assert.equal(await image.evaluate(el=>el.naturalWidth),180);
 await name.fill('تصميم مؤقت');
 await page.getByRole('button',{name:'إزالة صورة الخلفية',exact:true}).click();
 await image.waitFor({state:'detached'});
 await restore.setInputFiles({name:'bad.json',mimeType:'application/json',buffer:Buffer.from('{"version":999}')});
 await page.getByText('ملف التصميم غير صالح أو الصورة غير قابلة للقراءة.',{exact:false}).waitFor();
 assert.equal(await name.inputValue(),'تصميم مؤقت');assert.equal(await image.count(),0);
 console.log('CHECK: restore valid image design');
 await restore.setInputFiles({name:'design.json',mimeType:'application/json',buffer:data});
 await page.getByText('تم استيراد التصميم بنجاح — اضغط "حفظ القالب على الخادم" لاعتماده.',{exact:true}).waitFor();
 assert.equal(await name.inputValue(),'قالب صورة تجريبي');assert.equal(await width.inputValue(),'90');assert.equal(await mode.inputValue(),'username-only');
 await image.waitFor({state:'visible'});
 assert.equal(await image.evaluate(el=>el.naturalWidth),180);
 assert.equal(await page.getByRole('button',{name:'كلمة المرور',exact:true}).count(),0);
 await mode.selectOption('different');
 assert.equal(await page.getByRole('button',{name:'كلمة المرور',exact:true}).count(),1);
 console.log('CHECK: reload a saved server background and export the same bytes');
 await page.route('**/api/voucher-templates',route=>route.fulfill({json:[{
   id:'legacy', name:'قديم', visualConfig:null, isDefault:false,
   htmlTemplate:'<table><script>window.__legacyExecuted=true</script></table>',
   backgroundImage:'data:image/png;base64,'+png,
 },{
   id:'saved-template',name:'قالب محفوظ',htmlTemplate:'<div></div>',isDefault:true,profiles:[{id:'p1',name:'باقة'}],
   visualConfig:{size:design.size,mode:design.mode,fit:design.fit,items:design.items},
   backgroundImage:'data:image/png;base64,'+png,
 }]}));
 await page.route('**/api/hotspot/profiles',route=>route.fulfill({json:[{id:'p1',name:'باقة'}]}));
 await page.reload();
 const selector=page.getByRole('combobox',{name:'القوالب المحفوظة على الخادم'});
 await selector.locator('option[value="saved-template"]').waitFor({state:'attached'});
 await selector.selectOption('legacy');
 await page.getByText(/تعذّر تحويل القالب بدقة.*جدول، محتوى نشط/).waitFor();
 assert.equal(await page.evaluate(()=>window.__legacyExecuted),undefined);
 assert.equal(await page.getByRole('button',{name:'تحديث القالب على الخادم',exact:true}).isDisabled(),true);
 await page.getByRole('button',{name:'نسخ القالب',exact:true}).click();
 await page.getByText(/راجع الخلفية وحقل الرقم/).waitFor();
 console.log('PASS J10 unsupported table and script inert, original locked, empty rebuild cannot be saved');
 await selector.selectOption('saved-template');
 assert.equal(await height.inputValue(),'19');
 await image.waitFor({state:'visible'});
 const serverDownloaded=page.waitForEvent('download');
 await page.getByRole('button',{name:'تصدير JSON',exact:true}).click();
 const serverDesign=JSON.parse(await readFile(await (await serverDownloaded).path(),'utf8'));
 assert.equal(serverDesign.background.base64,png);
 console.log('CHECK: save locks edits and rejects an unrelated template response');
 let releaseSave;
 await page.getByRole('button',{name:'تصحيح التوزيع تلقائيًا'}).click();
 const saveGate=new Promise(resolve=>{releaseSave=resolve;});
 let receivedSave;
 const saveReceived=new Promise(resolve=>{receivedSave=resolve;});
 await page.route('**/api/voucher-templates/saved-template',async route=>{
   assert.equal(route.request().method(),'PUT');
   assert.equal(route.request().postDataJSON().visualConfig.size.height,19);
   receivedSave();
   await saveGate;
   await route.fulfill({json:{id:'unrelated-template',name:'قالب غير مرتبط'}});
 });
 await page.getByRole('button',{name:'تحديث القالب على الخادم',exact:true}).click();
 await Promise.race([saveReceived,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('save did not reach the server')),10000);timer.unref();})]);
 try {
   assert.equal(await name.isDisabled(),true);
   assert.equal(await selector.isDisabled(),true);
   assert.equal(await page.getByRole('button',{name:'معاينة PDF',exact:true}).isDisabled(),true);
 } finally { releaseSave(); }
 await page.getByText('لم يؤكد الخادم حفظ القالب. حدّث قائمة القوالب قبل إعادة المحاولة.',{exact:true}).waitFor();
 assert.equal(await selector.inputValue(),'saved-template');
 assert.equal(await name.inputValue(),'قالب محفوظ');
 await selector.selectOption('');
 await image.waitFor({state:'detached'});
 assert.equal(await mode.inputValue(),'different');
 assert.equal(await name.inputValue(),'قالب جديد');
 assert.deepEqual(errors,[]);
 console.log('PASS: real Chromium image editor: local raster, width and mode, export, rejection preserving preview, import and password-field visibility.');
}finally{await browser.close();await new Promise(r=>server.close(r));}
