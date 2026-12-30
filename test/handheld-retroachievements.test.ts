import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { handheldTable, BUILD_EPOCH } from '../src/core/handheld'
import bootSource from '../handheld/payload/boot.sh?raw'
import gameEndSource from '../handheld/payload/game-end.sh?raw'

// The RetroAchievements stage of the handheld's boot script (issue #37), run against a fake root. The passwords here are
// obvious dummies. Each test checks the whole files, not just one line.
const linux = process.platform === 'linux'
const d = linux ? describe : describe.skip

const OLD_PASS = 'old-not-a-real-one'
const NEW_PASS = 'new-not-a-real-one'
const CFG = ['home/ark/.config/retroarch/retroarch.cfg', 'home/ark/.config/retroarch32/retroarch.cfg']
const REQUEST = 'roms/rk3326-studio/retroachievements-request.txt'
const NOTES = 'roms/rk3326-studio/handheld-changes.txt'
const JOURNAL = 'var/lib/rk3326-studio/changes.tsv'

const ORIGINAL = (pass: string, enable = 'false', user = 'olduser') =>
  `video_driver = "gl"\ncheevos_enable = "${enable}"\ncheevos_username = "${user}"\ncheevos_password = "${pass}"\ncheevos_token = ""\nmenu_show = "true"\n`

const ON = `format=1\nwish=on\nusername=newuser\npassword=${NEW_PASS}\n`
const OFF = 'format=1\nwish=off\n'

const FAKE_PGREP = `#!/bin/bash
[ -n "\${FAKE_RUNNING:-}" ] && [ "\${@: -1}" = "\${FAKE_RUNNING}" ] && exit 0
exit 1
`
const FAKE_IP = '#!/bin/bash\nexit 1\n'
const FAKE_SYSTEMCTL = '#!/bin/bash\nexit 0\n'

let base: string
let fs: string
let bin: string

function materialise(text: string): string {
  return text
    .split('@@ROMS_ROOT@@').join('/roms')
    .split('@@HELPER_VERSION@@').join('0.0.0')
    .split('@@BUILD_EPOCH@@').join(String(BUILD_EPOCH))
    .split('#@@HANDHELD_TABLE@@').join(handheldTable())
}

function put(rel: string, text: string): void {
  const path = join(fs, rel)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}

function read(rel: string): string | null {
  const path = join(fs, rel)
  return existsSync(path) ? readFileSync(path, 'utf8') : null
}

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...process.env, RK3326_STUDIO_TEST_ROOT: fs, PATH: `${bin}:${process.env.PATH ?? ''}`, HOME: join(fs, 'home', 'ark'), ...extra }
}

function boot(stage: string, extra: Record<string, string> = {}) {
  return spawnSync('bash', [join(fs, 'usr', 'local', 'bin', 'boot.sh'), stage], { env: env(extra), encoding: 'utf8', timeout: 120_000 })
}

function every(): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else out[path.slice(fs.length + 1)] = readFileSync(path, 'utf8')
    }
  }
  walk(fs)
  return out
}

d('the RetroAchievements stage of the handheld boot script', () => {
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'rk3326-retro-'))
    fs = join(base, 'fs')
    bin = join(base, 'bin')
    mkdirSync(join(fs, 'usr', 'local', 'bin'), { recursive: true })
    mkdirSync(join(fs, 'var', 'lib'), { recursive: true })
    mkdirSync(join(fs, 'home', 'ark'), { recursive: true })
    mkdirSync(join(fs, 'roms'), { recursive: true })
    mkdirSync(bin, { recursive: true })
    for (const [name, text] of [['pgrep', FAKE_PGREP], ['ip', FAKE_IP], ['systemctl', FAKE_SYSTEMCTL]] as const) {
      writeFileSync(join(bin, name), text)
      chmodSync(join(bin, name), 0o755)
    }
    writeFileSync(join(fs, 'usr', 'local', 'bin', 'boot.sh'), materialise(bootSource))
    writeFileSync(join(fs, 'usr', 'local', 'bin', 'game-end.sh'), materialise(gameEndSource))
    put(CFG[0]!, ORIGINAL(OLD_PASS))
    put(CFG[1]!, ORIGINAL(OLD_PASS, 'true', 'other'))
  })

  afterEach(() => {
    rmSync(base, { recursive: true, force: true })
  })

  it('turns it on in both files, keeps the other lines, and removes the request', () => {
    put(REQUEST, ON)
    expect(boot('after').status).toBe(0)
    const expected = (enable: string, user: string) =>
      `video_driver = "gl"\ncheevos_enable = "${enable}"\ncheevos_username = "${user}"\ncheevos_password = "${NEW_PASS}"\ncheevos_token = ""\nmenu_show = "true"\n`
    expect(read(CFG[0]!)).toBe(expected('true', 'newuser'))
    expect(read(CFG[1]!)).toBe(expected('true', 'newuser'))
    expect(read(REQUEST)).toBeNull()
  })

  it('never writes the password into the notes, the journal or any file of the app (the RetroArch files hold it by design)', () => {
    put(REQUEST, ON)
    boot('after')
    for (const [name, text] of Object.entries(every())) {
      if (CFG.includes(name)) continue
      expect(text, name).not.toContain(NEW_PASS)
      expect(text, name).not.toContain(OLD_PASS)
    }
    const journal = read(JOURNAL) ?? ''
    // The old password is not kept: its journal line is an empty password line.
    expect(journal).toContain('cheevos_password = ""')
    expect(journal).toContain('cheevos_username = "olduser"')
    expect(read(NOTES) ?? '').toContain('the old password')
  })

  it('turning it off puts the old lines back, so each file is the original again except an empty password', () => {
    put(REQUEST, ON)
    boot('after')
    put(REQUEST, OFF)
    expect(boot('after').status).toBe(0)
    expect(read(CFG[0]!)).toBe(ORIGINAL(''))
    expect(read(CFG[1]!)).toBe(ORIGINAL('', 'true', 'other'))
    expect(read(REQUEST)).toBeNull()
    expect(read(NOTES) ?? '').toContain('turned off')
  })

  it('an "off" request with nothing turned on changes no byte', () => {
    const before = every()
    put(REQUEST, OFF)
    boot('after')
    const after = every()
    for (const name of CFG) expect(after[name]).toBe(before[name])
  })

  it('a file without all three lines is left whole, and the other file is still set', () => {
    put(CFG[1]!, 'video_driver = "gl"\ncheevos_enable = "false"\n')
    const before = read(CFG[1]!)
    put(REQUEST, ON)
    boot('after')
    expect(read(CFG[1]!)).toBe(before)
    expect(read(CFG[0]!)).toContain(`cheevos_password = "${NEW_PASS}"`)
    expect(read(NOTES) ?? '').toContain('has no RetroAchievements lines, so none were added')
  })

  it('a request that is not the shape the app writes changes nothing, is removed, and says so without the values', () => {
    const before = every()
    const bad = [
      'format=1\nwish=on\nusername=newuser\npassword=has"quote\n',
      'format=1\nwish=on\nusername=bad name\npassword=okay\n',
      'format=1\nwish=on\nusername=newuser\n',
      'format=2\nwish=on\nusername=newuser\npassword=okay\n',
      'format=1\nwish=maybe\n'
    ]
    for (const text of bad) {
      put(REQUEST, text)
      boot('after')
      expect(read(REQUEST)).toBeNull()
    }
    const after = every()
    for (const name of CFG) expect(after[name]).toBe(before[name])
    expect(read(NOTES) ?? '').toContain('not in the form the app writes')
    expect(read(NOTES) ?? '').not.toContain('has"quote')
  })

  it('while RetroArch runs, the request waits for the next start', () => {
    put(REQUEST, ON)
    const before = read(CFG[0]!)
    boot('after', { FAKE_RUNNING: 'retroarch' })
    expect(read(CFG[0]!)).toBe(before)
    expect(read(REQUEST)).toBe(ON)
    expect(read(NOTES) ?? '').toContain('waits for the next start')
  })

  it('a stop after the journal, or after a swap, leaves every file whole, and the next start finishes the job', () => {
    // The only texts a file may hold at a stop: the original, or the file after the first line was set.
    const afterEnable = `video_driver = "gl"\ncheevos_enable = "true"\ncheevos_username = "olduser"\ncheevos_password = "${OLD_PASS}"\ncheevos_token = ""\nmenu_show = "true"\n`
    const finalText = `video_driver = "gl"\ncheevos_enable = "true"\ncheevos_username = "newuser"\ncheevos_password = "${NEW_PASS}"\ncheevos_token = ""\nmenu_show = "true"\n`
    const cases: [string, string[]][] = [
      ['journal-cheevos_enable', [ORIGINAL(OLD_PASS)]],
      ['swapped-cheevos_enable', [ORIGINAL(OLD_PASS), afterEnable]],
      ['swapped-cheevos_password', [finalText]]
    ]
    for (const [step, allowed] of cases) {
      put(CFG[0]!, ORIGINAL(OLD_PASS))
      put(CFG[1]!, ORIGINAL(OLD_PASS, 'true', 'other'))
      put(REQUEST, ON)
      const stopped = boot('after', { RK3326_RETRO_TEST_CRASH: step })
      expect(stopped.status).toBe(137)
      expect(allowed).toContain(read(CFG[0]!))
      expect(read(CFG[1]!)).toBe(ORIGINAL(OLD_PASS, 'true', 'other'))
      expect(read(REQUEST)).toBe(ON)
      expect(boot('after').status).toBe(0)
      expect(read(CFG[0]!)).toBe(finalText)
      expect(read(REQUEST)).toBeNull()
      rmSync(join(fs, JOURNAL), { force: true })
    }
  })

  it('a damaged settings file is left whole', () => {
    put(CFG[0]!, 'cheevos_enable = "false"\ncheevos_username = \u0000\n')
    const before = read(CFG[0]!)
    put(REQUEST, ON)
    boot('after')
    expect(read(CFG[0]!)).toBe(before)
  })

  it('undo (removing the app) puts every line back the same way', () => {
    put(REQUEST, ON)
    boot('after')
    expect(boot('undo').status).toBe(0)
    expect(read(CFG[0]!)).toBe(ORIGINAL(''))
    expect(read(REQUEST)).toBeNull()
  })
})
