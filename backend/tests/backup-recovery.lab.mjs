// Run as an unprivileged OS account with a fully migrated disposable MariaDB
// seeded from scripts/phase5a/database-fixtures.sql. No connection to a router.
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { withScratchFile, writeBackup, readBackup } from '../src/server/crypto/backup-stream.ts'
import { dumpDatabase, liveSchema, verifyCopy, withRestoreWorkspace } from '../src/server/services/backup-mariadb.ts'

test('Real encrypted dump, isolated import, failed SQL and offline re-export', async () => {
  const uri = new URL(process.env.DATABASE_URL)
  assert.equal(process.env.V24_DISPOSABLE_DB, 'yes')
  assert.equal(uri.hostname, '127.0.0.1')
  assert.equal(uri.pathname, '/phase_audit_restore')
  process.env.BACKUP_ENCRYPTION_KEY = randomBytes(32).toString('hex')
  const schema = await liveSchema()
  assert.match(schema, /^[0-9a-f]{64}$/)
  await withRestoreWorkspace(dir => withScratchFile(dir, async file => {
    const { sha256 } = await dumpDatabase(dir, file, true)
    await withScratchFile(dir, async exportTo => {
      const proof = await verifyCopy(dir, file, '.enc', schema, { sha256, exportTo })
      assert.equal(proof.encrypted, true)
      assert.deepEqual(proof.counts, {subscribers:1, invoices:2, payments:1, transactions:1, cards:2, sessions:1})
      const output = await exportTo.readFile({ encoding: 'utf8' })
      assert.match(output, /مشترك تجريبي/)
      assert.doesNotMatch(output, /^DROP TABLE/im)
      const copied = await withRestoreWorkspace(tmp => verifyCopy(tmp, exportTo, '.sql', schema))
      assert.deepEqual(copied.counts, proof.counts)
      // A view with identical output columns but elevated privileges must fail.
      const elevated = output.replace('SQL SECURITY INVOKER', 'SQL SECURITY DEFINER')
      assert.notEqual(elevated, output)
      await withScratchFile(dir, async damaged => {
        await damaged.writeFile(elevated)
        await assert.rejects(withRestoreWorkspace(tmp => verifyCopy(tmp, damaged, '.sql', schema)), /مخطط/)
      })
      // A dump can have a correct trailer and schema while a referenced row
      // was lost during export. Re-enabling FK checks does not rescan rows.
      for (const [table, key] of [['hotspot_profiles','p5-wifi'], ['transaction_categories','p5-income']]) {
        const altered = output.replace(/-- Dump completed on [^\n]+/, end =>
          `SET FOREIGN_KEY_CHECKS=0;\nDELETE FROM ${table} WHERE id='${key}';\nSET FOREIGN_KEY_CHECKS=1;\n${end}`)
        assert.notEqual(altered,output)
        await withScratchFile(dir, async damaged => {
          await damaged.writeFile(altered)
          await assert.rejects(withRestoreWorkspace(tmp => verifyCopy(tmp, damaged, '.sql', schema)), /المحاسبة/)
        })
      }
    })
  }))
  // A critical backup omits log rows but must preserve the accounting triggers.
  await withRestoreWorkspace(dir => withScratchFile(dir, async file => {
    const { sha256 } = await dumpDatabase(dir, file, true, 'critical')
    const proof = await withScratchFile(dir, stored => verifyCopy(dir, file, '.enc', schema, {sha256},
      async (sql, digest) => {
        const input = sql.createReadStream({ start: 0, autoClose: false })
        await writeBackup(dir, input, stored, true)
        const reopened = await readBackup(dir, stored, '.enc')
        assert.equal(reopened.sha256, digest)
        assert.equal(reopened.encrypted, true)
        return 'uploaded_lab.sql.gz.enc'
      }))
    assert.equal(proof.savedFilename, 'uploaded_lab.sql.gz.enc')
    assert.equal(proof.encrypted, true)
    assert.deepEqual(proof.counts, {subscribers:1, invoices:2, payments:1, transactions:1, cards:2, sessions:0})
  }))
  await withRestoreWorkspace(dir => withScratchFile(dir, async file => {
    await file.writeFile('-- MariaDB dump\nCREATE TABLE partial(id INT);\nCREATE TABLE broken (\n-- Dump completed on 2026-12-19\n')
    await assert.rejects(verifyCopy(dir, file, '.sql', schema), /MariaDB/)
  }))
  await withRestoreWorkspace(dir => withScratchFile(dir, async file => {
    await file.writeFile('-- MariaDB dump\nCREATE TABLE partial(id INT);\n-- Dump completed on 2026-12-19\n')
    let saved = false
    await assert.rejects(verifyCopy(dir, file, '.sql', schema, undefined, async () => { saved = true }), /مخطط/)
    assert.equal(saved, false)
  }))
  assert.equal(await liveSchema(), schema)
})
