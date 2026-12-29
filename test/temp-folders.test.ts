import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/* Test files may change files only in folders made under the system's temporary folder.
 * This is a rule check on the source of each test file: a file that changes files must either make
 * its own temporary folder, or import a helper in test/ that does. Break it on purpose and this fails. */

const CHANGES = /\b(writeFile|mkdir|rename|symlink|truncate|utimes|createWriteStream|appendFile|copyFile|cp|unlink|rm|rmdir|chmod)\(/
const TEMP = /\btmpdir\(|\bmkdtemp\(/
const HELPER_IMPORT = /from\s+'\.\/([\w-]+)'/g

describe('test files change files only in temporary folders', () => {
  it('every test file that changes files makes its folders under the temporary folder', async () => {
    const dir = join(process.cwd(), 'test')
    const names = (await readdir(dir)).filter((n) => n.endsWith('.ts'))
    const offenders: string[] = []
    let checked = 0
    for (const name of names) {
      const source = await readFile(join(dir, name), 'utf8')
      if (!CHANGES.test(source) || name === 'temp-folders.test.ts') continue
      checked++
      if (TEMP.test(source)) continue
      let helped = false
      for (const match of source.matchAll(HELPER_IMPORT)) {
        const helper = await readFile(join(dir, `${match[1]}.ts`), 'utf8').catch(() => '')
        if (TEMP.test(helper)) helped = true
      }
      if (!helped) offenders.push(name)
    }
    expect(checked).toBeGreaterThan(50)
    expect(offenders).toEqual([])
  })
})
