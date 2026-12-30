import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// A missing "}" in one stylesheet makes the browser drop every rule after it: the app then shows unstyled pages.
async function cssFiles(dir: string): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await cssFiles(path)))
    else if (entry.name.endsWith('.css')) out.push(path)
  }
  return out
}

describe('stylesheets', () => {
  it('every stylesheet has as many "{" as "}" (comments left out)', async () => {
    const files = await cssFiles(join(__dirname, '..', 'src'))
    expect(files.length).toBeGreaterThan(0)
    const bad: string[] = []
    for (const file of files) {
      const text = (await readFile(file, 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '')
      const open = (text.match(/\{/g) ?? []).length
      const close = (text.match(/\}/g) ?? []).length
      if (open !== close) bad.push(`${file}: ${open} "{" and ${close} "}"`)
    }
    expect(bad).toEqual([])
  })
})
