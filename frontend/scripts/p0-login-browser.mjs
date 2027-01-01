import {chromium} from 'playwright'
import {createHotspotLoginHtml,rejectionMessages} from '../src/lib/hotspot-login-template.ts'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
// Expand the allowlisted RouterOS conditions for isolated browser rendering.
// This is not a RouterOS device test.
assert.equal(new Set(Object.values(rejectionMessages)).size,19)
assert.equal(rejectionMessages.HR15,rejectionMessages.HR20)
assert.notEqual(rejectionMessages.HR15,rejectionMessages.HR19)
const source=createHotspotLoginHtml('same',true)
assert.equal((await fs.readFile('deploy/mikrotik-hotspot-login/login.html','utf8')).trim(),source.trim())
function render(value,template=source){
 return template.replace(/\$\(if chap-id\)[\s\S]*?\$\(endif\)/g,'')
  .replace(/\$\(if error == '(HR\d+)'\)(HR\d+)\$\(endif\)/g,(_,tag,copy)=>value===tag?copy:'')
  .replace(/\$\(if error\)([\s\S]*?)\$\(endif\)/g,(_,body)=>value?body:'')
  .replaceAll('$(link-login-only)','https://example.invalid/login')
}
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
try{
 const context=await browser.newContext({offline:true,viewport:{width:393,height:875},isMobile:true})
 for(const [tag,text] of Object.entries(rejectionMessages)){
   const page=await context.newPage()
   await page.setContent(render(tag))
   const message=page.getByRole('alert')
   assert.equal(await message.innerText({timeout:1200}),text)
   if(tag==='HR11'||tag==='HR02'){
     if(tag==='HR11')await page.locator('#theme').click()
     await page.screenshot({path:(process.env.LOGIN_SCREEN_DIR??'docs/qualification/p0-central')+'/'+tag+'.png',fullPage:true})
   }
   await page.locator('#user').fill('٠۰٠١٢۳')
   assert.equal(await message.count(),0)
   await page.close()
 }
 const single=await context.newPage()
 await single.setContent(render('HR05',createHotspotLoginHtml('username-only',false)))
 assert.equal(await single.getByRole('alert').innerText({timeout:1200}),rejectionMessages.HR01)
 await single.close()
 console.log('PASS T53 generic HR05 becomes HR01 in username-only mode')
 const page=await context.newPage()
 await page.setContent(render('<script>raw</script>'))
 const alert=page.locator('#alert')
 assert.equal(await alert.textContent(),rejectionMessages.HR18)
 for(const [tag,user] of [['HR06',''],['HR07','012 34'],['HR08','01234']]){
   await page.fill('#user',user)
   await page.click('#login')
   assert.equal(await alert.textContent(),rejectionMessages[tag])
 }
 assert.equal(await page.evaluate(()=>document.activeElement.id),'pass')
 const valid=await page.evaluate(()=>resolveHotspotPassword('different','٠۰٠١٢۳','۰١x '))
 assert.deepEqual(valid,{username:'000123',password:'۰١x '})
 assert.deepEqual(await page.evaluate(()=>resolveHotspotPassword('same','٠۱','01')),{username:'01',password:'01'})
 console.log('PASS 19 messages via 20 allowlisted codes, escaped fallback, 3 input errors, focus, Arabic and Persian digits, unchanged password, themes and offline rendering')
}finally{await browser.close()}
