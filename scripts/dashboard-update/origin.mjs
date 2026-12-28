// Disposable loopback fixture. Serve only public synthetic release metadata and read-only Git.
import { createServer } from 'node:https'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { networkInterfaces,hostname } from 'node:os'
import { readFileSync } from 'node:fs'
import { MANIFEST_NAME, SERVER_REPOSITORY } from '../../backend/src/server/server-update-policy.ts'
if (hostname()!=='hr-update-lab' || Object.keys(networkInterfaces()).some(x=>x!=='lo') ||
    process.getuid()===0 || process.cwd()!=='/opt') process.exit(2)
const asset = '/'+SERVER_REPOSITORY+'/releases/download/server-approved/'+MANIFEST_NAME
const prefix = '/'+SERVER_REPOSITORY+'.git'
createServer({cert:readFileSync('tls.crt'),key:readFileSync('tls.key')},(req,res)=>{
  const finish = (code,body='') => { res.writeHead(code); res.end(body) }
  if (req.headers.authorization || req.headers.cookie) return finish(403)
  if (req.method==='GET' && [asset,'/repos/'+SERVER_REPOSITORY+'/releases/tags/server-approved'].includes(req.url)) {
    const raw = readFileSync('release.json')
    res.setHeader('Content-Type','application/json')
    return finish(200, req.url===asset ? raw : JSON.stringify({
      tag_name:'server-approved',target_commitish:'main',draft:false,prerelease:false,published_at:new Date().toISOString(),
      assets:[{name:MANIFEST_NAME,size:raw.length,browser_download_url:'https://github.com'+asset,
        digest:'sha256:'+createHash('sha256').update(raw).digest('hex')}],
    }))
  }
  const advert = req.method==='GET' && req.url===prefix+'/info/refs?service=git-upload-pack'
  if (!advert && !(req.method==='POST' && req.url===prefix+'/git-upload-pack')) return finish(404)
  const child = execFile('/usr/bin/git',['http-backend'],{
    env:{PATH:'/usr/bin:/bin',GIT_HTTP_EXPORT_ALL:'1',GIT_PROJECT_ROOT:'/opt',
      PATH_INFO:'/fixture.git/'+(advert?'info/refs':'git-upload-pack'),
      REQUEST_METHOD:req.method,QUERY_STRING:advert?'service=git-upload-pack':'',
      CONTENT_TYPE:advert?'':'application/x-git-upload-pack-request',
      CONTENT_LENGTH:req.headers['content-length']||'',HTTP_GIT_PROTOCOL:req.headers['git-protocol']||''},
    maxBuffer:256*1024*1024,timeout:30000,encoding:'buffer',
  },(err,out)=>{
    const i=out.indexOf('\r\n\r\n')
    if(err || i<0) return finish(500)
    res.setHeader('Content-Type','application/x-git-upload-pack-'+(advert?'advertisement':'result'))
    finish(200,out.subarray(i+4))
  })
  child.stdin.on('error',()=>{})
  req.pipe(child.stdin)
}).listen(443,'127.0.0.1')
