const {createServer}=require('node:http')
const { NextRequest } = require('next/server')
const {randomUUID}=require('node:crypto')
if(process.env.RADIUSPLUS_LAB_MARIADB!=='1'||process.env.V24_DISPOSABLE_DB!=='yes'||
 new URL(process.env.DATABASE_URL).pathname!=='/phase_radsql')throw Error('isolated lab required');
const {prisma:db}=require('../src/server/db/client.ts');
const routes = Object.fromEntries(['authorize','accounting','post-auth'].map(name=>['/api/radius/'+name,require(process.cwd()+'/src/app/api/radius/'+name+'/route.ts').POST]))
async function main(){
 const id='loopback-lab';
 await db.router.create({data:{id,name:id,shortname:id,nasname:'127.0.0.1',ipAddress:'127.0.0.1',secret:randomUUID()}})
 const server = createServer(async (req,res)=>{
 try{
 if(!routes[req.url]||req.method!=='POST')return res.writeHead(404).end()
 const bufs=[];for await(const part of req)bufs.push(part)
 const r=await routes[req.url](new NextRequest("http://127.0.0.1:33153"+req.url,{method:'POST',headers:req.headers,body:Buffer.concat(bufs)}))
 console.log(req.url,r.status)
 res.writeHead(r.status,Object.fromEntries(r.headers)).end(await r.text())
 }catch(e){console.log('error',e.name);res.writeHead(500).end()}
 })
 server.listen(33153,'127.0.0.1',()=>console.log('listening'))
}
main().catch(e=>{console.error(e.name);process.exitCode=1})
