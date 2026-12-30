import { readFileSync, readdirSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  APP_FOLDER,
  chooseSettingsPlace,
  OLD_APP_FOLDER,
  OLD_PORTABLE_DATA_FOLDER,
  PORTABLE_DATA_FOLDER,
  pickFolderName
} from '../src/core/settings-place'
import { HELPER_FILE, installHelper, LEGACY_HELPER_FILE, readHandheld } from '../src/core/handheld'
import { factsView } from '../src/core/handheld-facts-view'
import type { Drive } from '../src/core/types'

/*
 * The app was called RK3326 Studio before 1.0.0. The new name is RetroMaxxed. The old name may appear only where a
 * person's existing files, folders or markers depend on it, and each such place is listed below with its reason.
 * Anything else that still says the old name fails this test.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OLD_NAME = /RK3326[ -]Studio/

/** A place where the old name is allowed. `contains` is text that must be on the line; each entry must still match. */
interface Allowed {
  /** Repository path, or a folder ending in "/" for everything under it. */
  path: string
  contains?: string
  reason: string
}

const ALLOWED: Allowed[] = [
  { path: 'docs/maintainers/work-log/', reason: 'history: the work log records what each change was called at the time' },
  { path: 'docs/releases/v0.1.0.md', reason: 'history: the 0.1.0 release notes as they were published' },
  { path: 'docs/releases/v1.0.0.md', contains: 'RK3326 Studio', reason: 'the release text says what the app was called before, once' },
  { path: 'test/app-name.test.ts', reason: 'this test: it names the old name to check it' },
  { path: 'src/core/usb-boot.ts', contains: 'RK3326 Studio', reason: 'block markers written into the start-up file on a handheld card; the code finds and replaces its block by these exact lines' },
  { path: 'docs/usb-card-reader.md', contains: 'RK3326 Studio', reason: 'shows the block markers above, which stay the same' },
  { path: 'src/core/card-capacity.ts', contains: 'MAGIC', reason: 'a marker written into the test files that the card test looks for' },
  { path: 'src/core/backup-place.ts', contains: "app: 'RK3326 Studio'", reason: 'a marker field in a file on the computer, read back to tell our files from others' },
  { path: 'src/core/settings-place.ts', contains: 'RK3326 Studio', reason: 'the folder names from before 1.0.0, which are kept in use when they exist' },
  { path: 'src/core/handheld.ts', contains: 'RK3326 Studio', reason: 'the entry name and marker from 0.1.0, so a card from 0.1.0 is still recognised' },
  { path: 'src/core/handheld-facts-view.ts', contains: 'RK3326 Studio facts', reason: 'the first line a facts file from 0.1.0 has' },
  { path: 'src/core/known-networks.ts', contains: 'RK3326 Studio', reason: 'comment: why a kept list from 0.1.0 can be set aside on a Mac' },
  { path: 'src/main/app-update.ts', contains: 'RK3326 Studio', reason: 'the Windows uninstaller name of a copy installed as 0.1.0' },
  { path: 'src/main/backup-place.ts', contains: 'RK3326 Studio', reason: 'comment on the folder rule for backups made before 1.0.0' },
  { path: 'handheld/app.sh', contains: 'RK3326 Studio', reason: 'the marker and tool names from 0.1.0, removed or recognised on the handheld' },
  { path: 'handheld/payload/boot.sh', contains: 'RK3326 Studio', reason: 'the 0.1.0 tool entry is recognised as ours by the start-up part' },
  { path: 'data/help/jobs-a.json', contains: 'RK3326 Studio', reason: 'help text: says that a backup folder from before 1.0.0 is still used' },
  { path: 'data/help/words-a.json', contains: 'RK3326 Studio', reason: 'help text: says that a backup folder from before 1.0.0 is still used' },
  { path: 'docs/run-the-app.md', contains: 'RK3326 Studio', reason: 'says where backups from before 1.0.0 are' },
  { path: 'test/handheld-script.test.ts', contains: 'RK3326 Studio', reason: 'tests that the 0.1.0 tool names are removed only when they are ours' }
]

/** Text files only: binary files are skipped by extension. */
const BINARY = /\.(png|jpe?g|gif|ico|icns|exe|zip|AppImage|bin|woff2?|ttf|gz|tgz|mp3|ogg|wav|mp4|dmg|blockmap|pdf)$/i
const SKIP_DIRS = new Set(['node_modules', '.git', 'out', 'dist', 'build', 'coverage', '.vite', '_site'])

function textFiles(folder: string, found: string[] = []): string[] {
  for (const name of readdirSync(folder)) {
    if (SKIP_DIRS.has(name)) continue
    const full = join(folder, name)
    if (statSync(full).isDirectory()) textFiles(full, found)
    else if (!BINARY.test(name)) found.push(full)
  }
  return found
}

function posix(path: string): string {
  return path.split(sep).join('/')
}

function allowedFor(path: string, line: string): Allowed | null {
  for (const entry of ALLOWED) {
    const matchesPath = entry.path.endsWith('/') ? path.startsWith(entry.path) : path === entry.path
    if (matchesPath && (entry.contains === undefined || line.includes(entry.contains))) return entry
  }
  return null
}

describe('the old name', () => {
  it('appears only in the allowed places, and each allowed place is still there', () => {
    const stray: string[] = []
    const used = new Set<Allowed>()
    for (const full of textFiles(ROOT)) {
      const path = posix(relative(ROOT, full))
      const lines = readFileSync(full, 'utf8').split(/\r?\n/)
      lines.forEach((line, index) => {
        if (!OLD_NAME.test(line)) return
        const entry = allowedFor(path, line)
        if (entry) used.add(entry)
        else stray.push(`${path}:${index + 1}: ${line.trim().slice(0, 120)}`)
      })
    }
    expect(stray).toEqual([])
    expect(ALLOWED.filter((entry) => !used.has(entry)).map((entry) => `${entry.path} ${entry.contains ?? ''}`)).toEqual([])
  })

  it('every allowed place has a reason', () => {
    for (const entry of ALLOWED) expect(entry.reason.trim().length).toBeGreaterThan(10)
  })
})

describe('the data folder rule', () => {
  const parent = join(tmpdir(), 'retromaxxed-folder-rule')
  const old = join(parent, OLD_APP_FOLDER)
  const fresh = join(parent, APP_FOLDER)
  const oldPortable = join(parent, OLD_PORTABLE_DATA_FOLDER)
  const newPortable = join(parent, PORTABLE_DATA_FOLDER)

  function existing(...paths: string[]): (path: string) => boolean {
    const set = new Set(paths)
    return (path) => set.has(path)
  }

  it('keeps the old folder when it exists', () => {
    expect(pickFolderName(OLD_APP_FOLDER, APP_FOLDER, existing(old), parent)).toBe(OLD_APP_FOLDER)
  })

  it('uses the new folder when only the new one exists', () => {
    expect(pickFolderName(OLD_APP_FOLDER, APP_FOLDER, existing(fresh), parent)).toBe(APP_FOLDER)
  })

  it('uses the new folder when neither exists', () => {
    expect(pickFolderName(OLD_APP_FOLDER, APP_FOLDER, existing(), parent)).toBe(APP_FOLDER)
  })

  it('keeps the old folder, and never both, when both exist', () => {
    expect(pickFolderName(OLD_APP_FOLDER, APP_FOLDER, existing(old, fresh), parent)).toBe(OLD_APP_FOLDER)
  })

  it('portable copy: keeps the old folder next to the app when it exists', () => {
    const place = chooseSettingsPlace({ portableDir: parent, perUserDir: join(parent, 'user'), canWrite: () => true, exists: existing(oldPortable) })
    expect(place).toEqual({ folder: oldPortable, kind: 'next-to-app', note: null })
  })

  it('portable copy: uses the new folder next to the app when the old one is not there', () => {
    const place = chooseSettingsPlace({ portableDir: parent, perUserDir: join(parent, 'user'), canWrite: () => true, exists: existing() })
    expect(place).toEqual({ folder: newPortable, kind: 'next-to-app', note: null })
  })
})

describe('the app id', () => {
  it('stays the old one, so the new version replaces the old one', () => {
    const builder = readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8')
    expect(builder).toMatch(/^appId: io\.github\.go2max\.rk3326-studio$/m)
    expect(builder).toMatch(/^productName: RetroMaxxed$/m)
    expect(builder).toMatch(/^artifactName: RetroMaxxed-/m)
  })
})

describe('the handheld tool entry', () => {
  let root: string
  let games: string

  function drive(): Drive {
    return {
      id: 'test-card',
      name: 'Test card',
      size: 16_000_000_000,
      bus: 'usb',
      removable: true,
      system: false,
      partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 16_000_000_000, mountPath: games }]
    } as unknown as Drive
  }

  const OLD_HELPER = `#!/bin/bash\n# RK3326 Studio\n# Version: 0.1.0\necho old\n`

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'retromaxxed-tool-entry-'))
    games = join(root, 'EASYROMS')
    await mkdir(join(games, 'tools'), { recursive: true })
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('a fresh card gets one entry, under the new name', async () => {
    expect(await installHelper(drive(), 'technical')).toEqual({ status: 'done' })
    expect(await readdir(join(games, 'tools'))).toEqual([HELPER_FILE])
    expect(HELPER_FILE).toBe('RetroMaxxed.sh')
  })

  it('an upgrade replaces the 0.1.0 entry in the same step: one entry, never two', async () => {
    await writeFile(join(games, 'tools', LEGACY_HELPER_FILE), OLD_HELPER)
    expect(await installHelper(drive(), 'technical')).toEqual({ status: 'done' })
    expect((await readdir(join(games, 'tools'))).sort()).toEqual([HELPER_FILE])
  })

  it('an upgrade sees the 0.1.0 entry as the app on the card, before the new one is written', async () => {
    await writeFile(join(games, 'tools', LEGACY_HELPER_FILE), OLD_HELPER)
    const status = await readHandheld(drive())
    expect(status.helper).not.toBe('not-installed')
  })

  it('a file that is not ours is left alone under both names', async () => {
    await writeFile(join(games, 'tools', LEGACY_HELPER_FILE), '#!/bin/bash\necho my own script\n')
    expect(await installHelper(drive(), 'technical')).toEqual({ status: 'done' })
    expect((await readdir(join(games, 'tools'))).sort()).toEqual([HELPER_FILE, LEGACY_HELPER_FILE].sort())
    expect(await readFileText(join(games, 'tools', LEGACY_HELPER_FILE))).toBe('#!/bin/bash\necho my own script\n')
  })

  it('a new-name file that is not ours is never replaced', async () => {
    await writeFile(join(games, 'tools', HELPER_FILE), '#!/bin/bash\necho someone else\n')
    expect(await installHelper(drive(), 'technical')).toEqual({ status: 'failed', reason: 'other' })
    expect(await readFileText(join(games, 'tools', HELPER_FILE))).toBe('#!/bin/bash\necho someone else\n')
  })

  it('a facts file from 0.1.0 is still read', () => {
    expect(factsView('RK3326 Studio facts for the project\nLines left out to keep private things out: 0\nx\n').kind).toBe('ready')
    expect(factsView('RetroMaxxed facts for the project\nLines left out to keep private things out: 0\nx\n').kind).toBe('ready')
    expect(factsView('something else\n').kind).toBe('unreadable')
  })
})

async function readFileText(path: string): Promise<string> {
  return readFileSync(path, 'utf8')
}
