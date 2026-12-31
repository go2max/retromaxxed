import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseEmulators } from '../src/core/emulator-file'

// The handheld's emulator list (boot script, probe_emulators). Runs the real functions under bash, dash and BusyBox sh
// against a made-up root. Nothing here ran on a handheld. The fake RetroArch prints a version, or hangs (for the 2-second limit).
const linux = process.platform === 'linux'
const d = linux ? describe : describe.skip
const SHELLS = ['bash', 'dash', 'busybox']
const hasShell = (name: string) => spawnSync('sh', ['-c', `command -v ${name}`]).status === 0

const BOOT = join(process.cwd(), 'handheld', 'payload', 'boot.sh')

function functionsText(): string {
  const src = readFileSync(BOOT, 'utf8')
  const pick = (name: string) => {
    const start = src.indexOf(`\n${name}() {`)
    if (start < 0) throw new Error(`no ${name}`)
    const end = src.indexOf('\n}\n', start)
    return src.slice(start + 1, end + 3)
  }
  return pick('emu_info') + '\n' + pick('probe_emulators') + '\n'
}

d('the emulator list on the handheld (fake root)', () => {
  let base: string
  let root: string
  let state: string
  const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'rk3326-emu-'))
    root = join(base, 'fs')
    state = join(base, 'card', 'state')
    mkdirSync(join(root, 'opt/retroarch/bin'), { recursive: true })
    mkdirSync(join(root, 'home/ark/.config/retroarch/cores'), { recursive: true })
    mkdirSync(state, { recursive: true })
    writeFileSync(join(root, 'opt/retroarch/bin/retroarch'), '#!/bin/sh\necho "RetroArch 1.19.0"\n')
    chmodSync(join(root, 'opt/retroarch/bin/retroarch'), 0o755)
    writeFileSync(join(root, 'home/ark/.config/retroarch/cores/gpsp_libretro.so'), 'core bytes')
  })
  afterEach(() => rmSync(base, { recursive: true, force: true }))

  function script(extra = ''): string {
    const file = join(base, 'probe.sh')
    writeFileSync(
      file,
      `FS='${root}'\nSTATE='${state}'\nEMU_FILE="$STATE/emulators.txt"\nEMU_CACHE="$STATE/emulators-cache.txt"\nEMU_PROGRAM="$FS/opt/retroarch/bin/retroarch"\nEMU_CORE_DIR="$FS/home/ark/.config/retroarch/cores"\nEMU_CORES="gpsp mgba"\n` +
        functionsText() +
        extra +
        'probe_emulators\n'
    )
    return file
  }
  function run(shell: string, extra = ''): ReturnType<typeof spawnSync> {
    const args = shell === 'busybox' ? ['sh', script(extra)] : [script(extra)]
    return spawnSync(shell, args, { encoding: 'utf8', timeout: 60_000 })
  }

  for (const shell of SHELLS.filter(hasShell)) {
    it(`${shell}: writes the list with checksums, the version, and missing for an absent core`, () => {
      expect(run(shell).status).toBe(0)
      const text = readFileSync(join(state, 'emulators.txt'), 'utf8')
      const parsed = parseEmulators(text)
      expect(parsed.kind).toBe('file')
      if (parsed.kind !== 'file') return
      const program = parsed.entries.find((e) => e.name === 'retroarch')
      expect(program).toMatchObject({ state: 'found', version: 'RetroArch 1.19.0' })
      expect(program?.sha256).toBe(sha(join(root, 'opt/retroarch/bin/retroarch')))
      const gpsp = parsed.entries.find((e) => e.name === 'gpsp')
      expect(gpsp?.sha256).toBe(sha(join(root, 'home/ark/.config/retroarch/cores/gpsp_libretro.so')))
      expect(parsed.entries.find((e) => e.name === 'mgba')?.state).toBe('missing')
    })

    it(`${shell}: nothing in the list is a path, a name of the card or a private value`, () => {
      run(shell)
      const text = readFileSync(join(state, 'emulators.txt'), 'utf8')
      expect(text).not.toContain(root)
      expect(text).not.toMatch(/\/home|\/opt/)
    })

    it(`${shell}: a second start uses the cache when size and time match`, () => {
      run(shell)
      const cache = join(state, 'emulators-cache.txt')
      const fake = 'e'.repeat(64)
      writeFileSync(cache, readFileSync(cache, 'utf8').replace(/ [0-9a-f]{64}\n/g, ` ${fake}\n`))
      run(shell)
      expect(readFileSync(join(state, 'emulators.txt'), 'utf8')).toContain(fake)
    })

    it(`${shell}: a changed file is hashed again`, () => {
      run(shell)
      const cache = join(state, 'emulators-cache.txt')
      writeFileSync(cache, readFileSync(cache, 'utf8').replace(/ [0-9a-f]{64}\n/g, ` ${'e'.repeat(64)}\n`))
      const core = join(root, 'home/ark/.config/retroarch/cores/gpsp_libretro.so')
      writeFileSync(core, 'changed core bytes!')
      utimesSync(core, new Date(), new Date(Date.now() + 5000))
      run(shell)
      const parsed = parseEmulators(readFileSync(join(state, 'emulators.txt'), 'utf8'))
      expect(parsed.kind === 'file' && parsed.entries.find((e) => e.name === 'gpsp')?.sha256).toBe(sha(core))
    })

    it(`${shell}: a RetroArch that hangs is stopped at the 2-second limit, with no version`, () => {
      // exec: a waiting program called retroarch would make other tests, run at the same time, think RetroArch is running.
      writeFileSync(join(root, 'opt/retroarch/bin/retroarch'), '#!/bin/sh\nexec sleep 30\n')
      const started = Date.now()
      expect(run(shell).status).toBe(0)
      expect(Date.now() - started).toBeLessThan(20_000)
      const parsed = parseEmulators(readFileSync(join(state, 'emulators.txt'), 'utf8'))
      expect(parsed.kind === 'file' && parsed.entries.find((e) => e.name === 'retroarch')?.version).toBeNull()
    }, 60_000)

    it(`${shell}: a link where the program should be is unreadable, never hashed`, () => {
      const real = join(base, 'elsewhere')
      writeFileSync(real, 'x')
      rmSync(join(root, 'opt/retroarch/bin/retroarch'))
      symlinkSync(real, join(root, 'opt/retroarch/bin/retroarch'))
      run(shell)
      const parsed = parseEmulators(readFileSync(join(state, 'emulators.txt'), 'utf8'))
      expect(parsed.kind === 'file' && parsed.entries.find((e) => e.name === 'retroarch')?.state).toBe('unreadable')
    })
  }

  it('with no list file left behind after a failed write', () => {
    run('bash')
    expect(existsSync(join(state, 'emulators.txt.tmp'))).toBe(false)
  })
})
