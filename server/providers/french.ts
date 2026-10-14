import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const BASE = 'https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/ftp/'

/** 从 Kenneth French 数据库取一个 zip 内的 CSV 文本。zip 只用 `unzip -p` 读到内存，不解压到磁盘。 */
export async function fetchFrenchCsv(name: string): Promise<string> {
  const response = await fetch(`${BASE}${name}_CSV.zip`, { signal: AbortSignal.timeout(30_000) })
  if (!response.ok) throw new Error(`下载 ${name} 失败：HTTP ${response.status}`)
  const dir = mkdtempSync(join(tmpdir(), 'french-'))
  try {
    const zip = join(dir, 'data.zip')
    writeFileSync(zip, Buffer.from(await response.arrayBuffer()))
    return execFileSync('unzip', ['-p', zip], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
