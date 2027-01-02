// MariaDB/Prisma and handlers are real. Device I/O and administrator sessions are fixtures.
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test, after } = require('node:test')
const url = new URL(process.env.DATABASE_URL)
assert.equal(process.env.V24_DISPOSABLE_DB, 'yes')
assert.equal(url.hostname, '127.0.0.1')
assert.equal(url.port, '33953')
assert.equal(url.pathname, '/phase_radsql')
assert.equal(url.username, 'fixture')
process.env.SECRETS_ENCRYPTION_KEY = randomUUID()
process.env.ANTENNA_MANAGEMENT_NETWORKS = JSON.stringify({ 'airOS-local': { cidrs: ['192.168.236.0/24'] } })
const { prisma: db } = require('@/server/db/client')
const { NextRequest } = require('next/server')
const base = '@/server/antennas/'
const session = { id: 'lab-super', role: 'SUPER_ADMIN' }
const scope = () => ({
  userId: session.id,
  username: session.id,
  role: session.role,
  isGlobal: session.role === 'SUPER_ADMIN',
  isDenied: false,
  allowedRouterIds: ['lab'],
})
function mock(path, exports) {
  const filename = require.resolve(path)
  require.cache[filename] = { filename, id: filename, exports, loaded: true }
}
const grants = require(base + 'policy').grants
let permitted = true
mock('@/server/middleware/api-auth', {
  requirePermission: async () => ({ authorized: true, userId: session.id, session: { user: session } }),
})
mock('@/server/auth/resolve-operator-scope', { resolveSessionOperatorScope: async () => scope() })
mock('@/server/middleware/rate-limit', {
  rateLimit: async () => false,
  RateLimitPresets: { moderate: {} },
  antennaRateLimit: async () => false,
})
mock('@/server/auth/permissions', {
  getUserPermissions: async () =>
    permitted
      ? [
          ...grants.map((g) => 'antennas.' + g),
          ...['view', 'create', 'edit', 'open', 'delete'].map((g) => 'starlink.' + g),
        ]
      : [],
})
let fingerprint = 'SHA256:' + 'a'.repeat(43),
  up = true,
  dispatched = 0
const sources=[]
mock(base+'source-route',{verifySourceRoute:async (path)=>path.source})
const transport = {
  ping: async (ip,source) => {sources.push(source);return {ok:up,latency:null}},
  observeKey: async () => fingerprint,
  ssh: async (target, backup, mac, authorize) => {
    if (!up) throw Error('SSH')
    assert.equal(target.fingerprint, fingerprint)
    if (authorize) {
      await authorize(3600)
      dispatched++
      throw Error('SSH')
    }
    return { identity: { mac: 'AC:00:00:00:00:01' }, radio: { uptime: 3600 }, clients: null }
  },
}
mock(base + 'transport', transport)
const syncPath = '@/server/services/network/starlink-sync'
let enterpriseCalls = 0,
  expireOnce = true,
  forceFailure = false
mock(syncPath, {
  ...require(syncPath),
  fetchStarlinkEnterpriseBilling: async (number) => {
    if (number.startsWith('ACC-LAB')) {
      if ((number === 'ACC-LABB' && expireOnce) || forceFailure) {
        expireOnce = false
        throw new (require(syncPath).BillingError)('AUTH')
      }
      const due = new Date(Date.now() + 3 * 86400000).toISOString()
      return {
        balances: [{ currency: 'USD', dueAmount: 100, due }],
        balanceDue: 100,
        currency: 'USD',
        dueDate: new Date(due),
        invoices: [{ reference: 'INV-TEST', currency: 'USD', due, amount: 100, status: 'OPEN' }],
      }
    }
    assert.equal(number, 'ACC-123456')
    enterpriseCalls++
    await new Promise((resolve) => setTimeout(resolve, 80))
    return {
      balances: [{ currency: 'USD', dueAmount: 24, due: null }],
      balanceDue: 24,
      currency: 'USD',
      dueDate: null,
      invoices: [],
    }
  },
})
const { directory } = require('@/app/api/network/starlink/profiles/directory')
const { enroll, cards } = require(base + 'cards')
const { timerAction, runDueAntennaReboots } = require(base + 'timers')
const { sample } = require(base + 'worker')
const access = { scope: scope(), grants }
async function call(op, id, body = '', expected = 200) {
  const data = body ? JSON.stringify(body) : null
  const headers = {
    'content-type': 'application/json',
    'content-length': String(Buffer.byteLength(data ?? '')),
    'x-hadramout-client': 'admin-app',
  }
  const out = await directory(
    new NextRequest('https://fixture.invalid/api/network/starlink/profiles', {
      method: op,
      headers,
      body: data,
    }),
    id,
  )
  const result = await out.json()
  assert.equal(out.status, expected, JSON.stringify(result))
  return result
}
test('isolated A B C A C B, operator and install boundaries, mismatch, duplicate account approval and selective clearing', async () => {
  const add = async (name) => (await call('POST', undefined, { name }, 201)).profile
  const list = await Promise.all(['A', 'B', 'C'].map(add))
  const directory = await call('GET')
  assert.equal(directory.success, true)
  assert.deepEqual(directory.grants.slice().sort(), ['create', 'delete', 'edit', 'open', 'view'])
  for (const pending of list) {
    const row = directory.profiles.find((item) => item.id === pending.id)
    assert.equal(row.billingStatus, 'UNKNOWN')
    assert.equal(row.accountNumber, null)
    assert.equal(row.lastSyncedAt, null)
    assert.ok(Number.isFinite(Date.parse(row.version)))
  }
  const install = 'a'.repeat(64)
  const open = async (r, installation = install) =>
    (await call('PATCH', r.id, { action: 'open', version: r.version, installation })).profile
  const order = [0, 1, 2, 0, 2, 1],
    seen = []
  for (const index of order) seen.push(await open(list[index]))
  assert.equal(new Set(seen).size, 3)
  assert.deepEqual(seen.slice(3), [seen[0], seen[2], seen[1]])
  assert.notEqual(await open(list[0], 'b'.repeat(64)), seen[0])
  session.id = 'admin-2'
  assert.notEqual(await open(list[0]), seen[0])
  session.role = 'VIEWER'
  await call('GET', list[0].id, '', 404)
  session.role = 'SUPER_ADMIN'
  session.id = 'lab-super'
  const link = (r, join = false) =>
    call('PATCH', r.id, { action: 'link', version: r.version, number: 'ACC-123456', confirmed: true, join })
  await link(list[0])
  const a = (await call('GET', list[0].id)).profile
  assert.equal(a.accountNumber, 'ACC-••••3456')
  const second = await add('Device 2')
  assert.equal((await link(second)).join, true)
  await link(second, true)
  const joined = (await call('GET', second.id)).profile
  assert.equal(await open(joined), seen[0])
  const invoice = {
    action: 'billing',
    version: a.version,
    number: 'ACC-654321',
    confirmed: true,
    invoice: { amount: 55, currency: 'USD', due: null },
  }
  await call('PATCH', a.id, invoice, 409)
  assert.equal((await call('GET', a.id)).profile.balanceDue, null)
  await call('PATCH', a.id, { ...invoice, number: 'ACC-123456' })
  assert.equal((await call('GET', a.id)).profile.balanceDue, 55)
  assert.deepEqual((await call('GET')).billingTotals, { minorUnits: {}, review: 1 })
  await call(
    'PATCH',
    a.id,
    { action: 'confirm', profile: seen[0], installation: install, number: 'ACC-654321' },
    409,
  )
  await call('PATCH', joined.id, { action: 'open', version: joined.version, installation: install }, 409)
  await call('PATCH', joined.id, { ...invoice, version: joined.version, number: 'ACC-123456' }, 409)
  await call('PATCH', a.id, { action: 'expired', profile: seen[0], installation: install }, 409)
  await call('PATCH', a.id, { action: 'clear', profile: seen[1], installation: install }, 409)
  await call('PATCH', a.id, { action: 'clear', profile: seen[0], installation: install })
  assert.notEqual(await open(joined), seen[0])
  assert.equal(await open(list[1]), seen[1])
  await call('PATCH', joined.id, { ...invoice, version: joined.version, number: 'ACC-123456' })
  assert.deepEqual((await call('GET')).billingTotals, { minorUnits: {}, review: 1 })
  await db.starlinkProfile.updateMany({
    where: { id: { in: [a.id, joined.id] } },
    data: { syncMode: 'ENTERPRISE_API', enterpriseClientId: 'fixture', encryptedSessionToken: 'fixture' },
  })
  const targets = await Promise.all([a, joined].map(async (d) => (await call('GET', d.id)).profile))
  const sync = (d, status) => call('PATCH', d.id, { action: 'sync_enterprise', version: d.version }, status)
  const pending = sync(targets[0], 200)
  for (let n = 0; n < 50 && !enterpriseCalls; n++) await new Promise((resolve) => setTimeout(resolve, 2))
  await sync(targets[1], 409)
  await pending
  assert.equal(enterpriseCalls, 1)
  assert.deepEqual((await call('GET')).billingTotals, { minorUnits: {}, review: 1 })
  for (const d of targets) assert.equal((await call('GET', d.id)).profile.balanceDue, 24)
  assert.equal((await call('GET', list[1].id)).profile.balanceDue, null)
  await call('PATCH', list[1].id, { action: 'save_session', sessionCookie: 'not-a-secret' }, 400)
  permitted = false
  await call('GET', list[1].id, '', 409)
  permitted = true
})
test('ping-only registration, down x3, one recovery, no key entry or credentials sent on untrusted identity', async () => {
  const p = { siteId:'airOS-local',siteStamp:'local',name: 'airOS', address: '192.168.236.7' }
  await assert.rejects(() => enroll(db, access, { ...p, address: '127.0.0.1' }))
  const { id } = await enroll(db, access, p)
  up = false
  async function cycle() {
    const n = await db.antennaNode.update({
      where: { id },
      data: { lease: randomUUID(), leaseUntil: new Date(Date.now() + 30000) },
    })
    assert.ok(await sample(db, n, transport))
    return (await db.antennaNode.findUnique({ where: { id } })).state
  }
  assert.notEqual(await cycle(), 'UNREACHABLE')
  await cycle()
  assert.equal(await cycle(), 'UNREACHABLE')
  await cycle()
  up = true
  assert.notEqual(await cycle(), 'UNREACHABLE')
  assert.equal(await db.antennaEvent.count({ where: { nodeId: id, code: 'UNREACHABLE' } }), 2)
  const { execute } = require(base + 'service')
  const policy=process.env.ANTENNA_MANAGEMENT_NETWORKS
  process.env.ANTENNA_MANAGEMENT_NETWORKS='{}'
  assert.equal(await cycle(),'BLOCKED')
  const blocked=await db.antennaNode.findUniqueOrThrow({where:{id}})
  assert.equal(blocked.latest.issue,'POLICY')
  const pair={id,revision:blocked.revision}
  await assert.rejects(execute(db,access,'probe',pair))
  process.env.ANTENNA_MANAGEMENT_NETWORKS=policy
  await execute(db,access,'probe',pair)
  assert.notEqual(await cycle(),'BLOCKED')
  assert.equal((await db.antennaNode.findUniqueOrThrow({where:{id}})).vault,'')
  console.log('PASS HRN 7 restored Ping-only after POLICY, without SSH or unblocking before authorization')
  const n = await db.antennaNode.findUniqueOrThrow({ where: { id } })
  await assert.rejects(() => execute(db, access, 'edit', { id, revision: n.revision }))
  await execute(db, access, 'archive', { id, revision: n.revision })
  const events = await db.antennaEvent.count({where:{nodeId:id}});
  const ghost = await db.antennaNode.findUniqueOrThrow({where:{id}});
  assert.equal(ghost.request,null);
  assert.equal(ghost.vault,'');
  await db.antennaNode.update({where:{id},data:{nextCheck:new Date(0)}});
  const workerPath = require.resolve(base + 'worker');
  delete require.cache[workerPath];
  const { tick } = require(workerPath);
  let contacted = 0;
  const watch = { ...transport, ping: async () => { contacted++; return {ok:true,latency:null}; } };
  assert.equal(await tick(db,1,watch),0);
  assert.equal(contacted,0);
  assert.equal(await db.antennaEvent.count({where:{nodeId:id}}),events);
  console.log('PASS T57 fresh worker ignored archived node, no network reads, audit retained');
  const replacement = await enroll(db, access, p)
  const fresh = await db.antennaNode.findUniqueOrThrow({where:{id:replacement.id}});
  assert.equal(fresh.address,p.address);
  assert.equal(fresh.latest,null);
  assert.equal(fresh.lastSeen,null);
  assert.equal(fresh.lease,null);
  assert.equal(await db.antennaSample.count({where:{nodeId:fresh.id}}),0);
  assert.equal(await db.antennaRebootSchedule.count({where:{nodeId:fresh.id}}),0);
  await assert.rejects(() => execute(db,access,'probe',{id,revision:n.revision}));
  console.log('PASS R27 address reused with a new identity, no sample, lease, old command or timer inherited');

  assert.notEqual(replacement.id, id)
  assert.equal((await db.antennaNode.findUniqueOrThrow({ where: { id } })).state, 'ARCHIVED')
})
test('simultaneous manual requests, loss after dispatch, confirmed count, missed and revoked timers', async () => {
  const p = { siteId:'airOS-local',siteStamp:'local',name: 'station', address: '192.168.236.8', username: 'fixture', password: randomUUID() }
  const { verify } = await enroll(db, access, p)
  assert.equal(verify, fingerprint)
  const { id } = await enroll(db, access, { ...p, approval: verify })
  const where = { nodeId: id }
  const schedule = () => db.antennaRebootSchedule.findUniqueOrThrow({ where })
  const immediate = () => timerAction(db, access, { id, mode: 'now', version: null })
  await assert.rejects(immediate, /المراقبة|حديث/)
  const key='antennas.heartbeat', value=new Date().toISOString()
  await db.appFlag.upsert({where:{key},create:{key,value},update:{value}})
  const poll=async (uptime)=>{
    const n=await db.antennaNode.update({where:{id},data:{lease:randomUUID(),leaseUntil:new Date(Date.now()+30000)}})
    assert.ok(await sample(db,n,{...transport,ssh:async(...args)=>({...await transport.ssh(...args),radio:{uptime}})}))
  }
  await poll(3600)
  assert.equal((await cards(db,access)).items.find(n=>n.id===id).managed,true)
  const results = await Promise.allSettled([immediate(), immediate()])
  assert.equal(dispatched, 1, JSON.stringify(results))
  const sent = await schedule()
  assert.equal(sent.lastRebootStatus, 'SENT')
  assert.equal(sent.confirmedCount, 0)
  await poll(0)
  await runDueAntennaReboots(db)
  assert.equal((await schedule()).confirmedCount, 1)
  async function save(mode, rule) {
    return timerAction(db, access, { id, mode, rule, version: (await schedule()).updatedAt.toISOString() })
  }
  await save('save', { mode: 'minutes', every: 2 })
  await save('pause')
  assert.equal((await schedule()).enabled, false)
  await save('resume')
  const expire = async (gap) =>
    db.antennaRebootSchedule.update({
      where,
      data: {
        attemptAt: new Date(Date.now() - 3600000),
        lastRebootAt: new Date(Date.now() - 3600000),
        nextRebootAt: new Date(Date.now() - gap),
      },
    })
  await expire(180000)
  await runDueAntennaReboots(db)
  assert.equal(dispatched, 1)
  await save('save', { mode: 'daily' })
  await expire(1000)
  permitted = false
  await runDueAntennaReboots(db)
  assert.equal((await schedule()).lastRebootStatus, 'FAILED')
  assert.equal(dispatched, 1)
  permitted = true
  await expire(1000)
  await Promise.all([runDueAntennaReboots(db), runDueAntennaReboots(db)])
  assert.equal(dispatched, 2)
  assert.ok((await schedule()).nextRebootAt > new Date())
  assert.ok(!JSON.stringify(await cards(db, access)).includes(p.password))
  fingerprint = 'SHA256:' + 'b'.repeat(43)
  const current = await db.antennaNode.findUnique({ where: { id } })
  await assert.rejects(() => enroll(db, access, { ...p, siteId:undefined, siteStamp:undefined,id, revision: current.revision }), /هوية/)
  assert.equal((await db.antennaNode.findUnique({ where: { id } })).state, 'BLOCKED')
})
after(() => db.$disconnect())
test('durable scoped batches: two dishes, one revoked credential, isolated retry and invoice-only delegation', async () => {
  const targets = []
  const accounts = []
  for (const code of ['ACC-LABA', 'ACC-LABB', 'ACC-LABC']) {
    const row = (await call('POST', undefined, { name: code, phone: '000' }, 201)).profile
    await call('PATCH', row.id, { action: 'link', version: row.version, number: code, confirmed: true })
    const device = await db.starlinkProfile.update({
      where: { id: row.id },
      data: { syncMode: 'ENTERPRISE_API', enterpriseClientId: 'fixture', encryptedSessionToken: 'fixture' },
    })
    targets.push({ id: row.id, version: device.updatedAt.toISOString() })
    accounts.push(device.accountId)
  }
  const clone = await db.starlinkProfile.create({
    data: {
      name: 'other dish',
      accountId: accounts[0],
      tenant: (await db.starlinkAccount.findUnique({ where: { id: accounts[0] } })).tenant,
      phone: '000',
      syncMode: 'ENTERPRISE_API',
      enterpriseClientId: 'fixture',
      encryptedSessionToken: 'fixture',
    },
  })
  targets.push({ id: clone.id, version: clone.updatedAt.toISOString() })
  const { jobs } = await call('POST', undefined, { action: 'queue', targets })
  assert.equal(jobs.length, 3)
  await call('POST', undefined, { action: 'queue', targets }, 409)
  const run = (j, status = 200) =>
    call('PATCH', j.profileId, { action: 'sync_enterprise', version: j.version, task: j.id }, status)
  session.id = 'another'
  await run(jobs[0], 409)
  assert.deepEqual((await call('GET')).jobs, [])
  session.id = 'lab-super'
  const first = jobs.find((j) => j.profileId === targets[1].id)
  assert.equal((await run(first, 409)).code, 'AUTH')
  await db.$disconnect()
  const resumed = await call('GET')
  assert.equal(resumed.jobs.length, 2)
  for (const task of resumed.jobs) await run(task)
  await run(first, 409)
  const second = (await call('GET')).profiles.find((p) => p.id === targets[1].id)
  assert.equal(second.failure, 'AUTH')
  assert.equal(second.verifiedAt, null)
  assert.ok(second.lastAttemptAt)
  const retry = (
    await call('POST', undefined, { action: 'queue', targets: [{ id: second.id, version: second.version }] })
  ).jobs
  await run(retry[0])
  const result = await call('GET')
  assert.equal(result.jobs.length, 0)
  assert.equal(result.confirmed.minorUnits.USD, 30000)
  assert.equal(result.confirmed.drafts.length, 3)
  assert.equal(result.history.filter((h) => h.reference === 'INV-TEST').length, 3)
  const bill = result.history.find((b) => b.reference === 'INV-TEST')
  const key = { billId: bill.id, version: bill.updatedAt }
  const entry = {
    action: 'entry',
    ...key,
    kind: 'CUSTOMER_NOTE',
    receipt: 'IN-01',
    amount: 30,
    currency: 'USD',
  }
  await call('POST', undefined, entry)
  await call('POST', undefined, entry, 409)
  await call('POST', undefined, { ...entry, kind: 'PROVIDER_NOTE' })
  assert.equal((await call('GET')).confirmed.minorUnits.USD, 30000)
  const pdf = Buffer.from('%PDF-1.7\n% synthetic test envelope\n%%EOF').toString('base64')
  await call('POST', undefined, { action: 'attach', ...key, pdf, redacted: true })
  await call('POST', undefined, { action: 'attach', ...key, pdf, redacted: true }, 409)
  const attachment = await db.starlinkAttachment.findFirst({ where: { billId: bill.id } })
  assert.ok(attachment.document.startsWith('enc:v1:'))
  assert.ok(!JSON.stringify(await call('GET')).includes(pdf))
  assert.equal(
    (await call('POST', undefined, { action: 'download', ...key, attachment: attachment.id })).pdf,
    pdf,
  )
  await db.adminUser.createMany({
    data: ['lab-super', 'worker'].map((id) => ({
      id,
      role: id === 'worker' ? 'VIEWER' : 'SUPER_ADMIN',
      name: id,
      username: id,
      password: randomUUID(),
    })),
    skipDuplicates: true,
  })
  const assign = async () =>
    (await call('POST', undefined, { action: 'assign', ...key, employee: 'worker', hours: 1 })).assignment
  const assignment = await assign()
  const view = { action: 'assigned', assignment }
  await call('POST', undefined, view, 409)
  session.role = 'VIEWER'
  session.id = 'worker'
  const info = await call('POST', undefined, view)
  assert.deepEqual(Object.keys(info).sort(), ['expiresAt', 'invoice', 'success'])
  assert.equal(info.invoice.reference, 'INV-TEST')
  await call('POST', undefined, entry, 409)
  await call('POST', undefined, { action: 'download', ...key, attachment: attachment.id }, 409)
  session.role = 'SUPER_ADMIN'
  session.id = 'lab-super'
  await call('POST', undefined, { action: 'withdraw', assignment })
  const expired = await assign()
  await db.starlinkAssignment.update({ where: { id: expired }, data: { expiresAt: new Date(0) } })
  session.role = 'VIEWER'
  session.id = 'worker'
  await call('POST', undefined, view, 409)
  await call('POST', undefined, { ...view, assignment: expired }, 409)
  session.role = 'SUPER_ADMIN'
  session.id = 'lab-super'
  const profile = (await call('GET', targets[0].id)).profile
  const record = { reference: 'ARCHIVE', amount: 49, currency: 'USD', due: null }
  const imported = {
    action: 'import',
    number: 'ACC-LABA',
    version: profile.version,
    confirmed: true,
    records: [record],
  }
  await call('PATCH', profile.id, { ...imported, records: [record, record] }, 409)
  await call('PATCH', profile.id, imported)
  await call('PATCH', profile.id, imported)
  assert.equal((await call('GET')).history.filter((b) => b.reference === 'ARCHIVE').length, 1)
  const rejected = { action: 'sync_enterprise', version: profile.version }
  forceFailure = true
  await call('PATCH', profile.id, rejected, 409)
  forceFailure = false
  const stale = (await call('GET', profile.id)).profile
  assert.equal(stale.verifiedAt, profile.verifiedAt)
  assert.equal(stale.balanceDue, 100)
  assert.equal((await call('GET')).confirmed.minorUnits.USD, 20000)
  await call('PATCH', profile.id, { action: 'revoke', version: stale.version })
  assert.equal((await call('GET', clone.id)).profile.enterprise, false)
})


test('HRN 6 identical private addresses must have distinct sealed routes, sites and owners', async () => {
  // Only the OS route probe and device calls are simulated. Membership, grant,
  // route stamp, policy, enrollment and inspection run against disposable SQL.
  const originalPolicy=process.env.ANTENNA_MANAGEMENT_NETWORKS
  try {
    const routers=['site-one','site-two']
    const paths={}
    for(const [i,id] of routers.entries()) {
      const ip='10.21.20.'+(i+1)
      paths[id]={source:'10.23.1.'+(i+1),device:'site'+i}
      await db.router.create({data:{id,name:id,nasname:ip,ipAddress:ip,shortname:id,secret:randomUUID(),isActive:true}})
      await db.managementOrganization.create({data:{id,name:id}})
      await db.radiusNetwork.create({data:{id,name:id,createdBy:session.id,organizationId:id,ownerId:id}})
      await db.radiusMember.create({data:{routerId:id,networkId:id,assignedBy:session.id}})
    }
    process.env.ANTENNA_MANAGEMENT_NETWORKS=JSON.stringify(Object.fromEntries(routers.map(id=>[id,{cidrs:['192.168.22.13/32']}])))
    const config={address:'192.168.22.13',name:'Site fixture',link:'PtP'}
    await assert.rejects(enroll(db,access,config),{status:400})
    process.env.ANTENNA_SITE_ROUTES=JSON.stringify(paths)
    const panel=await cards(db,access,true)
    const refs=routers.map(id=>({...config,siteId:id,siteStamp:panel.sites.find(s=>s.id===id).stamp}))
    await assert.rejects(enroll(db,access,{...refs[0],siteId:refs[1].siteId}),{status:409})
    const scoped={...access,scope:{...scope(),isGlobal:false,allowedRouterIds:[routers[0]],role:'TECHNICIAN'}}
    await assert.rejects(enroll(db,scoped,refs[1]),{status:403})
    const items=[]
    for(const [i,ref] of refs.entries()) {
      const {id}=await enroll(db,access,ref)
      items.push(id)
      assert.equal(sources.at(-1),paths[ref.siteId].source)
      const ownership=await db.managementResource.findUniqueOrThrow({where:{kind_resourceId:{kind:'antenna',resourceId:id}}})
      assert.equal(ownership.organizationId,routers[i])
      assert.equal(ownership.routerId,routers[i])
    }
    assert.deepEqual((await cards(db,scoped,true)).items.map(x=>x.id),items.slice(0,1))
    const before=sources.length
    const first=await db.antennaNode.findUniqueOrThrow({where:{id:items[0]}})
    await db.radiusMember.update({where:{routerId:routers[0]},data:{assignedAt:new Date(0)}})
    assert.deepEqual((await cards(db,scoped,true)).items,[])
    const {guard}=require(base+'store')
    await assert.rejects(guard(db,first,first.config),{status:409})
    process.env.ANTENNA_SITE_ROUTES=JSON.stringify({...paths,[routers[1]]:paths[routers[0]]})
    await assert.rejects(enroll(db,access,refs[1]),{status:409})
    assert.equal(sources.length,before)
  } finally {
    process.env.ANTENNA_MANAGEMENT_NETWORKS=originalPolicy
    delete process.env.ANTENNA_SITE_ROUTES
  }
})
