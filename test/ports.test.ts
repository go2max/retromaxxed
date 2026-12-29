import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanName, gamedirOf, listPorts, measureFolder, parsePortJson, plainName, type PortRow } from '../src/core/ports'

// Test folders are real folders in the system temp folder. Nothing here touches a real card.
let root = ''
let ports = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ports-test-'))
  ports = join(root, 'ports')
  await mkdir(ports)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function put(rel: string, bytes: number | string): Promise<void> {
  const abs = join(ports, rel)
  await mkdir(abs.slice(0, abs.lastIndexOf('/')), { recursive: true })
  await writeFile(abs, typeof bytes === 'string' ? bytes : Buffer.alloc(bytes, 7))
}

function row(rows: PortRow[], name: string): PortRow {
  const r = rows.find((x) => x.name === name || x.script === `${name}.sh`)
  if (!r) throw new Error(`no row for ${name}`)
  return r
}

describe('listing ports', () => {
  it('lists installed test ports with sizes that match the file system', async () => {
    await put('alpha.sh', 'GAMEDIR="/roms/ports/alpha"\n')
    await put('alpha/game.bin', 1000)
    await put('alpha/data/more.dat', 234)
    await put('beta.sh', 'GAMEDIR=/roms/ports/beta\n')
    await put('beta/run', 5)
    const list = await listPorts(ports)
    expect(list.scriptCount).toBe(2)
    expect(row(list.rows, 'alpha').bytes).toBe(1234)
    expect(row(list.rows, 'alpha').fileCount).toBe(2)
    expect(row(list.rows, 'alpha').matchedBy).toBe('script-gamedir')
    expect(row(list.rows, 'beta').bytes).toBe(5)
    expect(list.complete).toBe(true)
  })

  it('reads the size of a folder the same way as the file system', async () => {
    await put('gamma/a', 10)
    await put('gamma/sub/b', 20)
    const m = await measureFolder(join(ports, 'gamma'))
    expect(m).toEqual({ bytes: 30, fileCount: 2, complete: true })
  })

  it('flags a port whose folder was deleted as broken', async () => {
    await put('gone.sh', 'GAMEDIR=/roms/ports/gone\n')
    const r = row((await listPorts(ports)).rows, 'gone')
    expect(r.folder).toBeNull()
    expect(r.problems).toContain('no-folder')
    expect(r.status).toBe('unknown')
  })

  it('flags a folder with no script', async () => {
    await put('orphan/file', 3)
    const r = row((await listPorts(ports)).rows, 'orphan')
    expect(r.script).toBeNull()
    expect(r.problems).toEqual(['no-script'])
  })

  it('shows a script it cannot match as unknown, with no folder claimed', async () => {
    await put('mystery.sh', 'echo hello\n')
    const r = row((await listPorts(ports)).rows, 'mystery')
    expect(r.status).toBe('unknown')
    expect(r.folder).toBeNull()
    expect(r.problems).toEqual([])
  })

  it('uses port.json items to match a script to its folder, and reports missing items', async () => {
    await put('hero.sh', 'echo\n')
    await put('hero-dir/port.json', JSON.stringify({ items: ['hero.sh', 'needed.pak'], rtr: false, attr: { title: 'Hero Quest' } }))
    await put('hero-dir/file', 4)
    const r = row((await listPorts(ports)).rows, 'Hero Quest')
    expect(r.folder).toBe('hero-dir')
    expect(r.matchedBy).toBe('port-json')
    expect(r.status).toBe('needs-files')
    expect(r.missingItems).toEqual(['needed.pak'])
    expect(r.problems).toContain('missing-items')
  })

  it('counts save files left by a set-aside port quietly, not as a broken port', async () => {
    await put('saves-only/slot1.sav', 5)
    await put('saves-only/card.srm', 6)
    await put('psp/ULUS/SAVEDATA/data.bin', 7)
    await put('empty-dir/.keep-nothing/placeholder', 0)
    await rm(join(ports, 'empty-dir/.keep-nothing/placeholder'))
    const list = await listPorts(ports)
    expect(list.leftoverSaves).toBe(3)
    expect(list.rows.find((r) => r.folder === 'saves-only')).toBeUndefined()
    expect(list.rows.find((r) => r.folder === 'psp')).toBeUndefined()
  })

  it('still lists a folder with a non-save file and no script as a port problem', async () => {
    await put('stray/readme.txt', 'x')
    const list = await listPorts(ports)
    expect(row(list.rows, 'stray').problems).toEqual(['no-script'])
    expect(list.leftoverSaves).toBe(0)
  })

  it('marks a folder that two scripts share, so neither is set aside alone', async () => {
    await put('one.sh', 'GAMEDIR=/roms/ports/shared\n')
    await put('two.sh', 'GAMEDIR=/roms/ports/shared\n')
    await put('shared/x', 1)
    const list = await listPorts(ports)
    expect(row(list.rows, 'one').problems).toContain('shared-folder')
    expect(row(list.rows, 'two').problems).toContain('shared-folder')
  })

  it('keeps going past a damaged port.json and flags it, never calling it ready', async () => {
    await put('bad.sh', 'GAMEDIR=/roms/ports/bad\n')
    await put('bad/port.json', '{ "items": [ broken')
    const r = row((await listPorts(ports)).rows, 'bad')
    expect(r.problems).toContain('port-json-unreadable')
    expect(r.status).toBe('unknown')
    expect(r.bytes).not.toBeNull()
  })

  it('cleans odd names from strangers: control characters, separators, long titles', async () => {
    await put('odd.sh', 'GAMEDIR=/roms/ports/odd\n')
    const long = 'x'.repeat(300)
    await put('odd/port.json', JSON.stringify({ items: [], rtr: true, attr: { title: `Bad\u202e\u0007 name/../${long}` } }))
    const r = row((await listPorts(ports)).rows, cleanName(`Bad name/../${long}`))
    expect(r.name.length).toBeLessThanOrEqual(80)
    expect(r.name).not.toMatch(/[\u0000-\u001f\u202e/\\]/)
  })

  it('handles 200 ports in one folder', async () => {
    for (let i = 0; i < 200; i++) {
      await put(`p${String(i).padStart(3, '0')}.sh`, `GAMEDIR=/roms/ports/p${i}\n`)
      await put(`p${i}/f`, i + 1)
    }
    const list = await listPorts(ports)
    expect(list.scriptCount).toBe(200)
    expect(list.rows.filter((r) => r.folder !== null)).toHaveLength(200)
    expect(list.rows.reduce((n, r) => n + (r.bytes ?? 0), 0)).toBe((200 * 201) / 2)
  })

  it('never lists PortMaster or the shared folders as ports', async () => {
    await put('PortMaster/PortMaster.sh', 'x')
    await put('libs/a.squashfs', 4)
    await put('autoinstall/z.zip', 4)
    const list = await listPorts(ports)
    expect(list.folderCount).toBe(0)
    expect(list.rows).toHaveLength(0)
  })

  it('marks the result incomplete when a folder cannot be read', async () => {
    await put('t.sh', 'GAMEDIR=/roms/ports/t\n')
    await put('t/a', 2)
    const list = await listPorts(join(root, 'no-such-folder'))
    expect(list.complete).toBe(false)
  })
})

describe('parsers', () => {
  it('parses port.json fields and rejects non-objects', () => {
    expect(parsePortJson('[1,2]')).toBeNull()
    expect(parsePortJson('{"rtr": true, "items": ["../x", "ok.pak"]}')).toEqual({ items: ['ok.pak'], rtr: true, title: null })
  })

  it('finds GAMEDIR and plain names', () => {
    expect(gamedirOf('GAMEDIR="/roms2/ports/foo"')).toBe('foo')
    expect(plainName('../evil')).toBeNull()
    expect(plainName('a/b')).toBeNull()
  })
})
