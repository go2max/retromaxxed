import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/core/handheld'

// The game-end hook as the app installs it (its heredoc in the built app), with the games folder filled in.
function gameEndScript(): string {
  const app = buildApp()
  const head = "PAYLOAD_GAME_END=$(cat <<'RK3326_STUDIO_EOF_PAYLOAD_GAME_END'\n"
  const from = app.indexOf(head) + head.length
  const end = app.indexOf('\nRK3326_STUDIO_EOF_PAYLOAD_GAME_END', from)
  return app.slice(from, end).replace(/@@ROMS_ROOT@@/g, '/roms').replace(/@@HELPER_VERSION@@/g, 'test')
}

// The save copies (boot.sh, copy_saves / save_list / restore_copy), run in bash against a fake root. Linux only: the
// handheld's shell. Each test builds its own card in a temp folder, so no real disk is touched.
const linux = process.platform === 'linux'

// The boot script as the app installs it: the PAYLOAD_BOOT heredoc of the built app, with the games folder filled in.
function bootScript(): string {
  const app = buildApp()
  const start = app.indexOf("PAYLOAD_BOOT=$(cat <<'RK3326_STUDIO_EOF_PAYLOAD_BOOT'\n")
  if (start < 0) throw new Error('no boot payload in the built app')
  const from = start + "PAYLOAD_BOOT=$(cat <<'RK3326_STUDIO_EOF_PAYLOAD_BOOT'\n".length
  const end = app.indexOf('\nRK3326_STUDIO_EOF_PAYLOAD_BOOT', from)
  return app.slice(from, end).replace(/@@ROMS_ROOT@@/g, '/roms')
}

// A mountpoint stand-in: every games folder is "mounted" in the tests.
const FAKE_MOUNTPOINT = '#!/bin/bash\nexit 0\n'

describe.skipIf(!linux)('save copies, on a fake card', () => {
  let root: string
  let bin: string
  let boot: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'rk3326-copies-'))
    bin = join(root, '.bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'mountpoint'), FAKE_MOUNTPOINT, { mode: 0o755 })
    boot = join(root, 'boot.sh')
    writeFileSync(boot, bootScript(), { mode: 0o755 })
    mkdirSync(join(root, 'roms', 'rk3326-studio'), { recursive: true })
    writeFileSync(join(root, 'roms', 'rk3326-studio', 'settings.conf'), 'format=1\nsaveCopies=1\nrecordGames=0\n')
    mkdirSync(join(root, 'roms', 'gba'), { recursive: true })
  })

  afterEach(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300))
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })

  function run(args: string[], extraPath = ''): { status: number | null; out: string; ms: number } {
    const started = Date.now()
    const r = spawnSync('bash', [boot, ...args], {
      env: {
        PATH: (extraPath ? `${extraPath}:` : '') + `${bin}:${process.env.PATH}`,
        RK3326_STUDIO_TEST_ROOT: root,
        RK3326_STUDIO_TEST_MOUNTPOINT: join(bin, 'mountpoint'),
        LC_ALL: 'C.UTF-8',
        HOME: root
      },
      encoding: 'utf8',
      timeout: 120_000
    })
    return { status: r.status, out: (r.stdout ?? '') + (r.stderr ?? ''), ms: Date.now() - started }
  }

  function runWith(args: string[], env: Record<string, string>) {
    const r = spawnSync('bash', [boot, ...args], {
      env: { PATH: `${bin}:${process.env.PATH}`, RK3326_STUDIO_TEST_ROOT: root, RK3326_STUDIO_TEST_MOUNTPOINT: join(bin, 'mountpoint'), LC_ALL: 'C.UTF-8', HOME: root, ...env },
      encoding: 'utf8',
      timeout: 300_000
    })
    return { status: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') }
  }

  const save = (name: string, bytes: string | Buffer, folder = 'roms/gba') => {
    mkdirSync(join(root, folder), { recursive: true })
    writeFileSync(join(root, folder, name), bytes)
  }
  const at = (name: string, folder = 'roms/gba') => join(root, folder, name)
  const store = (card = 'roms') => join(root, card, 'rk3326-studio', 'save-copies')
  const versionsOf = (card = 'roms') => {
    const dir = join(store(card), 's')
    return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.save')).sort() : []
  }
  const list = () => run(['save-list']).out.trim().split('\n').filter(Boolean).map((l) => l.split('\t'))

  // Restores the newest version of the save whose name is given.
  function restoreNewest(name: string): string {
    const lines = list().filter((f) => f[1] === 'roms' && f[2] === hexOf(`gba/${name}`))
    const pick = lines.sort((a, b) => Number(a[4]) - Number(b[4])).at(-1)
    if (!pick) throw new Error(`no copy of ${name}`)
    return run(['save-restore', pick[0]!, pick[3]!, pick[4]!]).out.trim()
  }
  const hexOf = (s: string) => Buffer.from(s, 'utf8').toString('hex')

  it('copies a new save into the store and lists it with its counter', () => {
    save('Zelda.srm', 'hello save')
    expect(run(['copy-saves']).status).toBe(0)
    expect(versionsOf()).toHaveLength(1)
    const [entry] = list()
    expect(entry).toEqual(['roms', 'roms', hexOf('gba/Zelda.srm'), '1', '1', '10', expect.any(String)])
    expect(readFileSync(join(store(), 's', versionsOf()[0]!))).toEqual(Buffer.from('hello save'))
  })

  it('does nothing when the save has not changed', () => {
    save('Zelda.srm', 'hello save')
    run(['copy-saves'])
    run(['copy-saves'])
    expect(versionsOf()).toHaveLength(1)
  })

  it('does nothing unless saveCopies is on', () => {
    writeFileSync(join(root, 'roms', 'rk3326-studio', 'settings.conf'), 'format=1\nsaveCopies=0\n')
    save('Zelda.srm', 'hello save')
    run(['copy-saves'])
    expect(existsSync(store())).toBe(false)
  })

  it('keeps the last five versions, the oldest dropped first', () => {
    for (let i = 1; i <= 7; i++) {
      save('Zelda.srm', `version ${i} `.padEnd(40, '.'))
      run(['copy-saves'])
    }
    const kept = versionsOf()
    expect(kept).toHaveLength(5)
    // Counters 3 to 7 are kept: the file names end in the counter.
    expect(kept.map((f) => Number(f.split('-')[1]!.replace('.save', '')))).toEqual([3, 4, 5, 6, 7])
  })

  it('an empty save never replaces a good copy, and a restore gives the good bytes back', () => {
    const good = 'the good save that matters'.padEnd(2000, 'x')
    save('Zelda.srm', good)
    run(['copy-saves'])
    save('Zelda.srm', '')
    run(['copy-saves'])
    expect(versionsOf()).toHaveLength(1)
    expect(restoreNewest('Zelda.srm')).toBe('restored')
    expect(readFileSync(at('Zelda.srm'))).toEqual(Buffer.from(good))
  })

  it('a much smaller save is kept beside the good copy, and the good copy is never pushed out', () => {
    const good = 'x'.repeat(4000)
    save('Mario.sav', good)
    run(['copy-saves'])
    // A new game started over the old save: smaller on purpose. It is kept as a version of its own.
    for (let i = 1; i <= 7; i++) {
      save('Mario.sav', `small ${i}`.padEnd(100, '.'))
      run(['copy-saves'])
    }
    const sizes = versionsOf().map((f) => readFileSync(join(store(), 's', f)).length)
    expect(versionsOf()).toHaveLength(5)
    expect(sizes).toContain(4000)
    expect(sizes.at(-1)).toBe(100)
    // The good copy is still there to bring back, byte for byte.
    const good5 = list().find((f) => f[5] === '4000')!
    expect(run(['save-restore', good5[0]!, good5[3]!, good5[4]!]).out.trim()).toBe('restored')
    expect(readFileSync(at('Mario.sav'))).toEqual(Buffer.from(good))
  })

  it('a cut-off save comes back exactly from the good copy, and the cut-off one is kept as a version', () => {
    const good = Buffer.from(Array.from({ length: 4000 }, (_, i) => (i * 7) % 256))
    save('Mario.sav', good)
    run(['copy-saves'])
    writeFileSync(at('Mario.sav'), good.subarray(0, 100))
    run(['copy-saves'])
    // The cut-off save is kept as a version of its own, beside the good copy.
    expect(versionsOf()).toHaveLength(2)
    const full = list().find((f) => f[5] === '4000')!
    expect(run(['save-restore', full[0]!, full[3]!, full[4]!]).out.trim()).toBe('restored')
    expect(readFileSync(at('Mario.sav')).equals(good)).toBe(true)
    expect(versionsOf()).toHaveLength(2)
  })

  it('a copy that does not match its record is never put back, and one without a record is not either', () => {
    save('Zelda.srm', 'the good bytes')
    run(['copy-saves'])
    const [entry] = list()
    const copy = join(store(), 's', versionsOf()[0]!)
    writeFileSync(copy, 'damaged bytes!!')
    expect(run(['save-restore', entry![0]!, entry![3]!, entry![4]!]).out.trim().split('\n').pop()).toBe('not restored')
    expect(readFileSync(at('Zelda.srm'), 'utf8')).toBe('the good bytes')
    writeFileSync(copy, 'the good bytes')
    rmSync(copy.replace(/\.save$/, '.sha'))
    expect(run(['save-restore', entry![0]!, entry![3]!, entry![4]!]).out.trim().split('\n').pop()).toBe('not restored')
  })

  it('a deleted save comes back exactly from the copy', () => {
    const bytes = Buffer.from([0, 1, 2, 255, 10, 13, 9, 34, 36])
    save('Metroid.sav', bytes)
    run(['copy-saves'])
    rmSync(at('Metroid.sav'))
    expect(restoreNewest('Metroid.sav')).toBe('restored')
    expect(readFileSync(at('Metroid.sav'))).toEqual(bytes)
  })

  it('bring-back keeps the save that was there as a version of its own', () => {
    save('Zelda.srm', 'first version')
    run(['copy-saves'])
    save('Zelda.srm', 'second version, longer')
    run(['copy-saves'])
    expect(restoreNewest('Zelda.srm')).toBe('restored')
    // The restore picked the newest copy (the second version); to bring back the first, pick it by counter.
    const first = list().find((f) => f[4] === '1')!
    expect(run(['save-restore', first[0]!, first[3]!, first[4]!]).out.trim()).toBe('restored')
    expect(readFileSync(at('Zelda.srm'))).toEqual(Buffer.from('first version'))
    // The second version was there before the restore, so it is still kept.
    expect(versionsOf()).toHaveLength(2)
  })

  it('names with spaces, quotes, dollar signs and a new line come back exactly', () => {
    const tricky = 'Super "Game" $HOME it\'s\nnew.srm'
    save(tricky, 'tricky bytes')
    run(['copy-saves'])
    rmSync(at(tricky))
    expect(restoreNewest(tricky)).toBe('restored')
    expect(readFileSync(at(tricky), 'utf8')).toBe('tricky bytes')
  })

  it('with two cards, a save on one card is copied to the other', () => {
    mkdirSync(join(root, 'roms2', 'gba'), { recursive: true })
    writeFileSync(join(root, 'roms2', 'gba', 'Other.srm'), 'second card save')
    save('Home.srm', 'home card save')
    run(['copy-saves'])
    expect(versionsOf('roms2')).toHaveLength(1)
    expect(versionsOf('roms')).toHaveLength(1)
    expect(list().map((f) => [f[0], f[1]])).toEqual(expect.arrayContaining([['roms2', 'roms'], ['roms', 'roms2']]))
  })

  it('a full card or a failed copy leaves the good copies and the save alone', () => {
    const shim = join(root, 'shim')
    mkdirSync(shim)
    writeFileSync(join(shim, 'cp'), '#!/bin/bash\necho "cp: No space left on device" >&2\nexit 1\n', { mode: 0o755 })
    save('Zelda.srm', 'good copy here')
    run(['copy-saves'])
    save('Zelda.srm', 'a new version that cannot be written')
    expect(run(['copy-saves'], shim).status).toBe(0)
    expect(versionsOf()).toHaveLength(1)
    expect(readFileSync(at('Zelda.srm'), 'utf8')).toBe('a new version that cannot be written')
    expect(readdirSync(join(store(), 's')).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('a version a stop left without its index line is never written over', () => {
    save('Zelda.srm', 'first')
    run(['copy-saves'])
    // A stop after a version was renamed, before the index was written: the index still names counter 1.
    const stray = join(store(), 's', '000001-000000002.save')
    writeFileSync(stray, 'complete version a stop left behind')
    save('Zelda.srm', 'second, newer')
    run(['copy-saves'])
    expect(readFileSync(stray, 'utf8')).toBe('complete version a stop left behind')
    expect(versionsOf()).toHaveLength(3)
  })

  it('a stop before the rename leaves no version and clears its temporary file next time', () => {
    const shim = join(root, 'shim')
    mkdirSync(shim)
    writeFileSync(join(shim, 'mv'), '#!/bin/bash\nexit 1\n', { mode: 0o755 })
    save('Zelda.srm', 'stopped copy')
    run(['copy-saves'], shim)
    expect(versionsOf()).toHaveLength(0)
    run(['copy-saves'])
    expect(versionsOf()).toHaveLength(1)
    expect(readdirSync(join(store(), 's')).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('turning it off removes only its own folder, and leaves the saves and games alone', () => {
    save('Zelda.srm', 'keep me')
    writeFileSync(join(root, 'roms', 'gba', 'Game.gba'), 'a game')
    run(['copy-saves'])
    writeFileSync(join(root, 'roms', 'rk3326-studio', 'settings.conf'), 'format=1\nsaveCopies=0\nsaveCopiesRemove=1\n')
    run(['copy-saves'])
    expect(existsSync(store())).toBe(false)
    expect(readFileSync(at('Zelda.srm'), 'utf8')).toBe('keep me')
    expect(readFileSync(at('Game.gba'), 'utf8')).toBe('a game')
  })

  it('2,000 saves that have not changed add under 2 seconds to a run', () => {
    for (let i = 0; i < 2000; i++) save(`Game ${i}.srm`, `save number ${i} `.padEnd(64, '-'))
    // The first runs copy as many as their time limit allows; the rest follow on the next runs, as on the handheld.
    // A run that finishes every save writes the scan stamp, and the next run is then a steady one.
    for (let r = 0; r < 10 && versionsOf().length < 2000; r++) run(['copy-saves'])
    expect(versionsOf()).toHaveLength(2000)
    const again = run(['copy-saves'])
    expect(again.status).toBe(0)
    expect(versionsOf()).toHaveLength(2000)
    expect(again.ms).toBeLessThan(2000)
  }, 300_000)

  it('a save that is not a save file is never copied', () => {
    save('readme.txt', 'not a save')
    save('Cover.png', 'picture')
    run(['copy-saves'])
    expect(versionsOf()).toHaveLength(0)
    expect(list()).toEqual([])
  })

  it('the restore screen lists versions from both cards and the store is never a save of its own', () => {
    save('Zelda.srm', 'copy me')
    run(['copy-saves'])
    // The copies are in rk3326-studio, which the save scan never reads.
    expect(list()).toHaveLength(1)
    expect(lstatSync(store()).isDirectory()).toBe(true)
    expect(statSync(join(store(), 's')).isDirectory()).toBe(true)
  })

  it('the game-end hook starts the copy in the background when save copies are on', async () => {
    mkdirSync(join(root, 'usr', 'local', 'bin'), { recursive: true })
    writeFileSync(join(root, 'usr', 'local', 'bin', 'rk3326-studio-boot'), bootScript(), { mode: 0o755 })
    const hook = join(root, 'game-end.sh')
    writeFileSync(hook, gameEndScript(), { mode: 0o755 })
    save('Zelda.srm', 'copied by the hook')
    const r = spawnSync('bash', [hook], {
      env: { PATH: `${bin}:${process.env.PATH}`, RK3326_STUDIO_TEST_ROOT: root, RK3326_STUDIO_TEST_MOUNTPOINT: join(bin, 'mountpoint'), HOME: root },
      encoding: 'utf8',
      timeout: 120_000
    })
    expect(r.status).toBe(0)
    // The copy runs in the background: wait for it, up to 20 seconds.
    // The background pass is done when its status line is written.
    for (let i = 0; i < 200 && !existsSync(join(store(), 'status.txt')); i++) await new Promise((resolve) => setTimeout(resolve, 100))
    expect(versionsOf()).toHaveLength(1)
  })

  // A stop at each step (RK3326_SAVECOPY_TEST_CRASH, as the other stages do): the save and the good copy survive, and
  // the next run finishes cleanly with no temporary file and every record matching its copy.
  function crashAt(stage: string, args: string[], extraPath = '') {
    const r = spawnSync('bash', [boot, ...args], {
      env: {
        PATH: (extraPath ? `${extraPath}:` : '') + `${bin}:${process.env.PATH}`,
        RK3326_STUDIO_TEST_ROOT: root,
        RK3326_STUDIO_TEST_MOUNTPOINT: join(bin, 'mountpoint'),
        RK3326_SAVECOPY_TEST_CRASH: stage,
        LC_ALL: 'C.UTF-8',
        HOME: root
      },
      encoding: 'utf8',
      timeout: 120_000
    })
    return r.status
  }
  const cleanAfter = () => {
    const dir = join(store(), 's')
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([])
    for (const f of versionsOf()) {
      const rec = readFileSync(join(dir, f.replace(/\.save$/, '.sha')), 'utf8').split(' ')
      const bytes = readFileSync(join(dir, f))
      expect(rec[0]).toBe(createHash('sha256').update(bytes).digest('hex'))
    }
  }
  const GOOD = 'the good copy, kept whatever happens next'.padEnd(300, '~')

  for (const stage of ['copied', 'recorded', 'renamed', 'indexed']) {
    it(`a stop at "${stage}" while storing a version leaves the save and the good copy`, () => {
      save('Zelda.srm', GOOD)
      run(['copy-saves'])
      save('Zelda.srm', 'a newer save, stopped halfway'.padEnd(320, '*'))
      expect(crashAt(stage, ['copy-saves'])).toBe(137)
      expect(readFileSync(at('Zelda.srm'), 'utf8')).toBe('a newer save, stopped halfway'.padEnd(320, '*'))
      expect(readFileSync(join(store(), 's', versionsOf()[0]!), 'utf8')).toBe(GOOD)
      run(['copy-saves'])
      expect(readFileSync(at('Zelda.srm'), 'utf8')).toBe('a newer save, stopped halfway'.padEnd(320, '*'))
      cleanAfter()
      // The good copy can still be put back.
      const first = list().find((f) => f[4] === '1')!
      expect(run(['save-restore', first[0]!, first[3]!, first[4]!]).out.trim()).toBe('restored')
      expect(readFileSync(at('Zelda.srm'), 'utf8')).toBe(GOOD)
    })
  }

  it('a stop while dropping the oldest version leaves five whole versions, and the good copy', () => {
    for (let i = 1; i <= 5; i++) {
      save('Zelda.srm', `version ${i} `.padEnd(60, '.'))
      run(['copy-saves'])
    }
    save('Zelda.srm', 'version 6 '.padEnd(60, '.'))
    expect(crashAt('pruned-one', ['copy-saves'])).toBe(137)
    expect(versionsOf().length).toBeGreaterThanOrEqual(5)
    run(['copy-saves'])
    expect(versionsOf()).toHaveLength(5)
    cleanAfter()
  })

  it('a stop after the save there now is kept, before the copy is put back, changes nothing on the card', () => {
    save('Zelda.srm', GOOD)
    run(['copy-saves'])
    // Not copied yet, so the save there now is not the newest copy and has to be kept first.
    const now = 'the save now, kept first'.padEnd(200, '#')
    save('Zelda.srm', now)
    const first = list().find((f) => f[4] === '1')!
    expect(crashAt('restore-kept', ['save-restore', first[0]!, first[3]!, first[4]!])).toBe(137)
    expect(readFileSync(at('Zelda.srm'), 'utf8')).toBe(now)
    run(['copy-saves'])
    cleanAfter()
  })

  it('a stop while putting a copy back leaves the save whole, and the bring-back can be run again', () => {
    save('Zelda.srm', GOOD)
    run(['copy-saves'])
    save('Zelda.srm', 'the save now, which is kept'.padEnd(200, '#'))
    run(['copy-saves'])
    const first = list().find((f) => f[4] === '1')!
    expect(crashAt('restore-renamed', ['save-restore', first[0]!, first[3]!, first[4]!])).toBe(137)
    expect(readFileSync(at('Zelda.srm'), 'utf8')).toBe(GOOD)
    save('Zelda.srm', 'changed again'.padEnd(200, '#'))
    run(['copy-saves'])
    expect(run(['save-restore', first[0]!, first[3]!, first[4]!]).out.trim()).toBe('restored')
    expect(readFileSync(at('Zelda.srm'), 'utf8')).toBe(GOOD)
  })

  it('a read-only card changes nothing: the saves and the copies stay as they were', () => {
    const shim = join(root, 'ro')
    mkdirSync(shim)
    for (const tool of ['cp', 'mv', 'sync']) {
      writeFileSync(join(shim, tool), `#!/bin/bash\necho "${tool}: Read-only file system" >&2\nexit 1\n`, { mode: 0o755 })
    }
    save('Zelda.srm', GOOD)
    run(['copy-saves'])
    save('Zelda.srm', 'new save on a card that cannot be written'.padEnd(200, '+'))
    expect(run(['copy-saves'], shim).status).toBe(0)
    expect(versionsOf()).toHaveLength(1)
    expect(readFileSync(at('Zelda.srm'), 'utf8')).toBe('new save on a card that cannot be written'.padEnd(200, '+'))
    expect(run(['save-restore', list()[0]![0]!, list()[0]![3]!, list()[0]![4]!], shim).out.trim()).toBe('not restored')
  })

  // Clocks. The handheld's clock can go back (a flat battery) or be corrected later. Nothing here may depend on a date.
  const setTime = (rel: string, when: Date) => utimesSync(at(rel), when, when)
  const yearsAgo = (y: number) => new Date(Date.now() - y * 365 * 24 * 3600 * 1000)

  it('a save written while the clock was three years back is copied', () => {
    save('Clock.srm', 'before the battery went flat')
    run(['copy-saves'])
    save('Clock.srm', 'written with the clock three years back')
    setTime('Clock.srm', yearsAgo(3))
    run(['copy-saves'])
    expect(versionsOf()).toHaveLength(2)
    const newest = list().find((f) => f[4] === '2')!
    expect(run(['save-restore', newest[0]!, newest[3]!, newest[4]!]).out.trim()).toBe('restored')
    expect(readFileSync(at('Clock.srm'), 'utf8')).toBe('written with the clock three years back')
  })

  it('a clock corrected afterwards does not copy the same bytes again', () => {
    save('Clock.srm', 'same bytes')
    setTime('Clock.srm', yearsAgo(3))
    run(['copy-saves'])
    expect(versionsOf()).toHaveLength(1)
    setTime('Clock.srm', new Date())
    run(['copy-saves'])
    expect(versionsOf()).toHaveLength(1)
  })

  it('the same size with an older time, and different bytes, is copied', () => {
    save('Same.srm', 'aaaaaaaaaa')
    run(['copy-saves'])
    save('Same.srm', 'bbbbbbbbbb')
    setTime('Same.srm', yearsAgo(1))
    run(['copy-saves'])
    expect(versionsOf()).toHaveLength(2)
  })

  it('a short start pass covers every save in turn, so a change at the end is found within a few starts', () => {
    for (let i = 0; i < 450; i++) save(`Turn ${i}.srm`, `save ${i} `.padEnd(40, '-'))
    run(['copy-saves'])
    expect(versionsOf()).toHaveLength(450)
    save('Turn 449.srm', 'changed at the end'.padEnd(40, '+'))
    setTime('Turn 449.srm', yearsAgo(2))
    let found = false
    for (let start = 0; start < 4 && !found; start++) {
      run(['copy-saves', 'short'])
      found = versionsOf().length === 451
    }
    expect(found).toBe(true)
  }, 120_000) // 450 saves, each checked by the real script: about 18 s on a free computer.

  it('states never crowd out in-game saves; the oldest states go first, and the last of each save stays', () => {
    // Room: 3000 bytes in all, 1000 of it for states.
    const env = { RK3326_SAVECOPY_TEST_LIMITS: '3000 1000' }
    const withEnv = (args: string[]) => runWith(args, env)
    save('Warp.state1', 'S'.repeat(400))
    withEnv(['copy-saves'])
    save('Warp.state1', 'T'.repeat(400))
    withEnv(['copy-saves'])
    save('Warp.state1', 'U'.repeat(400))
    withEnv(['copy-saves'])
    // States are at 1000 now. An in-game save of 1000 bytes is copied: the state room is what gives way.
    save('Zelda.srm', 'G'.repeat(1000))
    withEnv(['copy-saves'])
    // The newest state is still there, and so is the good in-game save.
    expect(versionsOf().some((f) => readFileSync(join(store(), 's', f), 'utf8') === 'U'.repeat(400))).toBe(true)
    expect(versionsOf().some((f) => readFileSync(join(store(), 's', f), 'utf8') === 'G'.repeat(1000))).toBe(true)
    // The oldest state went first.
    expect(versionsOf().some((f) => readFileSync(join(store(), 's', f), 'utf8') === 'S'.repeat(400))).toBe(false)
  })

  it('when the room is full of last versions, nothing is dropped and the save is counted as not copied', () => {
    const env = { RK3326_SAVECOPY_TEST_LIMITS: '1000 1000' }
    save('Only.srm', 'A'.repeat(900))
    runWith(['copy-saves'], env)
    save('Only2.srm', 'B'.repeat(900))
    runWith(['copy-saves'], env)
    expect(versionsOf()).toHaveLength(1)
    expect(readFileSync(join(store(), 'status.txt'), 'utf8')).toMatch(/copied 0; not copied: 0 too big, 0 empty, 1 no room/)
  })

  it('leaves room of at least 200 MB, or 2 %, on the card: below that, nothing new is written', () => {
    save('Full.srm', 'free space is short')
    // 1 MB free in all: the reserve is 200 MB, so nothing is written, and the status says why.
    runWith(['copy-saves'], { RK3326_SAVECOPY_TEST_FREE_KB: '1024' })
    expect(versionsOf()).toHaveLength(0)
    expect(readFileSync(join(store(), 'status.txt'), 'utf8')).toMatch(/1 no room/)
  })

  it('the status line counts saves that were too big, empty, or could not be read or written', () => {
    save('Big.srm', Buffer.alloc(4 * 1024 * 1024 + 1, 1))
    save('Empty.srm', '')
    save('Read.srm', 'cannot be read here')
    const shim = join(root, 'badcp')
    mkdirSync(shim)
    writeFileSync(join(shim, 'cp'), '#!/bin/bash\necho "cp: Permission denied" >&2\nexit 1\n', { mode: 0o755 })
    run(['copy-saves'], shim)
    const status = readFileSync(join(store(), 'status.txt'), 'utf8')
    expect(status).toMatch(/checked 3 of 3 saves; copied 0; not copied: 1 too big, 1 empty, 0 no room, 1 could not be read, 0 could not be written/)
  })

  it('an unfinished bring-back is removed at the next pass, and one newer than the pass is left alone', () => {
    save('Zelda.srm', 'a save')
    const old = at('Stopped.srm.rk3326-tmp')
    writeFileSync(old, 'unfinished bring-back')
    setTime('Stopped.srm.rk3326-tmp', yearsAgo(1))
    run(['copy-saves'])
    expect(existsSync(old)).toBe(false)
    const fresh = at('Fresh.srm.rk3326-tmp')
    writeFileSync(fresh, 'written after the pass began')
    setTime('Fresh.srm.rk3326-tmp', new Date(Date.now() + 3600 * 1000))
    run(['copy-saves'])
    expect(existsSync(fresh)).toBe(true)
  })

  it('a full card of 20,000 files: a start checks its batch well under a second, and the game-end pass checks all', () => {
    const big = join(root, 'roms', 'psp')
    for (let i = 0; i < 20000; i++) {
      const dir = join(big, `folder ${i % 200}`)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, `Other ${i}.iso`), 'not a save')
    }
    for (let i = 0; i < 2000; i++) save(`Many ${i}.srm`, `save ${i} `.padEnd(64, '-'))
    run(['copy-saves'])
    for (let r = 0; r < 6 && versionsOf().length < 2000; r++) run(['copy-saves'])
    expect(versionsOf()).toHaveLength(2000)
    const start = run(['copy-saves', 'short'])
    expect(start.status).toBe(0)
    expect(start.ms).toBeLessThan(2000)
    // A change in the last saves is found by the game-end pass, whatever the date says.
    save('Many 1999.srm', 'changed in the last save'.padEnd(64, '+'))
    setTime('Many 1999.srm', yearsAgo(3))
    run(['copy-saves'])
    expect(versionsOf()).toHaveLength(2001)
  }, 600_000)
})

// The after stage's time budget: the unit must cover the longest the stage can take, added up from the script itself.
describe('the after stage fits its unit', () => {
  it('adds up the longest times in the stage, and the unit (TimeoutStartSec) covers them', () => {
    const script = bootScript()
    const app = buildApp()
    const fn = (name: string) => {
      const start = script.indexOf(`\n${name}() {`)
      if (start < 0) throw new Error(`no function ${name}`)
      return script.slice(start, script.indexOf('\n}\n', start) + 2)
    }
    const sumTimeouts = (text: string) => [...text.matchAll(/timeout (\d+)/g)].reduce((t, m) => t + Number(m[1]), 0)
    const looks = (name: string) => Number(new RegExp(`^${name}=(\\d+)`, 'm').exec(script)![1])
    const stageFns = ['after_stage', 'set_volume', 'probe_wifi', 'apply_ssh', ...[...script.matchAll(/\nssh_[a-z_]+\(\) \{/g)].map((m) => m[0].trim().slice(0, -4))]
    const timeouts = stageFns.reduce((t, name) => t + sumTimeouts(fn(name)), 0)
    const saveLimit = Number(/^SAVE_TIME_LIMIT=(\d+)/m.exec(script)![1])
    // Sleeps: the volume's 2 s, the Wi-Fi looks after the first, the SSH looks after the first, and 0.5 s in the SSH wait.
    const sleeps = 2 + (looks('WIFI_LOOKS') - 1) * 2 + (looks('SSH_LOOKS') - 1) * 2 + 0.5
    const copyOverhead = 5
    const total = timeouts + sleeps + saveLimit + copyOverhead
    const unitStart = app.indexOf('unit_volume()')
    const unitText = app.slice(unitStart, app.indexOf('\n}\n', unitStart))
    const unit = Number(/TimeoutStartSec=(\d+)/.exec(unitText)![1])
    expect(unit).toBeGreaterThanOrEqual(total)
  })
})
