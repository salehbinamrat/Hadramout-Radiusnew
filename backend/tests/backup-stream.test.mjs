import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { gzipSync } from 'node:zlib'
import { decryptBackupBuffer, encryptBackupBuffer } from '../src/server/crypto/backup-crypto.ts'
import { withScratchFile, readBackup, writeBackup } from '../src/server/crypto/backup-stream.ts'
import { verifyCopy, withRestoreWorkspace } from '../src/server/services/backup-mariadb.ts'
import { saveBackupUpload } from '../src/server/services/backup-upload.ts'

test('Backup files remain private and compatible with HRBK1 across key rotations', async () => {
  const value = randomBytes(300000)
  const old = randomBytes(32).toString('hex')
  process.env.BACKUP_ENCRYPTION_KEY = old
  await withRestoreWorkspace(async dir => {
    await withScratchFile(dir, async out => {
      await writeBackup(dir, Readable.from(value), out, true)
      const bytes = await out.readFile()
      assert.deepEqual(decryptBackupBuffer(bytes, old).plainSql, value)
      assert.deepEqual(await readdir(dir), [])
    })
    const { encrypted, plaintextSha256 } = encryptBackupBuffer(value, old)
    process.env.BACKUP_ENCRYPTION_KEY = randomBytes(32).toString('hex')
    process.env.BACKUP_ENCRYPTION_LEGACY_KEYS = old
    await withScratchFile(dir, async archive => {
      await archive.writeFile(encrypted)
      const proof = await readBackup(dir, archive, '.enc')
      assert.equal(proof.sha256, plaintextSha256)
      assert.equal(proof.verifiedBytes, value.length)
      await archive.truncate(encrypted.length - 5)
      await assert.rejects(readBackup(dir, archive, '.enc'))
    })
    assert.deepEqual(await readdir(dir), [])
  })
})

test('Backup preview streams exactly one file, rejects mixed versions and truncated SQL', async () => {
  const sql = Buffer.from('-- MariaDB dump of disposable example - truncated file for testing detection\nCREATE TABLE example (id INTEGER,\n')
  const form = (...fields) => {
    const fd = new FormData()
    for (const field of fields) fd.append(field, new Blob([gzipSync(sql)]), 'copy.sql.gz')
    return new Request('https://example.test', {method:'POST', body: fd})
  }
  await withRestoreWorkspace(async dir => {
    await withScratchFile(dir, async archive => {
      const suffix = await saveBackupUpload(form('preview'), dir, archive)
      assert.equal(suffix, '.gz')
      assert.equal((await readBackup(dir, archive, suffix)).verifiedBytes, 111)
      await assert.rejects(verifyCopy(dir, archive, suffix, 'irrelevant'), /خاتمة/)
    })
    for (const fields of [['file'], ['preview','preview'], ['other']]) {
      await assert.rejects(withScratchFile(dir, fd => saveBackupUpload(form(...fields), dir, fd)))
    }
    assert.deepEqual(await readdir(dir), [])
  })
})

test('a different intact archive cannot pass a history-bound drill, even without an offline export', async () => {
  await withRestoreWorkspace(async dir => withScratchFile(dir, async archive => {
    await archive.writeFile('-- MariaDB dump\nCREATE TABLE lab (id INT);\n-- Dump completed on 2026-12-21\n')
    await assert.rejects(verifyCopy(dir, archive, '.sql', 'unused', {sha256:'a'.repeat(64)}), /بصمة البيانات/)
  }))
})

test('upload rejects other archives, empty forms, malformed boundaries and reports size and space separately', async () => {
  const { uploadFailure, InvalidArchive } = await import('../src/server/services/backup-upload.ts')
  const { maxArchiveBytes, checkSpace } = await import('../src/server/crypto/backup-stream.ts')
  await withRestoreWorkspace(async dir => {
    await assert.rejects(checkSpace(dir, Number.MAX_SAFE_INTEGER), e => uploadFailure(e).status === 507)
    assert.equal(uploadFailure(Object.assign(new Error('sensitive'), { code:'ENOSPC' })).status, 507)
    assert.ok(!uploadFailure(new Error('sensitive')).message.includes('sensitive'))
    for (const [filename, content] of [['router.tar.gz','not SQL'],['empty.sql','']]) {
      const body = new FormData()
      body.append('preview', new Blob([content]), filename)
      const req = new Request('https://example.test', {method:'POST', body})
      await assert.rejects(withScratchFile(dir, fd => saveBackupUpload(req, dir, fd)), InvalidArchive)
    }
    const issue = headers => withScratchFile(dir, fd => saveBackupUpload(new Request('https://example.test',
      {method:'POST', body:'broken', headers}), dir, fd))
    await assert.rejects(issue({'content-type':'multipart/form-data; boundary='}), InvalidArchive)
    await assert.rejects(issue({'content-length':String(maxArchiveBytes + 65537)}), e => uploadFailure(e).status === 413)
  })
})

test('chunk upload binds owner, order, byte count and single-use finalization to an anonymous file', async () => {
  const { receiveBackupPart } = await import('../src/server/services/backup-upload.ts')
  const send = (cmd, body, owner = 'a') => receiveBackupPart(new Request('https://example.test', {
    method: 'POST', headers: {'content-type':'application/octet-stream'}, body,
  }), owner, cmd)
  const part = Buffer.alloc(4 * 1024 * 1024, 15)
  const total = part.length + 2
  const start = 'start enc ' + total
  await assert.rejects(send(start, Buffer.of(1)))
  await assert.rejects(send('start sql 1', Buffer.of(1, 2)))
  const ack = await send(start, part)
  const append = 'append ' + ack.uploadId + ' ' + part.length
  assert.equal(ack.received, part.length)
  await assert.rejects(send(append, Buffer.of(3, 4), 'b'))
  await assert.rejects(send('append ' + ack.uploadId + ' 2', Buffer.of(3, 4)))
  const { received } = await send(append, Buffer.of(3, 4))
  assert.equal(received, total)
  await assert.rejects(send(append, Buffer.of(3, 4)))
  const finish = 'save ' + ack.uploadId + ' ' + total
  await assert.rejects(send(finish, undefined, 'b'))
  const result = await send(finish)
  try {
    assert.equal(result.suffix,'.enc')
    assert.equal(result.save, true)
    assert.equal((await result.file.stat()).nlink, 0)
    assert.deepEqual(await result.file.readFile(), Buffer.concat([part, Buffer.of(3,4)]))
    await assert.rejects(send(finish))
  } finally { await result.file.close() }
  const short = await send(start, part)
  await assert.rejects(send('verify ' + short.uploadId + ' ' + part.length))
  const single = await send('start sql 2', Buffer.of(3, 4))
  const preview = await send('verify ' + single.uploadId + ' 2')
  assert.equal(preview.save, false)
  await preview.file.close()
})
