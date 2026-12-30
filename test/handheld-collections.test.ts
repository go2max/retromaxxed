import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import bootSource from '../handheld/payload/boot.sh?raw'
import { DEFAULT_SETTINGS, HELPER_VERSION, formatSettings, handheldTable } from '../src/core/handheld'
import { serialiseList } from '../src/core/collections'

// The start-up script (boot.sh) run with bash against a fake root, the way the handheld runs it. The placeholders are
// filled as the app's build fills them. Only Linux has the tools these scripts use, so the tests run there only.
const linux = process.platform === 'linux'
const d = linux ? describe : describe.skip

let base: string
let fs: string
let boot: string

/** boot.sh with the build's placeholders filled in. `romsRoot` is the folder that holds Tools and the settings. */
function bootText(romsRoot: string): string {
  return bootSource
    .replace('@@ROMS_ROOT@@', romsRoot)
    .split('@@HELPER_VERSION@@')
    .join(HELPER_VERSION)
    .replace('#@@HANDHELD_TABLE@@', () => handheldTable())
}

function put(rel: string, text: string | Buffer): void {
  const path = join(fs, rel)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}

function read(rel: string): string {
  return readFileSync(join(fs, rel), 'utf8')
}

function exists(rel: string): boolean {
  return existsSync(join(fs, rel))
}

/**
 * Hash of every file and folder under the fake root, so a test can see that nothing changed. helper.json is left out:
 * the start-up script rewrites it at every start with the current time (see write_status), which is not a collection.
 */
function treeHash(): string {
  const hash = createHash('sha256')
  const walk = (dir: string, prefix: string) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      const rel = `${prefix}/${name}`
      if (rel === '/roms/rk3326-studio/helper.json') continue
      // Written at each start by the screen-effect list (#68): a list of what is on the handheld, not a change to a file.
      if (rel === '/roms/rk3326-studio/screen-effects.txt') continue
      // The list of consoles and their emulators (#61): a report too, written only when it is different.
      if (rel === '/roms/rk3326-studio/console-report.txt') continue
      const info = statSync(path)
      if (info.isDirectory()) {
        hash.update(`D ${rel}\n`)
        walk(path, rel)
      } else {
        hash.update(`F ${rel} ${createHash('sha256').update(readFileSync(path)).digest('hex')}\n`)
      }
    }
  }
  walk(fs, '')
  return hash.digest('hex')
}

function env(): NodeJS.ProcessEnv {
  return { ...process.env, RK3326_STUDIO_TEST_ROOT: fs, HOME: join(fs, 'home', 'ark') }
}

function start(): string {
  const r = spawnSync('bash', [boot, 'before'], { env: env(), encoding: 'utf8', timeout: 120_000 })
  if (r.status !== 0) throw new Error(`boot failed: ${r.stdout}${r.stderr}`)
  return r.stdout + r.stderr
}

function undo(): void {
  const r = spawnSync('bash', [boot, 'undo'], { env: env(), encoding: 'utf8', timeout: 120_000 })
  if (r.status !== 0) throw new Error(`undo failed: ${r.stdout}${r.stderr}`)
}

const ES = 'home/ark/.emulationstation/es_settings.cfg'
const CFG_DIR = 'home/ark/.emulationstation/collections'
const ORIGINAL_ES = [
  '<?xml version="1.0"?>',
  '<bool name="ScreenSaverEnabled" value="true" />',
  '<string name="CollectionSystemsCustom" value="Favorites" />',
  ''
].join('\n')

/** One card with everything on it: Tools, settings, the lists and the games. */
function oneCard(): void {
  put('roms/rk3326-studio/settings.conf', formatSettings(DEFAULT_SETTINGS, false))
  put('roms/tools/.keep', '')
  put('roms/snes/Game.sfc', 'x')
  put('roms/snes/Other.sfc', 'y')
  put(ES, ORIGINAL_ES)
}

/** Tools on the first card, games on the second (roms2), as on a two-card dArkOSRE setup. */
function twoCards(): void {
  put('roms/rk3326-studio/settings.conf', formatSettings(DEFAULT_SETTINGS, false))
  put('roms/tools/.keep', '')
  put("roms2/psp/Zelda & Co's Café.iso", 'z')
  put('roms2/snes/Game.sfc', 'x')
  put(ES, ORIGINAL_ES)
}

function list(name: string, paths: string[], tag: string | null = null): void {
  put(`roms/rk3326-studio/collections/${name}.list`, serialiseList(name, tag, paths))
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'rk-collections-boot-'))
  fs = join(base, 'root')
  mkdirSync(fs, { recursive: true })
  boot = join(base, 'boot.sh')
  writeFileSync(boot, bootText('/roms'))
  chmodSync(boot, 0o755)
})

afterEach(() => {
  rmSync(base, { recursive: true, force: true })
})

d('collections on the handheld (boot.sh, fake root)', () => {
  it('writes the menu file with full handheld paths, and turns the collection on', () => {
    oneCard()
    list('Best RPGs', ['snes/Game.sfc', 'snes/Missing.sfc'])
    start()
    expect(read(`${CFG_DIR}/custom-Best RPGs.cfg`)).toBe('/roms/snes/Game.sfc\n')
    expect(read(ES)).toContain('value="Favorites,Best RPGs"')
    expect(read('roms/rk3326-studio/collections-notes.txt')).toContain('1 game(s) are not on the card')
  })

  it('finds a game on the second card, with its own folder name, and never mixes the two cards up', () => {
    twoCards()
    list("Zelda & Co's Café", ["psp/Zelda & Co's Café.iso", 'snes/Game.sfc'])
    start()
    expect(read(`${CFG_DIR}/custom-Zelda & Co's Café.cfg`)).toBe("/roms2/psp/Zelda & Co's Café.iso\n/roms2/snes/Game.sfc\n")
  })

  it('a second start changes nothing at all', () => {
    oneCard()
    list('Best RPGs', ['snes/Game.sfc', 'snes/Missing.sfc'])
    start()
    const before = treeHash()
    start()
    expect(treeHash()).toBe(before)
  })

  it('undo puts the menu settings back to identical bytes and removes what it made', () => {
    oneCard()
    list('Best RPGs', ['snes/Game.sfc'])
    start()
    expect(exists(CFG_DIR)).toBe(true)
    undo()
    expect(read(ES)).toBe(ORIGINAL_ES)
    expect(exists(`${CFG_DIR}/custom-Best RPGs.cfg`)).toBe(false)
    expect(exists(CFG_DIR)).toBe(false)
  })

  it('a list that is taken off the card is taken off the menu at the next start, and the settings are identical again', () => {
    oneCard()
    list('Best RPGs', ['snes/Game.sfc'])
    start()
    rmSync(join(fs, 'roms/rk3326-studio/collections/Best RPGs.list'))
    start()
    expect(exists(`${CFG_DIR}/custom-Best RPGs.cfg`)).toBe(false)
    expect(read(ES)).toBe(ORIGINAL_ES)
  })

  it('keeps the owner’s other names, in their order, when adding and when taking one out', () => {
    put('roms/rk3326-studio/settings.conf', formatSettings(DEFAULT_SETTINGS, false))
    put('roms/snes/Game.sfc', 'x')
    const original = ['<?xml version="1.0"?>', '<string name="CollectionSystemsCustom" value="Zed,Alpha" />', ''].join('\n')
    put(ES, original)
    list('Mid', ['snes/Game.sfc'])
    start()
    expect(read(ES)).toContain('value="Zed,Alpha,Mid"')
    undo()
    expect(read(ES)).toBe(original)
  })

  it('writes the key line when the menu has none, and removes it again on undo', () => {
    put('roms/rk3326-studio/settings.conf', formatSettings(DEFAULT_SETTINGS, false))
    put('roms/snes/Game.sfc', 'x')
    const original = '<?xml version="1.0"?>\n<bool name="A" value="true" />\n'
    put(ES, original)
    list('Solo', ['snes/Game.sfc'])
    start()
    expect(read(ES)).toContain('<string name="CollectionSystemsCustom" value="Solo" />')
    undo()
    expect(read(ES)).toBe(original)
  })

  it('a list taken off the card, whose menu file the owner already deleted, still leaves the menu', () => {
    oneCard()
    list('Best RPGs', ['snes/Game.sfc'])
    start()
    rmSync(join(fs, 'roms/rk3326-studio/collections/Best RPGs.list'))
    rmSync(join(fs, CFG_DIR, 'custom-Best RPGs.cfg'))
    start()
    expect(read(ES)).toBe(ORIGINAL_ES)
    undo()
    expect(read(ES)).toBe(ORIGINAL_ES)
  })

  describe('lists on the second games card', () => {
    /** A list on the given games folder (roms or roms2), as the app writes it there. */
    function listOn(root: string, name: string, paths: string[]): void {
      put(`${root}/rk3326-studio/collections/${name}.list`, serialiseList(name, null, paths))
    }

    it('reads a list that is only on the second card, and uses the second card path for it', () => {
      twoCards()
      listOn('roms2', 'Card two', ['snes/Game.sfc'])
      start()
      expect(read(`${CFG_DIR}/custom-Card two.cfg`)).toBe('/roms2/snes/Game.sfc\n')
      expect(read(ES)).toContain('value="Favorites,Card two"')
    })

    it('a name on both cards: the home card wins, and the note says so', () => {
      twoCards()
      put('roms/snes/Home.sfc', 'h')
      listOn('roms', 'Both', ['snes/Home.sfc'])
      listOn('roms2', 'Both', ["psp/Zelda & Co's Café.iso"])
      start()
      expect(read(`${CFG_DIR}/custom-Both.cfg`)).toBe('/roms/snes/Home.sfc\n')
      expect(read('roms/rk3326-studio/collections-notes.txt')).toContain('both games folders')
    })

    it('card two out at a start takes nothing away; back in, nothing changes', () => {
      twoCards()
      listOn('roms2', 'Card two', ['snes/Game.sfc'])
      start()
      const cfg = read(`${CFG_DIR}/custom-Card two.cfg`)
      const games = join(fs, 'roms2')
      const saved = join(base, 'roms2-saved')
      renameSync(games, saved)
      start()
      expect(read(`${CFG_DIR}/custom-Card two.cfg`)).toBe(cfg)
      expect(read(ES)).toContain('value="Favorites,Card two"')
      renameSync(saved, games)
      const before = treeHash()
      start()
      expect(treeHash()).toBe(before)
    })

    it('a list removed on card two is taken off the menu, while card two is in', () => {
      twoCards()
      listOn('roms2', 'Card two', ['snes/Game.sfc'])
      start()
      rmSync(join(fs, 'roms2/rk3326-studio/collections/Card two.list'))
      start()
      expect(exists(`${CFG_DIR}/custom-Card two.cfg`)).toBe(false)
      expect(read(ES)).toBe(ORIGINAL_ES)
    })

    it('a list moved to the archive on card two (Remove) is taken off the menu at the next start', () => {
      twoCards()
      listOn('roms2', 'Card two', ['snes/Game.sfc'])
      start()
      mkdirSync(join(fs, 'roms2/.rk3326-studio/archive/collections'), { recursive: true })
      renameSync(join(fs, 'roms2/rk3326-studio/collections/Card two.list'), join(fs, 'roms2/.rk3326-studio/archive/collections/Card two.list'))
      start()
      expect(exists(`${CFG_DIR}/custom-Card two.cfg`)).toBe(false)
      expect(read(ES)).toBe(ORIGINAL_ES)
    })

    it('when none of a list’s games can be found, the old menu file is kept, with a note, not emptied', () => {
      twoCards()
      listOn('roms2', 'Card two', ['snes/Game.sfc'])
      start()
      const cfg = read(`${CFG_DIR}/custom-Card two.cfg`)
      rmSync(join(fs, 'roms2/snes'), { recursive: true, force: true })
      start()
      expect(read(`${CFG_DIR}/custom-Card two.cfg`)).toBe(cfg)
      expect(read('roms/rk3326-studio/collections-notes.txt')).toContain('the menu file is kept')
    })
  })

  it('a damaged list is skipped with a note, and nothing is written for it', () => {
    oneCard()
    put('roms/rk3326-studio/collections/Broken.list', 'name=Broken\nsnes/Game.sfc\n')
    const before = read(ES)
    start()
    expect(exists(`${CFG_DIR}/custom-Broken.cfg`)).toBe(false)
    expect(read(ES)).toBe(before)
    expect(read('roms/rk3326-studio/collections-notes.txt')).toContain('could not be read')
  })

  it('an unreadable menu settings file means nothing is changed, and the note says why', () => {
    oneCard()
    list('Best RPGs', ['snes/Game.sfc'])
    put(ES, 'this is not the menu file\n')
    const before = read(ES)
    start()
    expect(read(ES)).toBe(before)
    expect(exists(`${CFG_DIR}/custom-Best RPGs.cfg`)).toBe(false)
    expect(read('roms/rk3326-studio/collections-notes.txt')).toContain("can't be read")
  })

  it('never touches a custom file it did not make; a clash is noted and the list skipped', () => {
    oneCard()
    list('Mine', ['snes/Game.sfc'])
    put(`${CFG_DIR}/custom-Mine.cfg`, '/roms/snes/Other.sfc\n')
    const before = read(`${CFG_DIR}/custom-Mine.cfg`)
    start()
    expect(read(`${CFG_DIR}/custom-Mine.cfg`)).toBe(before)
    expect(read('roms/rk3326-studio/collections-notes.txt')).toContain('already exists')
    undo()
    expect(read(`${CFG_DIR}/custom-Mine.cfg`)).toBe(before)
  })

  it('keeps the owner’s change to a file it made, and notes it', () => {
    oneCard()
    list('Best RPGs', ['snes/Game.sfc'])
    start()
    put(`${CFG_DIR}/custom-Best RPGs.cfg`, '/roms/snes/Other.sfc\n')
    start()
    expect(read(`${CFG_DIR}/custom-Best RPGs.cfg`)).toBe('/roms/snes/Other.sfc\n')
    expect(read('roms/rk3326-studio/collections-notes.txt')).toContain('changed on the handheld')
  })

  it('two lists with names that differ only in capitals: the second is skipped and noted', () => {
    oneCard()
    list('Best RPGs', ['snes/Game.sfc'])
    list('best rpgs', ['snes/Other.sfc'])
    start()
    const names = readdirSync(join(fs, CFG_DIR)).sort()
    expect(names).toEqual(['custom-Best RPGs.cfg'])
    expect(read('roms/rk3326-studio/collections-notes.txt')).toContain('ignoring capitals')
  })

  it('a list named like one of the menu’s own is skipped', () => {
    oneCard()
    list('Favorites', ['snes/Game.sfc'])
    start()
    expect(exists(`${CFG_DIR}/custom-Favorites.cfg`)).toBe(false)
  })

  it('takes 2,000 games, writes them all, and undo still gives identical bytes', () => {
    oneCard()
    const paths = Array.from({ length: 2000 }, (_, i) => `snes/Game ${i} & Co's Café.sfc`)
    for (const p of paths) put(`roms/${p}`, 'x')
    list('Big', paths)
    start()
    expect(read(`${CFG_DIR}/custom-Big.cfg`).split('\n').filter(Boolean)).toHaveLength(2000)
    undo()
    expect(read(ES)).toBe(ORIGINAL_ES)
  })

  it('a list with no games on the card writes an empty menu file and says so', () => {
    oneCard()
    list('Gone', ['snes/Nope.sfc'])
    start()
    expect(read(`${CFG_DIR}/custom-Gone.cfg`)).toBe('')
    expect(read('roms/rk3326-studio/collections-notes.txt')).toContain('none of its games are on the card')
  })

  it('makes no collection at all when there are no lists and nothing to undo', () => {
    oneCard()
    const before = treeHash()
    start()
    expect(treeHash()).toBe(before)
    expect(exists(CFG_DIR)).toBe(false)
  })
})
