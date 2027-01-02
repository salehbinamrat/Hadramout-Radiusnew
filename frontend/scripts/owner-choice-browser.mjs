// Isolated editor and issue controls. All HTTP and catalogue calls are synthetic.
// The main admin-edition test exercises the real database and PDF handler.
import {build} from 'esbuild';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

const frontend=fileURLToPath(new URL('../',import.meta.url));
const fixture=async browser=>{
  const {outputFiles}=await build({stdin:{
    contents:`import {createRoot} from 'react-dom/client';
    import {OwnerPlans} from './src/components/hotspot/OwnerPlans';
    import {AdminEditionIssue} from './src/components/hotspot/AdminEditionIssue';
    const {sites,plan,templates}=window.demo;
    async function send(cmd){
      if(cmd.op!=='list')window.saved=cmd;
      return {plans:[],sites,templates:cmd.templateSearch?[]:templates,more:false}
    }
    createRoot(document.querySelector('main')).render(<>
      <AdminEditionIssue org="test" plan={plan} sites={sites}/>
      <OwnerPlans rootOrg="test" send={send}/>
    </>);`,
    loader:'tsx',resolveDir:frontend},bundle:true,write:false,jsx:'automatic'});
  const page=await browser.newPage({viewport:{width:360,height:840}});
  try{
    page.setDefaultTimeout(5000);
    await page.setContent('<!doctype html><html dir="rtl" lang="ar"><main></main></html>');
    await page.evaluate(()=>{
      Object.defineProperty(window.crypto,'randomUUID',{value:undefined});
      window.demo={
        sites:[{id:'a',name:'router A',network:'تريم',linked:true},{id:'b',name:'router B',network:'المكلا',linked:false}],
        plan:{title:'demo',edition:1,revision:1,price:500,targets:['a','b'],profileId:'plan-1',capacity:60},
        templates:[{id:'t1',routerId:'a',name:'ديل',updatedAt:'2026-12-31T00:00:00.000Z'}],
      };
      window.calls=[];
      window.fetch=async(path,options)=>{
        const data=JSON.parse(options.body);
        window.calls.push(data);
        return Response.json(path.endsWith('/scope')?{ownerId:'test',digest:'fixture',primaryRouter:'a',extra:[]}:
          {issued:1,count:1,totalQuantity:1,batchCode:'BATCH-'+'1'.repeat(24)});
      };
    });
    await page.addScriptTag({content:outputFiles[0].text});
    const click=name=>page.getByRole('button',{name,exact:true}).click();
    await click('عرض الباقات');
    await click('إنشاء باقة');
    await page.getByLabel('اسم الباقة').fill('تجربة');
    await click('التالي');
    for(const [value,unit,bytes] of [['٣٠٠٠','MB','3000000000'],['3000','MiB','3145728000'],['١٫٥','GiB','1610612736'],['500','KB','500000']]){
      await page.getByLabel('الوحدة',{exact:false}).selectOption(unit);
      await page.getByLabel(/الحصة ·/).fill(value);
      await page.getByText(bytes+' بايت',{exact:false}).waitFor();
    }
    await click('التالي');
    await page.locator('#owner-plans').getByLabel(/router A/).check();
    await click('التالي');await click('التالي');
    const art=page.getByRole('combobox',{name:'قالب الإصدار',exact:true});
    await art.selectOption('t1');
    await page.getByLabel('البحث عن قالب').fill('لا توجد نتائج');
    await click('بحث القوالب');
    assert.equal(await art.inputValue(),'t1');
    await click('حفظ مسودة');
    const {input}=await page.evaluate(()=>window.saved);
    assert.equal(input.quota,'500000');
    assert.equal(input.unit,'KB');
    assert.equal(input.templateId,'t1');
    assert.equal(input.templateVersion,'2026-12-31T00:00:00.000Z');
    assert.equal(input.templateAction,'REPLACE_TEMPLATE');
    console.log('PASS HRN-13 explicit artwork and version retained after unrelated search');
    await page.getByText('إصدار كروت هذا الإصدار').click();
    const form=page.locator('main > details');
    const blocked=form.getByLabel(/router B/);
    assert.equal(await blocked.isChecked(),true);
    assert.equal(await blocked.isDisabled(),false);
    await blocked.uncheck();
    assert.equal(await blocked.isDisabled(),true);
    await form.getByLabel('إصدار مخزون فقط').check();
    const dialogs=[];
    page.on('dialog',d=>{dialogs.push(d.message());return dialogs.length===1?d.dismiss():d.accept()});
    await click('إنشاء المخزون فقط');
    assert.equal(await page.evaluate(()=>window.calls.length),0);
    await click('إنشاء المخزون فقط');
    await page.getByText(/حُفظ 1 كرت/).waitFor();
    assert.match(dialogs[0],/router A/);
    assert.match(dialogs[0],/استبعاد/);
    const [first,second]=await page.evaluate(()=>window.calls);
    assert.deepEqual(first.ids,['a']);
    assert.deepEqual(second.scopeIntent.ids,['a']);
    assert.match(second.issueKey,/^[a-f\d-]{36}$/);
    console.log('PASS HRN-12 explicit narrowing with one disconnected target and randomUUID unavailable');
  }finally{await page.close()}
};
export async function runChoiceProof(){
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try{await fixture(browser)}finally{await browser.close()}
}
if(process.argv[1]===fileURLToPath(import.meta.url))await runChoiceProof();
