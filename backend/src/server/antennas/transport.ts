import { Client, type ClientChannel } from 'ssh2'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { request } from 'node:https'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Credentials, type Settings } from './policy.ts'
import { identify, status, stations, counters } from './telemetry.ts'

const commands = {
  board: 'cat /etc/board.info',
  firmware: 'cat /etc/version',
  status: 'mca-status',
  clients: 'wstalist',
  traffic: 'cat /proc/net/dev',
  uptime: 'cat /proc/uptime',
  backup: 'cat /tmp/system.cfg',
} as const
type Command = keyof typeof commands
function read(client: Client, command: Command): Promise<string> {
  return new Promise((resolve, reject) => {
    let stream: ClientChannel | undefined,
      done = false
    const finish = (err?: string, value = '') => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (err) {
        stream?.destroy()
        reject(Error(err))
      } else resolve(value)
    }
    const timer = setTimeout(() => finish('TIMEOUT'), 3500)
    client.exec(commands[command], (e, s) => {
      if (e) return finish('CHANNEL')
      if (done) {
        s.destroy()
        return
      }
      stream = s
      const parts: Buffer[] = []
      let bytes = 0
      s.stderr.resume()
      s.on('data', (chunk: Buffer) => {
        bytes += chunk.length
        if (bytes > (command === 'backup' || command === 'clients' ? 524288 : 65536)) finish('SIZE')
        else parts.push(chunk)
      })
        .once('error', () => finish('READ'))
        .once('close', (code: number) => {
          if (code !== 0 || !bytes) return finish('READ')
          finish(undefined, Buffer.concat(parts).toString('utf8'))
        })
    })
  })
}
export type Target = {
  address: string
  source?: string
  fingerprint: string
  config: Settings
  credentials: Credentials
}
export function fingerprint(key: Buffer) {
  return 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '')
}
async function inspect(client: Client, backup: boolean, expectedMac?: string | null) {
  // At most two read-only channels on one authenticated connection. A radio
  // limited to a single channel can still answer the second read in series.
  let at = 0
  async function timedRead(key: Command) {
    const raw = await read(client, key)
    if (key === 'traffic') at = Date.now()
    return raw
  }
  async function pair(first: Command, second: Command) {
    const [a, b] = await Promise.allSettled([timedRead(first), timedRead(second)])
    const retry = (r: PromiseSettledResult<string>, k: Command) =>
      r.status === 'fulfilled'
        ? r.value
        : r.reason?.message === 'CHANNEL'
          ? timedRead(k).catch(() => null)
          : null
    return [await retry(a, first), await retry(b, second)] as const
  }
  const [board, firmware] = await pair('board', 'firmware')
  if (!board || !firmware) throw Error('STATUS')
  const identity = identify(board, firmware)
  const rawStatus = await read(client, 'status')
  const radioAt = Date.now()
  const radio = status(rawStatus)
  const mac = identity.mac ?? radio.mac
  if (expectedMac && expectedMac !== mac) throw Error('IDENTITY')
  if (!mac) throw Error('IDENTITY')
  const [traffic, uptimeText] = await pair('traffic', 'uptime')
  const uptime =
    uptimeText && /^\d+(?:\.\d+)?\s/.test(uptimeText) ? Number(uptimeText.split(/\s+/)[0]) : radio.uptime
  const clients =
    radio.mode === 'AP'
      ? await read(client, 'clients')
          .then(stations)
          .catch(() => null)
      : null
  const snapshot = backup ? await read(client, 'backup').catch(() => null) : null
  const wireless = traffic ? counters(traffic, at, uptime) : null,
    lan = traffic ? counters(traffic, at, uptime, 'eth0') : null
  return {
    identity: { ...identity, mac },
    radioAt,
    radio: { ...radio, uptime, count: clients?.length ?? radio.count },
    clients,
    wireless,
    lan,
    snapshot,
    capabilities: {
      status: true,
      signal: radio.signal !== null,
      traffic: !!wireless,
      ethernet: !!lan,
      stations: clients !== null,
      backupRead: snapshot !== null,
    },
  }
}
type Readings = Awaited<ReturnType<typeof inspect>>
// Reject the handshake before authentication. No secret is supplied to this connection.
function connectionFault(error: NodeJS.ErrnoException) {
  if (error.code === 'ECONNREFUSED') return 'REFUSED'
  if (error.code === 'ETIMEDOUT' || (error as { level?: string }).level === 'client-timeout') return 'TIMEOUT'
  if (['EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL'].includes(error.code ?? '')) return 'ROUTE'
  return 'SSH'
}
export function observeKey(address: string, port: number, source?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const client = new Client()
    const stop = (e: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      reject(Error(connectionFault(e)))
      client.destroy()
    }
    const timer = setTimeout(() => stop({ name: 'timeout', message: 'timeout', code: 'ETIMEDOUT' }), 6000)
    client.on('error', stop).once('close', () => {
      clearTimeout(timer)
      reject(Error('SSH'))
    })
    client.connect({
      host: address,
      port,
      localAddress: source,
      username: 'probe',
      readyTimeout: 5000,
      hostVerifier(key: Buffer) {
        clearTimeout(timer)
        resolve(fingerprint(key))
        return false
      },
    })
  })
}

// Authorize and journal a single fixed operation on the same pinned, identified connection.
export function ssh(
  target: Target,
  backup = false,
  expectedMac?: string | null,
  authorizeReboot?: (uptime: number | null) => Promise<void>,
): Promise<Readings> {
  return new Promise((resolve, reject) => {
    const client = new Client()
    const { address, credentials: k, config: c } = target
    let mismatch = false,
      done = false
    const finish = (code: string, result?: Readings) => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (result) {
        client.end()
        resolve(result)
      } else {
        client.destroy()
        reject(Error(mismatch ? 'FINGERPRINT' : code))
      }
    }
    const timer = setTimeout(() => finish('TIMEOUT'), 18000)
    client.on('error', (e: Error & { level?: string }) =>
      finish(e.level === 'client-authentication' ? 'AUTH' : connectionFault(e)),
    )
    client.once('close', () => finish('SSH'))
    client.once('connect', () => client.setNoDelay(true))
    client.once('ready', () => {
      inspect(client, backup, expectedMac).then(
        (v) => {
          if (!authorizeReboot) return finish('', v)
          if (done || !expectedMac || v.identity.mac !== expectedMac) return finish('IDENTITY')
          void authorizeReboot(v.radio.uptime)
            .then(() => {
              if (done) return
              client.exec('reboot', (err, stream) => {
                if (err) return finish('CHANNEL')
                stream.on('error', () => finish('SSH'))
                stream.resume()
                stream.stderr.resume()
                stream.once('close', (code: number | null) =>
                  code === 0 ? finish('', v) : finish(code == null ? 'SSH' : 'REJECTED'),
                )
              })
            })
            .catch(() => finish('DENIED'))
        },
        (err) =>
          finish(['IDENTITY', 'UNSUPPORTED', 'TIMEOUT'].includes(err.message) ? err.message : 'STATUS'),
      )
    })
    try {
      client.connect({
        host: address,
        port: c.port,
        localAddress: target.source,
        username: k.username,
        ...(k.privateKey ? { privateKey: k.privateKey, passphrase: k.passphrase } : { password: k.password }),
        readyTimeout: 6000,
        tryKeyboard: false,
        hostVerifier: (key: Buffer) => {
          mismatch = fingerprint(key) !== target.fingerprint
          return !mismatch
        },
      })
    } catch {
      finish('AUTH')
    }
  })
}
const run = promisify(execFile)
export async function ping(address: string, source?: string) {
  try {
    const { stdout } = await run(
      '/usr/bin/ping',
      ['-n', '-c', '1', '-W', '1', ...(source ? ['-I', source] : []), address],
      {
        timeout: 2200,
        maxBuffer: 4096,
        env: { NODE_ENV: process.env.NODE_ENV, LC_ALL: 'C' },
      },
    )
    const latency = stdout.match(/time[=<]([0-9.]+)\s*ms/)
    return { ok: true, latency: latency ? Number(latency[1]) : null }
  } catch (e) {
    return { ok: (e as { code?: unknown }).code === 1 ? false : null, latency: null }
  }
}
export function snmpConfig(target: Target) {
  const { config: c, credentials: k } = target
  if (c.snmp === 'v3' && k.snmpUser && k.auth && k.privacy)
    return (
      [
        'defVersion 3',
        'defSecurityLevel authPriv',
        'defSecurityName ' + k.snmpUser,
        'defAuthType SHA-256',
        'defPrivType AES',
        'defAuthPassphrase ' + k.auth,
        'defPrivPassphrase ' + k.privacy,
      ].join('\n') + '\n'
    )
  if (c.snmp === 'v2c' && k.community) return 'defVersion 2c\ndefCommunity ' + k.community + '\n'
  throw Error('SNMP')
}
export function snmpValues(text: string) {
  if (/No Such (Instance|Object)/i.test(text)) throw Error('SNMP_INDEX')
  const rows = text.trim().split(/\r?\n/)
  if (rows.length !== 2 || rows.some((r) => !/^-[1-9]\d{0,2}$/.test(r) || Number(r) < -130))
    throw Error('SNMP')
  return { signal: Number(rows[0]), noise: Number(rows[1]) }
}
// Fallback is restricted to authenticated, encrypted SNMPv3. Read all fields in
// one response. IF-MIB ifPhysAddress must match the pinned device on the same
// index. hrSystemUptime is host uptime, unlike the SNMP agent's sysUpTime.
export function snmpFallbackValues(text: string, expectedMac: string) {
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
  function mac(value: string) {
    const hex = value
      .replace(/^"([^"]+)"$/, '$1')
      .trim()
      .replace(/ +/g, ':')
      .toUpperCase()
    return /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(hex) &&
      hex !== '00:00:00:00:00:00' &&
      !(parseInt(hex.slice(0, 2), 16) & 1)
      ? hex
      : null
  }
  if (rows.length !== 6 || mac(rows[0]) !== expectedMac.toUpperCase()) throw Error('SNMP_IDENTITY')
  const [, ticks, mode, oper, ap, dbm] = rows
  const uptime = /^\d{1,10}$/.test(ticks) && Number(ticks) <= 0xffffffff ? Number(ticks) / 100 : null
  // UBNT-AirMAX-MIB 20171003: sta(1), active interface, a distinct AP
  // and a current signed dBm reading. Do not infer association from old SSH data.
  const station = mode === '1' && oper === '1' && mac(ap) && mac(ap) !== mac(rows[0])
  const signal = station && /^-[1-9]\d{0,2}$/.test(dbm) && Number(dbm) >= -130 ? Number(dbm) : null
  return { fallback: true, signal, noise: null, uptime }
}
export async function snmp(target: Target, expectedMac?: string) {
  if (expectedMac !== undefined && (!expectedMac || target.config.snmp !== 'v3')) throw Error('SNMP_IDENTITY')
  const dir = await mkdtemp(join(tmpdir(), 'airmax-'))
  try {
    await writeFile(join(dir, 'snmp.conf'), snmpConfig(target), { mode: 0o600, flag: 'wx' })
    const c = target.config
    const args = [
      expectedMac ? '-Oqvtex' : '-Oqv',
      '-t',
      '2',
      '-r',
      '0',
      'udp:' + target.address + ':' + c.snmpPort,
      ...(expectedMac
        ? [
            '.1.3.6.1.2.1.2.2.1.6.' + c.ifIndex,
            '.1.3.6.1.2.1.25.1.1.0',
            '.1.3.6.1.4.1.41112.1.4.1.1.2.' + c.ifIndex,
            '.1.3.6.1.2.1.2.2.1.8.' + c.ifIndex,
            '.1.3.6.1.4.1.41112.1.4.5.1.4.' + c.ifIndex,
            '.1.3.6.1.4.1.41112.1.4.5.1.5.' + c.ifIndex,
          ]
        : [5, 8].map((n) => '.1.3.6.1.4.1.41112.1.4.5.1.' + n + '.' + c.ifIndex)),
    ]
    const { stdout } = await run('/usr/bin/snmpget', args, {
      timeout: 3500,
      maxBuffer: 4096,
      env: {
        NODE_ENV: process.env.NODE_ENV,
        HOME: dir,
        SNMPCONFPATH: dir,
        SNMP_PERSISTENT_DIR: dir,
        LC_ALL: 'C',
        MIBS: '',
      },
    })
    return expectedMac ? snmpFallbackValues(stdout, expectedMac) : snmpValues(stdout)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
// No redirects, fallback to plaintext, or automatic submission of SSH credentials.
export function httpsStatus(address: string, port: number, source?: string) {
  return new Promise<ReturnType<typeof status>>((resolve, reject) => {
    const req = request(
      {
        host: address,
        port,
        localAddress: source,
        path: '/status.cgi',
        method: 'GET',
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
        agent: false,
      },
      (res) => {
        if (res.statusCode !== 200) {
          // Record an authenticated TLS endpoint separately from valid metrics.
          // Never follow a redirect or transmit credentials.
          const login =
            res.statusCode === 401 ||
            res.statusCode === 403 ||
            ([301, 302, 303, 307, 308].includes(res.statusCode ?? 0) &&
              /^\/login(?:\.cgi)?(?:\?|$)/.test(res.headers.location ?? ''))
          reject(Error(login ? 'HTTPS_LOGIN' : 'HTTPS'))
          req.destroy()
          return
        }
        let bytes = 0
        const parts: Buffer[] = []
        res.on('data', (b: Buffer) => {
          if ((bytes += b.length) > 65536) req.destroy(Error('SIZE'))
          else parts.push(b)
        })
        res.on('error', () => reject(Error('HTTPS')))
        res.on('end', () => {
          try {
            const body = Buffer.concat(parts).toString()
            const data = status(body)
            if (!body.trim().startsWith('{') || (!data.mac && !data.mode && data.signal === null))
              throw Error()
            resolve(data)
          } catch {
            reject(Error('HTTPS'))
          }
        })
      },
    )
    const timer = setTimeout(() => req.destroy(Error('TIMEOUT')), 3500)
    req
      .on('error', () => reject(Error('HTTPS')))
      .once('close', () => clearTimeout(timer))
      .end()
  })
}
