// Compare clocks and service observations supplied by the lab. This module
// never opens a network connection, selects a live route or accepts commands.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { comparePaths } from '../backend/src/server/network/cloud-performance.ts'
export { comparePaths }

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(comparePaths(JSON.parse(readFileSync(0, 'utf8'))), null, 2))
  } catch {
    console.error('تعذّرت قراءة القياسات. راجع شكل البيانات وتوقيت العينات.')
    process.exitCode = 1
  }
}
