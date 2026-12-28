// Synthetic publisher, only in an offline, disposable systemd guest.
// The Ed25519 key lives only in this short-lived process.
import { generateKeyPairSync, sign, createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { hostname, networkInterfaces } from 'node:os'
import { releaseMessage, SERVER_REPOSITORY } from '../../backend/src/server/server-update-policy.ts'

if (hostname() !== 'hr-update-lab' || Object.keys(networkInterfaces()).some(x=>x!=='lo') ||
    process.cwd() !== '/opt/source' || readFileSync('/etc/update-test','utf8').trim() !== 'install') process.exit(2)
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const {publicKey, privateKey} = generateKeyPairSync('ed25519')
const pem = publicKey.export({format:'pem',type:'spki'})
const expires = String(Math.floor(Date.now()/1000)+86400)
const git = (...args) => execFileSync('git',args,{maxBuffer:256*1024*1024})
const base = git('rev-parse','HEAD').toString().trim()
const auth = execFileSync('bash',['-ec','source frontend/vps-install/radiusplus-authorization.sh; rp_authorization_message "$PWD" "$@"','lab',base,digest(pem),expires])
mkdirSync('/root/authorization',{mode:0o700})
for (const [name,data] of Object.entries({'publisher.pem':pem,expires:expires+'\n','install.sig':sign(null,auth,privateKey)})) {
  writeFileSync('/root/authorization/'+name,data,{flag:'wx'})
}
const fromVersion = readFileSync('VERSION','utf8').trim()
const parts = fromVersion.split('.').map(Number)
git('clone','-q','--no-local','.', '/opt/releases')
process.chdir('/opt/releases')
for (const kind of ['healthy','unhealthy']) {
  const version = [parts[0],parts[1],++parts[2]].join('.')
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
  const commit = git('rev-parse','HEAD').toString().trim()
  const archive = git('archive','--format=tar',commit)
  const data = {repository:SERVER_REPOSITORY,branch:'main',commit,
    tree:git('rev-parse','HEAD^{tree}').toString().trim(),archiveSha256:digest(archive),archiveSize:archive.length,
    fromVersion:kind==='healthy'?fromVersion:readFileSync('/opt/healthy.version','utf8'),
    version,platform:'linux-x64',schemaPolicy:'unchanged',labAccepted:true,
    expiresAt:new Date(Number(expires)*1000).toISOString(),notes:'اختبار معزول '+kind,keyId:'offline-lab'}
  const signed = {...data,signature:sign(null,releaseMessage(data),privateKey).toString('base64')}
  writeFileSync('/opt/'+kind+'.json',JSON.stringify(signed))
  writeFileSync('/opt/'+kind+'.version',version)
}
git('clone','--bare','-q','--no-local','.', '/opt/fixture.git')
git('--git-dir=/opt/fixture.git','config','uploadpack.allowFilter','true')
