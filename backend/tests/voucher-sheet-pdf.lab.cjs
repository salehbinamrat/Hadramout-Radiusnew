// Generates only synthetic PDF proofs. No DB connection or user credentials.
const assert=require('node:assert/strict');
const {mkdirSync,writeFileSync}=require('node:fs');
const {join}=require('node:path');
const sharp=require('sharp');
const {renderCardPdf}=require('../src/server/services/voucher-batch-pdf.ts');
const {previewPdf}=require('../src/server/services/voucher-preview-pdf.ts');
const {sheetLayout,sheetPages}=require('../src/lib/voucher-sheet.ts');
const {parseCardDesign}=require('../src/lib/voucher-design-file.ts');
const proof=process.env.SHEET_PROOFS;
if(proof)mkdirSync(proof,{recursive:true});
const save=(id,b)=>{if(proof)writeFileSync(join(proof,id+'.pdf'),b)};
const values=['0012345678','0000123456','1234567890','9876543210'];
async function run(){
 const {extractText,getDocumentProxy}=await import('unpdf');
 const raster=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="720" height="240"><rect width="720" height="240" fill="#f1faf8"/><path fill="#13514f" d="M0 0h720v68H0z"/><path fill="#eeb647" d="M0 68h720v5H0z"/></svg>')).png().toBuffer();
 const background={type:'image/png',base64:raster.toString('base64')};
 function design(width,height,columns,rows,marginMm,qr=false){
   const element=(field,x,y,w,h,pt,color='#123d48',text='')=>({field,id:field,x,y,width:w,height:h,fontPt:pt,color,bold:true,align:'center',text});
   const left=qr?14:1;
   return parseCardDesign({name:'نموذج اختبار',version:2,mode:'same',size:{width,height},fit:'fill',a4:{columns,rows,marginMm,gapMm:0,distribution:'manual'},
     items:[element('custom',1,0,width-2,5,8,'#ffffff','حضرموت  ·  عينة اختبار'),
       element('username',left,6,width-left-1,7,13),element('price',left,13,width-left-1,5,8),
       ...qr?[element('qr',1,6,12,12,5)]:[]],background});
 }
 const versions=[design(60,19,3,7,1),design(50,19,4,9,5),design(60,19,3,15,1),design(50,20,4,14,5),design(50,19,4,15,5)];
 const cards=(d,n,id='fixture',offset=0)=>Array.from({length:n},(_,index)=>({
   template:{id,visualConfig:d,backgroundImage:'data:image/png;base64,'+background.base64},
   voucher:{code:values[index+offset]??String(index+offset).padStart(10,'0'),password:null,voucherType:'same',snapshotSellingPrice:500},
   serial:String(index+offset+1),common:{agentContact:'',network:'شبكة الاختبار',profile:'500',quota:'3 GB',validity:'7 أيام',duration:'120 دقيقة'}
 }));
 {
   const {batchPdfReasons}=require('../src/server/services/voucher-batch-readiness.ts');
   const image=cards(versions[4],1)[0].template;
   const createdAt=new Date();
   const batches=['blank','mismatch','ok','password','invalidSheet','transferred'];
   const rows=batches.map(batchCode=>({
     batchCode,printCount:0,printDesignId:batchCode==='invalidSheet'?'broken':'fixture',
     profileSnapshot:JSON.stringify({profileId:'plan-demo',validity:[1,'DAYS'],usage:[null,null,'HOURS'],
       transferred:batchCode==='transferred',designId:batchCode==='blank'?null:
         batchCode==='mismatch'?'changed':batchCode==='invalidSheet'?'broken':'fixture'}),
   }));
   const broken={...image,id:'broken',visualConfig:{...image.visualConfig,a4:{...image.visualConfig.a4,columns:10}}};
   const db={
     voucherIssueBatch:{findMany:async()=>rows},
     voucherUsageScope:{findMany:async()=>batches.map(batchCode=>({batchCode,primaryRouter:'r',ownerId:'o'}))},
     hotspotVoucher:{groupBy:async()=>batches.map(batchCode=>({batchCode,routerId:'r',profileId:'plan-demo',
       voucherType:batchCode==='password'?'different':'same'}))},
     hotspotProfile:{findMany:async()=>[{id:'plan-demo',createdAt}]},
     managementResource:{findMany:async()=>[{organizationId:'o',resourceId:'plan-demo',proof:createdAt.toISOString()}]},
     voucherPrintDesign:{findMany:async()=>[image,broken]},
   };
   const reasons=await batchPdfReasons(db,batches);
   assert.deepEqual([...reasons.keys()].sort(),batches.filter(b=>b!=='ok').sort());
   assert.match(reasons.get('blank'),/تصميم/);
   assert.match(reasons.get('password'),/كلمة المرور/);
   assert.match(reasons.get('invalidSheet'),/A4/);
   await assert.rejects(renderCardPdf([{...cards(versions[4],1)[0],template:broken}],'a4'),/A4/);
   console.log('PASS HRN-13 scoped history rejects missing, transferred, conflicting, invalid layout or password field; renderer rejects same invalid grid');
 }
 async function confirm(label,input,pages,output=true){
   const start=performance.now();
   const {bytes}=await renderCardPdf(input,'a4');
   assert.equal(bytes.subarray(0,5).toString(),'%PDF-');
   const elapsed=performance.now()-start;
   const out=await extractText(new Uint8Array(bytes));
   assert.equal(out.totalPages,pages);
   const all=out.text.join('\n');
   assert.doesNotMatch(all,/USER1234|PASS5678/);
   assert.deepEqual(all.match(/[0-9]{10}/g),input.map(v=>v.voucher.code));
   if(output)save(label,bytes);
   console.log('PASS',label,'pages',pages,'codes',input.length,'bytes',bytes.length,'generation ms',elapsed.toFixed(1));
   return bytes;
 }
 for(const d of versions){
   const grid=sheetLayout(d.size.width,d.size.height,d.a4);
   const b=await confirm('sheet-'+grid.capacity,cards(d,grid.capacity),1);
   const doc=await getDocumentProxy(new Uint8Array(b));
   const page=await doc.getPage(1);
   const codes=(await page.getTextContent()).items.filter(it=>/^\d{10}$/.test(it.str));
   assert.equal(codes.length,grid.capacity);
   assert.equal(codes[0].str,values[0]);
   for(let i=0;i<codes.length;i++){
     const {transform,width}=codes[i],pos=grid.position(i);
     const x=(transform[4]+width/2)*25.4/72,y=297-transform[5]*25.4/72;
     assert.ok(Math.abs(x-pos.x-d.size.width/2)<0.02);
     assert.ok(y>=pos.y+6&&y<pos.y+13);
   }
   await doc.cleanup();
 }
 const d=versions.at(-1);
 for(const n of [1,59,60,61,1000,500]){
   await confirm('batch-'+n,cards(d,n),sheetPages(n,60).pages,true);
 }
 await confirm('part-two',cards(d,500,'fixture',500),9,true);
 await confirm('mixed-templates',[...cards(d,17),...cards(versions[0],22,'second',17)],3);
 const {bytes}=await previewPdf(design(50,19,4,15,5,true),10);
 save('draft-preview',bytes);
 const preview=await extractText(new Uint8Array(bytes));
 assert.equal(preview.totalPages,1);
 const sample=Array.from({length:60},(_,i)=>String(i+1).padStart(10,'0'));
 assert.deepEqual(preview.text.join(' ').match(/[0-9]{10}/g),sample);
 const expected=cards(design(50,19,4,15,5,true),60);
 expected.forEach((item,i)=>{item.voucher.code=sample[i]});
 const actual=await confirm('preview-equivalent',expected,1,false);
 const text=await extractText(new Uint8Array(actual));
 assert.deepEqual(text.text,preview.text);
 // Exercise real PDF text layers, not just the minimum-length validator.
 const dimensions=async bytes=>{
   const doc=await getDocumentProxy(new Uint8Array(bytes));
   try{
     const page=await doc.getPage(1);
     const text=await page.getTextContent();
     return text.items.filter(t=>t.str?.trim()).map(t=>[
       t.str,t.transform,t.width,t.height,text.styles[t.fontName]?.fontFamily,
     ]);
   } finally { await doc.cleanup(); }
 };
 assert.deepEqual(await dimensions(actual),await dimensions(bytes));
 for(const mode of ['username-only','same','different']){
   const layout=design(96,34,1,1,5,true);
   const entries=layout.items.map(item=>item.field==='qr'?{...item,x:2,y:10,width:21,height:21}:
     item.field==='username'?{...item,x:25,y:11,width:69,height:8,fontPt:10}:
     item.field==='price'?{...item,x:25,y:26,width:69,height:6}:item);
   const name=entries.find(i=>i.field==='username');
   if(mode==='different')entries.push({...name,id:'password',field:'password',y:19,bold:false});
   const raw={version:2,name:'مختبر',fit:'fill',mode,items:entries,a4:layout.a4,size:layout.size,background};
   const lengths=Array.from({length:29},(_,i)=>4+i);
   for(const length of lengths){
     const out=(await previewPdf(raw,length)).bytes;
     const words=await dimensions(out);
     const code='1'.padStart(length,'0');
     assert.equal(words.filter(([word])=>word===code).length,1);
     assert.equal(words.some(([word])=>word==='9000'.padStart(length,'0')),mode==='different');
     if([4,10,32].includes(length))save('qr-'+mode+'-'+length,out);
   }
   for(const length of [3,33,6.2])await assert.rejects(previewPdf(raw,length));
   console.log('PASS QR fixture and text length',mode,lengths.length);
 }
 await assert.rejects(previewPdf({...d,a4:{...d.a4,columns:8}},10));
 await assert.rejects(previewPdf({...d,background:null},10));
 await assert.rejects(previewPdf({...d,routerId:'foreign'},10));
 console.log('PASS preview same text and positions, initial zeroes and QR, invalid dimensions and extra data rejected');
 // A registration mark is deliberately placed just beside the credentials.
 // Exercise all supported lengths with text, a real QR and two Cairo weights.
 {
   const {readFileSync}=require('node:fs');
   const {resolve}=require('node:path');
   for(const weight of ['Regular','Bold']){
     const font='Cairo-'+weight+'.ttf';
     assert.ok(readFileSync(resolve(__dirname,'../public/fonts',font)).equals(
       readFileSync(resolve(__dirname,'../../frontend/src/app/fonts',font))),'editor/PDF font binary mismatch');
   }
   const logo=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1152" height="480"><rect width="1152" height="480" fill="#ffffff"/><circle cx="144" cy="96" r="72" fill="#12493f"/><path d="M120 96h48M144 72v48" stroke="#fff" stroke-width="12"/></svg>')).png().toBuffer();
   const base=design(96,40,2,7,5,true);
   const field=(id,field,x,y,width,height,bold,text='')=>({
     id,field,x,y,width,height,fontPt:10,color:'#123d48',fontFamily:'Cairo, sans-serif',bold,align:'center',text,
   });
   const custom={...base,items:[
     field('regular','custom',24,1,70,8,false,'حضرموت WiFi-42 + 500'),
     field('bold','custom',24,9,70,8,true,'حضرموت WiFi-42 + 500'),
     field('username','username',24,17,70,10,true),
     field('price','price',24,28,18,9,false),
     field('date','custom',44,28,50,9,false,'2027/01/02'),
     field('qr','qr',1,16,22,22,false)
   ]};
   const multiple=cards(custom,29,'typography');
   for(const [i,card] of multiple.entries()){
     card.voucher.code='0A7b'+'3'.repeat(i);
     card.template.backgroundImage='data:image/png;base64,'+logo.toString('base64');
   }
   const out=await renderCardPdf(multiple,'a4');
   assert.equal(out.pages,3);
   const lines=(await extractText(new Uint8Array(out.bytes))).text.join(' ').split(/\s+/);
   assert.ok(multiple.every(card=>lines.includes(card.voucher.code)));
   const embedded=out.bytes.toString('latin1');
   for(const weight of ['Regular','Bold'])assert.ok(embedded.includes('+Cairo-'+weight),'missing distinct embedded Cairo '+weight);
   save('typography',out.bytes);
   console.log('PASS 29 case-sensitive codes 4..32 with two matching editor font binaries and adjacent mixed labels, logo, date, price and QR');
 }
 if(process.env.LARGE_PDF_LAB==='yes')for(const n of [5000,10000])await confirm('large-'+n,cards(d,n),sheetPages(n,60).pages,false);
}
run().catch(e=>{console.error(String(e.message).slice(0,210),e.stack.split('\n').find(l=>l.includes('.cjs:')));process.exitCode=1});
