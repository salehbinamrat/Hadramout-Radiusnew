import {chromium} from 'playwright'
import {dashboardBundle,dashboardExtra} from './display-observation-browser.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
const {style,script}=await dashboardBundle('.')
const before=process.argv.includes('--baseline')
const dir='docs/qualification/p0-central'
await fs.mkdir(dir,{recursive:true})
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
try{
 for(const width of [393,1440]){
 const page=await browser.newPage({viewport:{width,height:950}})
 const observations=['x','y'].flatMap(routerId=>['hotspot','pppoe'].map(type=>({routerId,type,status:'failed'})))
 const input={success:true,routers:[{id:'r1',name:'نجم نت'},{id:'x',name:'ب'},{id:'y',name:'ج'}],
  stats:{totalVouchers:100,activeSessionsPPPoE:0,activeSessionsHotspot:80,onlineHotspotUsers:74,upcomingInvoices:[]},
  sessionFreshness:{expected:before?4:0,ready:0,failed:before?4:0,pending:0,oldestAgeMs:null,ttlMs:8500,observations:before?observations:[]},
  unavailable:before?['mikrotik']:[]}
 if(!before){
  const actual=JSON.parse(await fs.readFile(process.env.P0_COVERAGE,'utf8'))
  input.coverage=actual.coverage
  input.sessionFreshness=actual.sessionFreshness
  Object.assign(input.stats,actual.stats)
 }
 await page.route('**/*',async route=>{
   const {pathname}=new URL(route.request().url())
   if(pathname==='/') return route.fulfill({contentType:'text/html',body:'<!doctype html><html dir="rtl" lang="ar"><body><div id="root"></div></body></html>'})
   return route.fulfill({json:pathname==='/api/dashboard/stats'?input:dashboardExtra(pathname)})
 })
 await page.goto('http://localhost/')
 await page.addStyleTag({content:style});await page.addScriptTag({content:script})
 await page.getByText('إجمالي الكروت',{exact:true}).first().waitFor({timeout:6000})
 await page.waitForTimeout(400)
 const card=page.locator('a[href="/admin/sessions/hotspot"]').first()
 const text=await card.innerText({timeout:4000})
 console.log(width,text)
 assert.match(text,before?/غير متاح/:/74/)
 if(!before)assert.match(text,/80/)
 await card.scrollIntoViewIfNeeded()
 await page.screenshot({path:dir+'/'+(before?'before':'after')+width+'.png'})
 if(!before)for(const [name,match] of [['partial',/74[\s\S]*80[\s\S]*جزئي/],['unavailable',/غير متاح/],['waiting',/بانتظار الربط/]]){
   const actual=JSON.parse(await fs.readFile(process.env.P0_COVERAGE+'.'+name,'utf8'))
   Object.assign(input,actual,{stats:{...input.stats,...actual.stats}})
   await page.reload()
   await page.addStyleTag({content:style});await page.addScriptTag({content:script})
   await page.getByText('إجمالي الكروت',{exact:true}).first().waitFor({timeout:6000})
   await page.waitForTimeout(250)
   const current=await card.innerText({timeout:4000})
   assert.match(current,match)
   console.log(width,name,current)
   if(width===393){
     await card.scrollIntoViewIfNeeded()
     await page.screenshot({path:dir+'/'+name+'.png'})
   }
 }
 await page.close()
 }
}finally{await browser.close()}
