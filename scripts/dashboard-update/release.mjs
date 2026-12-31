// Synthetic publisher, only in a disposable, non-root CI signing directory.
// The Ed25519 key lives only in this short-lived process.
import { generateKeyPairSync, sign, createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { releaseMessage, SERVER_REPOSITORY } from '../../backend/src/server/server-update-policy.ts'

const work=process.env.HOME
if (process.getuid()===0 || !work?.endsWith('/update-lab') || process.cwd()!==work+'/source' ||
    !/^[0-9a-f]{40}$/.test(process.argv[2])) process.exit(2)
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const {publicKey, privateKey} = generateKeyPairSync('ed25519')
const pem = publicKey.export({format:'pem',type:'spki'})
const expires = String(Math.floor(Date.now()/1000)+86400)
const git = (...args) => execFileSync('git',args,{maxBuffer:256*1024*1024})
const target = git('rev-parse','HEAD').toString().trim()
const base = process.argv[3] ?? target
const exact = base !== target
const version = readFileSync('VERSION','utf8').trim()
const routerPair = version==='24.0.10' && base==='903835eb662146e8b6b328b6c2bd9bce95645dda' &&
  git('rev-parse','HEAD^1').toString().trim()===base
const dellPair = version==='24.0.12' && base==='6dd1693fdd8b04c7c09eb29862b3311f089741d8' &&
  git('rev-parse',base+'^{tree}').toString().trim()==='a925b64e94791a8ed4bbd82bbe23ca80a8672664'
if (target!==process.argv[2] || (exact && !routerPair && !dellPair) ||
    (version==='24.0.12' && !dellPair)) process.exit(2)
if (exact) git('merge-base','--is-ancestor',base,target)
// Keep the target in the offline mirror. Only the ephemeral install clone
// changes to the previous revision for the boot and authorization checks.
git('clone','-q','--no-local','.', work+'/releases')
if (exact) {
  git('switch','-q','-C','main',base)
  git('update-ref','refs/remotes/origin/main',base)
}
const auth = execFileSync('bash',['-ec','source frontend/vps-install/radiusplus-authorization.sh; rp_authorization_message "$PWD" "$@"','lab',base,digest(pem),expires])
mkdirSync(work+'/authorization',{mode:0o700})
for (const [name,data] of Object.entries({'publisher.pem':pem,expires:expires+'\n','install.sig':sign(null,auth,privateKey)})) {
  writeFileSync(work+'/authorization/'+name,data,{flag:'wx'})
}
const fromVersion = readFileSync('VERSION','utf8').trim()
const parts = fromVersion.split('.').map(Number)
process.chdir(work+'/releases')
for (const kind of ['healthy','unhealthy']) {
  const version = [parts[0],parts[1],++parts[2]].join('.')
  if (exact && kind==='healthy') {
    if (git('rev-parse','HEAD').toString().trim()!==target ||
        readFileSync('VERSION','utf8').trim()!==version) process.exit(2)
  } else {
    writeFileSync('VERSION',version+'\n')
    for (const dir of ['','frontend/','backend/','packages/shared-types/']) {
      const file = dir+'package.json'
      const pkg = JSON.parse(readFileSync(file,'utf8'))
      pkg.version = version
      writeFileSync(file,JSON.stringify(pkg,null,2)+'\n')
    }
    if (kind==='unhealthy') {
      // Deliberate post-switch identity mismatch. No test hook in the actual application.
      writeFileSync('frontend/src/app/api/hadramout-health/route.ts',
        "export const dynamic='force-dynamic'; export function GET(){return Response.json({commit:'unknown'})}\n")
    }
    git('-c','user.email=fixture@example.invalid','-c','user.name=Fixture','commit','-qam',kind)
  }
  const commit = git('rev-parse','HEAD').toString().trim()
  const archive = git('archive','--format=tar',commit)
  const data = {repository:SERVER_REPOSITORY,branch:'main',commit,
    tree:git('rev-parse','HEAD^{tree}').toString().trim(),archiveSha256:digest(archive),archiveSize:archive.length,
    fromVersion:kind==='healthy'?fromVersion:readFileSync(work+'/healthy.version','utf8'),
    version,platform:'linux-x64',schemaPolicy:'unchanged',labAccepted:true,
    expiresAt:new Date(Number(expires)*1000).toISOString(),notes:'اختبار معزول '+kind,keyId:'offline-lab'}
  const seal = payload => ({...payload,signature:sign(null,releaseMessage(payload),privateKey).toString('base64')})
  const signed = seal(data)
  if (kind==='healthy') {
    // Sign even the inadmissible claims so a signature check alone cannot pass this suite.
    const invalid = {
      unsigned:data,
      tampered:{...signed,notes:'changed after signing'},
      expired:seal({...data,expiresAt:new Date(0).toISOString()}),
      origin:seal({...data,repository:'fixture/other'}),
      platform:seal({...data,platform:'linux-arm64'}),
      stale:seal({...data,version:fromVersion}),
      downgrade:seal({...data,version:'0.0.1'}),
    }
    writeFileSync(work+'/negative.json',JSON.stringify(invalid))
  }
  writeFileSync(work+'/'+kind+'.json',JSON.stringify(signed))
  writeFileSync(work+'/'+kind+'.version',version)
}
git('clone','--bare','-q','--no-local','.', work+'/fixture.git')
git('--git-dir='+work+'/fixture.git','config','uploadpack.allowFilter','true')
