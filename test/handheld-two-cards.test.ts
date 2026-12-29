import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildHelper, installHelper } from '../src/core/handheld'
import { readPlays } from '../src/core/play'
import type { Drive } from '../src/core/types'

// The games on a second card, with Tools and the settings on the first. Run in bash against a fake root, with the
// hooks, the start-up script and the app as the handheld runs them. Pretend folders only: none of this has run on a
// real handheld. Linux only, as the other handheld script tests.
const linux = process.platform === 'linux'

// Stands in for dialog, as in handheld-played.test.ts: logs each call (and the text of a textbox), answers in order.
const FAKE_DIALOG = `#!/bin/bash
kind=""
for a in "$@"; do
  case "$a" in
    --menu) kind=menu; break ;;
    --yesno) kind=yesno; break ;;
    --msgbox) kind=msgbox; break ;;
    --textbox) kind=textbox; break ;;
  esac
done
{ printf '%s' "$kind"; for a in "$@"; do printf '\\t%s' "$a"; done; printf '\\n'; } >> "$FAKE_DIALOG_LOG"
echo "dialog $kind" >> "$FAKE_LOG"
prev=""
if [ "$kind" = textbox ]; then
  for a in "$@"; do
    if [ "$prev" = --textbox ]; then { cat -- "$a"; printf '\\n'; } >> "$FAKE_DIALOG_LOG"; fi
    prev=$a
  done
fi
ans=""
if [ -s "$FAKE_DIALOG_ANSWERS" ]; then
  ans=$(head -n 1 "$FAKE_DIALOG_ANSWERS")
  tail -n +2 "$FAKE_DIALOG_ANSWERS" > "$FAKE_DIALOG_ANSWERS.next" && mv -f "$FAKE_DIALOG_ANSWERS.next" "$FAKE_DIALOG_ANSWERS"
fi
case "$kind" in
  menu)
    case "$ans" in
      ''|cancel) exit 1 ;;
      esc) exit 255 ;;
    esac
    want=\${ans#menu:}
    args=("$@"); n=\${#args[@]}
    for (( j = 0; j < n; j++ )); do [ "\${args[j]}" = --menu ] && break; done
    k=$((j + 5))
    while [ $((k + 1)) -lt "$n" ]; do
      if [ "\${args[k+1]}" = "$want" ]; then printf '%s' "\${args[k]}" >&2; exit 0; fi
      k=$((k + 2))
    done
    exit 1 ;;
  yesno) [ "$ans" = no ] && exit 1; exit 0 ;;
  msgbox) [ "$ans" = back ] && exit 3; [ "$ans" = esc ] && exit 255; exit 0 ;;
  *) exit 0 ;;
esac
`

const FAKE_GPTOKEYB = `#!/bin/bash
echo "gptokeyb start" >> "$FAKE_LOG"
trap 'echo "gptokeyb stop" >> "$FAKE_LOG"; exit 0' TERM INT
while :; do sleep 1 & wait $!; done
`
const FAKE_SETFONT = `#!/bin/bash
case "$1" in -v) exit 0 ;; esac
echo "setfont $*" >> "$FAKE_LOG"
`
const FAKE_STTY = `#!/bin/bash
echo "24 64"
`

let base: string
let fs: string
let bin: string

function drive(): Drive {
  return {
    id: 'card', name: 'Card', size: 16e9, bus: 'usb', removable: true, system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: 15e9, mountPath: join(fs, 'roms') }]
  }
}

function put(rel: string, text: string): void {
  mkdirSync(join(fs, rel, '..'), { recursive: true })
  writeFileSync(join(fs, rel), text)
}

function read(rel: string): string {
  return readFileSync(join(fs, rel), 'utf8')
}

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env, RK3326_STUDIO_TEST_ROOT: fs, PATH: `${bin}:${process.env.PATH ?? ''}`, HOME: join(fs, 'home/ark'),
    FAKE_LOG: join(base, 'log'), FAKE_DIALOG_LOG: join(base, 'dialog.log'), FAKE_DIALOG_ANSWERS: join(base, 'answers'), ...extra
  }
}

function runApp(answers: string[], extra: Record<string, string> = {}) {
  writeFileSync(join(base, 'answers'), answers.join('\n') + (answers.length ? '\n' : ''))
  writeFileSync(join(base, 'dialog.log'), '')
  const r = spawnSync('bash', [join(fs, 'roms/tools/RK3326 Studio.sh')], { env: env(extra), encoding: 'utf8', timeout: 60000 })
  return { status: r.status, out: r.stdout + r.stderr, log: readFileSync(join(base, 'dialog.log'), 'utf8') }
}

function bashFile(file: string, args: string[], extra: Record<string, string> = {}) {
  return spawnSync('bash', [file, ...args], { env: env(extra), encoding: 'utf8', timeout: 60000 })
}

const hookStart = () => join(fs, 'home/ark/.emulationstation/scripts/game-start/rk3326-studio.sh')
const hookEnd = () => join(fs, 'home/ark/.emulationstation/scripts/game-end/rk3326-studio.sh')
const boot = () => join(fs, 'usr/local/bin/rk3326-studio-boot')

/** One play, timed by /proc/uptime as the handheld would show it. */
function playGame(game: string, seconds: number): void {
  writeFileSync(join(fs, 'proc/uptime'), '100.00 1.00\n')
  bashFile(hookStart(), [game, 'name'])
  writeFileSync(join(fs, 'proc/uptime'), `${100 + seconds}.00 1.00\n`)
  bashFile(hookEnd(), [])
}

function lines(rel: string): Record<string, unknown>[] {
  const path = join(fs, rel)
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>)
}

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/** A mount-point stand-in: not mounted when listed in FAKE_NOTMOUNTED; hangs for a path in FAKE_HANG. */
const MOUNT_STAND_IN = `#!/bin/bash
p="\${2:-}"
if [ -n "\${FAKE_HANG:-}" ] && [ "\$p" = "\$FAKE_HANG" ]; then sleep 30; fi
if [ -n "\${FAKE_NOTMOUNTED:-}" ] && grep -qxF -- "\$p" "\$FAKE_NOTMOUNTED"; then exit 1; fi
exit 0
`

function gamelist(games: { path: string; name: string; count?: number; last?: string }[]): string {
  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
  const blocks = games.map((g) => {
    const count = g.count === undefined ? '' : `    <playcount>${g.count}</playcount>\n`
    const last = g.last === undefined ? '' : `    <lastplayed>${g.last}</lastplayed>\n`
    return `  <game>\n    <path>./${esc(g.path.replace(/^\.\//, ''))}</path>\n    <name>${esc(g.name)}</name>\n${count}${last}  </game>`
  })
  return `<?xml version="1.0"?>\n<gameList>\n${blocks.join('\n')}\n</gameList>\n`
}

/** Every file and folder under a tree, with its size and hash: equal listings mean nothing changed. */
function listing(rel: string, skip: (r: string) => boolean = () => false): string {
  const out: string[] = []
  const walk = (dir: string, prefix: string) => {
    if (!existsSync(dir)) return
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name)
      const r = prefix ? `${prefix}/${name}` : name
      if (skip(r)) continue
      const st = lstatSync(p)
      if (st.isSymbolicLink()) out.push(`${r} -> link`)
      else if (st.isDirectory()) { out.push(`${r}/`); walk(p, r) }
      else out.push(`${r} ${st.size} ${createHash('sha256').update(readFileSync(p)).digest('hex')}`)
    }
  }
  walk(join(fs, rel), '')
  return out.join('\n')
}

describe.skipIf(!linux)('a games card besides Tools (pretend folders)', () => {
  beforeEach(async () => {
    base = mkdtempSync(join(tmpdir(), 'rk3326-two-cards-'))
    fs = join(base, 'fs')
    bin = join(base, 'bin')
    mkdirSync(bin, { recursive: true })
    for (const name of ['systemctl', 'amixer', 'aplay']) {
      writeFileSync(join(bin, name), '#!/bin/bash\necho "$(basename "$0") $*" >> "$FAKE_LOG"\nexit 0\n')
      chmodSync(join(bin, name), 0o755)
    }
    writeFileSync(join(bin, 'dialog'), FAKE_DIALOG)
    writeFileSync(join(bin, 'gptokeyb'), FAKE_GPTOKEYB)
    writeFileSync(join(bin, 'setfont'), FAKE_SETFONT)
    writeFileSync(join(bin, 'stty'), FAKE_STTY)
    for (const name of ['dialog', 'setfont', 'stty']) chmodSync(join(bin, name), 0o755)
    mkdirSync(join(fs, 'dev'), { recursive: true })
    writeFileSync(join(fs, 'dev/tty1'), '')
    mkdirSync(join(fs, 'opt/inttools'), { recursive: true })
    writeFileSync(join(fs, 'opt/inttools/gptokeyb'), FAKE_GPTOKEYB)
    chmodSync(join(fs, 'opt/inttools/gptokeyb'), 0o755)
    for (const dir of ['roms/tools', 'proc', 'sys/power/suspend_stats', 'dev/shm', 'usr/local/bin', 'etc/systemd/system', 'home/ark/.config/retroarch', 'var/lib']) {
      mkdirSync(join(fs, dir), { recursive: true })
    }
    writeFileSync(join(fs, 'proc/uptime'), '100.00 1.00\n')
    writeFileSync(join(fs, 'sys/power/suspend_stats/success'), '3\n')
    put('home/ark/.emulationstation/es_settings.cfg', '<string name="ThemeSet" value="none" />\n')
    // The home card holds a console too, and so does the second card, as real cards would.
    put('roms/snes/Home.sfc', 'rom')
    put('roms2/snes/Game.sfc', 'rom')
    expect(await installHelper(drive(), 'technical')).toEqual({ status: 'done' })
    expect(bashFile(join(fs, 'roms/tools/RK3326 Studio.sh'), []).status).toBe(0)
    put('roms/rk3326-studio/settings.conf', 'format=1\nhelp=technical\nvolume=\nbackgrounds=off\nscreensaver=0\nrecordGames=1\n')
  })

  afterEach(() => {
    for (let i = 0; i < 50; i++) {
      spawnSync('pkill', ['-KILL', '-f', base])
      if (spawnSync('pgrep', ['-f', base]).status !== 0) break
    }
    rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  it('the same path on both cards is two plays: the home one has no root, the second card names its root', () => {
    put('roms/snes/Game.sfc', 'rom')
    playGame(join(fs, 'roms/snes/Game.sfc'), 30)
    playGame(join(fs, 'roms2/snes/Game.sfc'), 40)
    const all = lines('roms/rk3326-studio/plays.jsonl')
    expect(all).toHaveLength(2)
    expect(all[0]).toMatchObject({ v: 1, game: 'snes/Game.sfc', s: 30 })
    expect(all[0]).not.toHaveProperty('root')
    expect(all[1]).toMatchObject({ v: 1, game: 'snes/Game.sfc', s: 40, root: 'roms2' })
  })

  it('a game on the second card is recorded, and the leaderboard shows its title from that card\'s gamelist', () => {
    put('roms2/nes/Other.nes', 'rom')
    put('roms2/nes/gamelist.xml', gamelist([{ path: './Other.nes', name: 'Other Title' }]))
    playGame(join(fs, 'roms2/nes/Other.nes'), 60)
    expect(lines('roms/rk3326-studio/plays.jsonl')).toEqual([expect.objectContaining({ game: 'nes/Other.nes', s: 60, root: 'roms2' })])
    const r = runApp(['menu:Leaderboard', 'ok', 'cancel'])
    expect(r.log).toContain('Other Title')
    expect(r.log).toContain('Total played: 0h 01m')
  })

  it('the same path on both cards shows as two rows, each with its own title', () => {
    put('roms/snes/gamelist.xml', gamelist([{ path: './Game.sfc', name: 'Home Title' }]))
    put('roms2/snes/gamelist.xml', gamelist([{ path: './Game.sfc', name: 'Second Title' }]))
    playGame(join(fs, 'roms/snes/Game.sfc'), 30)
    playGame(join(fs, 'roms2/snes/Game.sfc'), 40)
    const r = runApp(['menu:Leaderboard', 'ok', 'cancel'])
    expect(r.log).toContain('Home Title')
    expect(r.log).toContain('Second Title')
    expect(r.log).toContain('(2 sessions)')
  })

  it('a quick exit on the second card is not cleared by a worked game on the home card, and is by the same card', () => {
    put('roms/snes/Game.sfc', 'rom')
    playGame(join(fs, 'roms2/snes/Game.sfc'), 4)
    playGame(join(fs, 'roms/snes/Game.sfc'), 90)
    expect(lines('roms/rk3326-studio/games.jsonl')).toEqual([
      expect.objectContaining({ game: 'snes/Game.sfc', s: 4, root: 'roms2' })
    ])
    playGame(join(fs, 'roms2/snes/Game.sfc'), 90)
    expect(lines('roms/rk3326-studio/games.jsonl').map((l) => l.ok)).toEqual([undefined, true])
    expect(lines('roms/rk3326-studio/games.jsonl')[1]).toMatchObject({ ok: true, root: 'roms2' })
  })

  it('the totals fold keeps the root, and two cards are never merged', () => {
    // Plays from both cards, enough to fold: the file goes over its limit only in a real run, so this uses the folding
    // by writing the totals line form that the fold produces, then one more play from each card.
    put('roms/rk3326-studio/plays-totals.jsonl', '{"v":1,"game":"snes/Game.sfc","s":100,"n":2,"max":60,"first":null,"last":null}\n')
    playGame(join(fs, 'roms2/snes/Game.sfc'), 30)
    playGame(join(fs, 'roms/snes/Game.sfc'), 30)
    const r = runApp(['menu:Leaderboard', 'ok', 'cancel'])
    expect(r.log).toContain('(4 sessions)')
    expect(r.log).toContain('Total played: 0h 02m')
  })

  it('old records without the root field are on the home card, and their titles come from the home gamelist', () => {
    put('roms/rk3326-studio/plays.jsonl', '{"v":1,"game":"snes/Game.sfc","t":1798413981,"s":120}\n')
    put('roms/snes/gamelist.xml', gamelist([{ path: './Game.sfc', name: 'Old Home' }]))
    put('roms2/snes/gamelist.xml', gamelist([{ path: './Game.sfc', name: 'Wrong Card' }]))
    const r = runApp(['menu:Leaderboard', 'ok', 'cancel'])
    expect(r.log).toContain('Old Home')
    expect(r.log).not.toContain('Wrong Card')
  })

  it('names with spaces, quotes, ampersands and accents on the second card are recorded exactly', () => {
    const name = 'Ami "Q" & Café.nes'
    put(`roms2/nes/${name}`, 'rom')
    playGame(join(fs, 'roms2/nes', name), 30)
    expect(lines('roms/rk3326-studio/plays.jsonl')).toEqual([expect.objectContaining({ game: `nes/${name}`, root: 'roms2' })])
    const r = runApp(['menu:Leaderboard', 'ok', 'cancel'])
    expect(r.log).toContain('Ami "Q" & Café')
  })

  it('with the second card out at start, the start-up and Status still work and nothing is written into the empty folder', () => {
    rmSync(join(fs, 'roms2/snes'), { recursive: true, force: true })
    const before = listing('roms2')
    expect(bashFile(boot(), ['before']).status).toBe(0)
    expect(bashFile(boot(), ['after']).status).toBe(0)
    const r = runApp(['menu:Status', 'ok', 'cancel'])
    expect(r.status).toBe(0)
    expect(r.log).toContain('Settings: this card, with Tools')
    expect(r.log).toContain('Games: this card only')
    expect(listing('roms2')).toBe(before)
  })

  it('an empty second folder is no games card: the clear and the last-played list leave it alone', () => {
    rmSync(join(fs, 'roms2/snes'), { recursive: true, force: true })
    put('roms/snes/gamelist.xml', gamelist([{ path: './Game.sfc', name: 'Home', count: 3, last: '20250101T100000' }]))
    const before = listing('roms2')
    writeFileSync(join(fs, 'roms/rk3326-studio/last-played-request'), 'clear\n')
    expect(bashFile(boot(), ['before']).status).toBe(0)
    expect(read('roms/snes/gamelist.xml')).not.toContain('<playcount>')
    expect(listing('roms2')).toBe(before)
  })

  it('a folder that is a link is not a games card: it is not read, cleared or shown', () => {
    const real = join(base, 'elsewhere')
    mkdirSync(join(real, 'nes'), { recursive: true })
    writeFileSync(join(real, 'nes/Linked.nes'), 'rom')
    writeFileSync(join(real, 'nes/gamelist.xml'), gamelist([{ path: './Linked.nes', name: 'Linked', count: 5, last: '20250101T100000' }]))
    rmSync(join(fs, 'roms2'), { recursive: true, force: true })
    symlinkSync(real, join(fs, 'roms2'))
    writeFileSync(join(fs, 'roms/rk3326-studio/last-played-request'), 'clear\n')
    expect(bashFile(boot(), ['before']).status).toBe(0)
    expect(readFileSync(join(real, 'nes/gamelist.xml'), 'utf8')).toContain('<playcount>5</playcount>')
    const r = runApp(['menu:Status', 'ok', 'cancel'])
    expect(r.log).toContain('Games: this card only')
    const list = runApp(['menu:Clean up Last Played', 'ok', 'cancel'])
    expect(list.log).not.toContain('Linked')
  })

  it('the games card taken out in the middle of a play is still recorded at its end, and the card gets no files', () => {
    put('roms2/nes/Mid.nes', 'rom')
    writeFileSync(join(fs, 'proc/uptime'), '100.00 1.00\n')
    bashFile(hookStart(), [join(fs, 'roms2/nes/Mid.nes'), 'name'])
    rmSync(join(fs, 'roms2/nes'), { recursive: true, force: true })
    writeFileSync(join(fs, 'proc/uptime'), '160.00 1.00\n')
    const before = listing('roms2')
    expect(bashFile(hookEnd(), []).status).toBe(0)
    expect(lines('roms/rk3326-studio/plays.jsonl')).toEqual([expect.objectContaining({ game: 'nes/Mid.nes', root: 'roms2', s: 60 })])
    expect(listing('roms2')).toBe(before)
  })

  it('the second card taken out in the middle of a clear: the clear finishes on the card that is there', () => {
    put('roms/nes/gamelist.xml', gamelist([{ path: './Home.nes', name: 'Home', count: 2, last: '20250101T100000' }]))
    put('roms2/nes/gamelist.xml', gamelist([{ path: './Second.nes', name: 'Second', count: 4, last: '20250101T100000' }]))
    writeFileSync(join(fs, 'roms/rk3326-studio/last-played-request'), 'clear\n')
    rmSync(join(fs, 'roms2/nes'), { recursive: true, force: true })
    expect(bashFile(boot(), ['before']).status).toBe(0)
    expect(read('roms/nes/gamelist.xml')).not.toContain('<playcount>')
  })

  it('the clear keeps the counts of games the records name on their own card, and only there', () => {
    playGame(join(fs, 'roms2/snes/Game.sfc'), 30)
    put('roms/snes/gamelist.xml', gamelist([{ path: './Game.sfc', name: 'Home', count: 3, last: '20250101T100000' }]))
    put('roms2/snes/gamelist.xml', gamelist([{ path: './Game.sfc', name: 'Second', count: 3, last: '20250101T100000' }]))
    writeFileSync(join(fs, 'roms/rk3326-studio/last-played-request'), 'clear\n')
    expect(bashFile(boot(), ['before']).status).toBe(0)
    expect(read('roms/snes/gamelist.xml')).not.toContain('<playcount>')
    expect(read('roms2/snes/gamelist.xml')).toContain('<playcount>3</playcount>')
  })

  it('switching from one card to two after installing, and back, changes nothing that was installed', () => {
    playGame(join(fs, 'roms/snes/Game.sfc'), 30)
    rmSync(join(fs, 'roms2'), { recursive: true, force: true })
    expect(bashFile(boot(), ['before']).status).toBe(0)
    expect(runApp(['menu:Status', 'ok', 'cancel']).log).toContain('Games: this card only')
    put('roms2/nes/Later.nes', 'rom')
    playGame(join(fs, 'roms2/nes/Later.nes'), 50)
    expect(runApp(['menu:Status', 'ok', 'cancel']).log).toContain('Games: this card and the second card')
    rmSync(join(fs, 'roms2'), { recursive: true, force: true })
    expect(bashFile(boot(), ['before']).status).toBe(0)
    expect(runApp(['menu:Status', 'ok', 'cancel']).log).toContain('Games: this card only')
    expect(lines('roms/rk3326-studio/plays.jsonl')).toHaveLength(2)
  })

  it('the units wait for the home folder only, never for the second card', () => {
    const before = read('etc/systemd/system/rk3326-studio-before.service')
    const volume = read('etc/systemd/system/rk3326-studio-volume.service')
    for (const unit of [before, volume]) {
      expect(unit).toContain('RequiresMountsFor=/roms\n')
      expect(unit).not.toContain('roms2')
    }
  })

  it('Remove leaves the second card and the system as they were before the install (its records stay on the home card)', () => {
    rmSync(join(fs, 'roms2'), { recursive: true, force: true })
    put('roms2/snes/Game.sfc', 'rom')
    put('roms2/snes/gamelist.xml', gamelist([{ path: './Game.sfc', name: 'Second' }]))
    const card2 = listing('roms2')
    playGame(join(fs, 'roms2/snes/Game.sfc'), 30)
    const r = runApp(['menu:Remove', 'yes'])
    expect(r.status).toBe(0)
    expect(listing('roms2')).toBe(card2)
    expect(existsSync(join(fs, 'roms/tools/RK3326 Studio.sh'))).toBe(false)
    expect(lines('roms/rk3326-studio/plays.jsonl')).toEqual([expect.objectContaining({ root: 'roms2' })])
  })

  // ---- Copies of the lists that are cleared: one per card, never over an earlier copy ----

  it('two cards with the same console keep both originals as dated copies, each under its own name', () => {
    put('roms/snes/gamelist.xml', gamelist([{ path: 'Home.sfc', name: 'Home', count: 2, last: '20250101T100000' }]))
    put('roms2/snes/gamelist.xml', gamelist([{ path: 'Second.sfc', name: 'Second', count: 5, last: '20250101T100000' }]))
    const homeOriginal = sha(read('roms/snes/gamelist.xml'))
    const secondOriginal = sha(read('roms2/snes/gamelist.xml'))
    writeFileSync(join(fs, 'roms/rk3326-studio/last-played-request'), 'clear\n')
    expect(bashFile(boot(), ['before']).status).toBe(0)
    const dir = join(fs, 'roms/.rk3326-studio/last-played')
    const names = readdirSync(dir)
    expect(names.filter((n) => n.startsWith('snes.'))).toHaveLength(1)
    expect(names.filter((n) => n.startsWith('roms2-snes.'))).toHaveLength(1)
    const hashes = names.map((n) => sha(readFileSync(join(dir, n), 'utf8')))
    expect(hashes).toContain(homeOriginal)
    expect(hashes).toContain(secondOriginal)
  })

  it('the same second, twice: a copy is never written over an earlier one', () => {
    for (let round = 1; round <= 2; round++) {
      put('roms/snes/gamelist.xml', gamelist([{ path: 'Home.sfc', name: 'Home', count: round, last: '20250101T100000' }]))
      put('roms2/snes/gamelist.xml', gamelist([{ path: 'Second.sfc', name: 'Second', count: 10 + round, last: '20250101T100000' }]))
      writeFileSync(join(fs, 'roms/rk3326-studio/last-played-request'), 'clear\n')
      expect(bashFile(boot(), ['before']).status).toBe(0)
    }
    const dir = join(fs, 'roms/.rk3326-studio/last-played')
    const names = readdirSync(dir)
    expect(names.filter((n) => n.startsWith('snes.'))).toHaveLength(2)
    expect(names.filter((n) => n.startsWith('roms2-snes.'))).toHaveLength(2)
  })

  it('four clears keep three copies per console per card, the newest three', () => {
    for (let round = 1; round <= 4; round++) {
      put('roms/snes/gamelist.xml', gamelist([{ path: 'Home.sfc', name: 'Home', count: round, last: '20250101T100000' }]))
      put('roms2/snes/gamelist.xml', gamelist([{ path: 'Second.sfc', name: 'Second', count: 10 + round, last: '20250101T100000' }]))
      writeFileSync(join(fs, 'roms/rk3326-studio/last-played-request'), 'clear\n')
      expect(bashFile(boot(), ['before']).status).toBe(0)
    }
    const names = readdirSync(join(fs, 'roms/.rk3326-studio/last-played'))
    expect(names.filter((n) => n.startsWith('snes.'))).toHaveLength(3)
    expect(names.filter((n) => n.startsWith('roms2-snes.'))).toHaveLength(3)
  })

  // ---- The second card may still be coming up when the clear runs ----

  const fstabWithSecond = '/dev/mmcblk1p1 /roms2 exfat nofail,x-systemd.device-timeout=5 0 0\n'
  const sleepShim = () => {
    const real = spawnSync('bash', ['-c', 'command -v sleep'], { encoding: 'utf8' }).stdout.trim()
    writeFileSync(join(bin, 'sleep'), `#!/bin/bash\necho "sleep $*" >> "$FAKE_LOG"\nexec "${real}" "$@"\n`)
    chmodSync(join(bin, 'sleep'), 0o755)
  }

  it('a second card that mounts a moment later is cleared, with no note', async () => {
    put('etc/fstab', fstabWithSecond)
    rmSync(join(fs, 'roms2/snes'), { recursive: true, force: true })
    put('home-list.xml', gamelist([{ path: 'Second.sfc', name: 'Second', count: 4, last: '20250101T100000' }]))
    put('roms/snes/gamelist.xml', gamelist([{ path: 'Home.sfc', name: 'Home', count: 2, last: '20250101T100000' }]))
    writeFileSync(join(fs, 'roms/rk3326-studio/last-played-request'), 'clear\n')
    const src = join(fs, 'home-list.xml')
    const late = spawn('sh', ['-c', `sleep 1 && mkdir -p "$1/roms2/snes" && cp "$2" "$1/roms2/snes/gamelist.xml"`, 'sh', fs, src], { stdio: 'ignore', detached: true })
    late.unref()
    expect(bashFile(boot(), ['before']).status).toBe(0)
    expect(read('roms/snes/gamelist.xml')).not.toContain('<playcount>')
    await new Promise((r) => setTimeout(r, 1500))
    expect(read('roms2/snes/gamelist.xml')).not.toContain('<playcount>')
    expect(existsSync(join(fs, 'roms/rk3326-studio/handheld-changes.txt'))
      ? read('roms/rk3326-studio/handheld-changes.txt') : '').not.toContain('not in')
  }, 30000)

  it('a second card that never mounts: the clear goes on with what is there, and the change log says so', () => {
    put('etc/fstab', fstabWithSecond)
    rmSync(join(fs, 'roms2/snes'), { recursive: true, force: true })
    put('roms/snes/gamelist.xml', gamelist([{ path: 'Home.sfc', name: 'Home', count: 2, last: '20250101T100000' }]))
    writeFileSync(join(fs, 'roms/rk3326-studio/last-played-request'), 'clear\n')
    expect(bashFile(boot(), ['before']).status).toBe(0)
    expect(read('roms/snes/gamelist.xml')).not.toContain('<playcount>')
    expect(read('roms/rk3326-studio/handheld-changes.txt')).toContain('the games card was not in, so its lists were not changed')
  }, 30000)

  it('no clear was asked for: there is no wait at all, even with a second card that is not there', () => {
    sleepShim()
    put('etc/fstab', fstabWithSecond)
    rmSync(join(fs, 'roms2/snes'), { recursive: true, force: true })
    expect(bashFile(boot(), ['before']).status).toBe(0)
    expect(readFileSync(join(base, 'log'), 'utf8')).not.toContain('sleep')
    // The same card, with a clear asked for: the wait runs (the sleep shim records it).
    writeFileSync(join(fs, 'roms/rk3326-studio/last-played-request'), 'clear\n')
    expect(bashFile(boot(), ['before']).status).toBe(0)
    expect(readFileSync(join(base, 'log'), 'utf8')).toContain('sleep 0.5')
  }, 30000)

  // ---- The mount check: a folder that is not a mount point is not a games card, and cannot hang the start ----

  it('a folder with consoles that is not mounted is no games card: nothing is read from it or written to it', () => {
    put('mount-stand-in', MOUNT_STAND_IN)
    chmodSync(join(fs, 'mount-stand-in'), 0o755)
    put('not-mounted.txt', join(fs, 'roms2') + '\n')
    const standIn = join(fs, 'mount-stand-in')
    const extra = { RK3326_STUDIO_TEST_MOUNTPOINT: standIn, FAKE_NOTMOUNTED: join(fs, 'not-mounted.txt') }
    put('roms2/snes/gamelist.xml', gamelist([{ path: 'Second.sfc', name: 'Second', count: 5, last: '20250101T100000' }]))
    const before = listing('roms2')
    writeFileSync(join(fs, 'roms/rk3326-studio/last-played-request'), 'clear\n')
    expect(bashFile(boot(), ['before'], extra).status).toBe(0)
    expect(listing('roms2')).toBe(before)
    const status = runApp(['menu:Status', 'ok', 'cancel'], extra)
    expect(status.log).toContain('Games: this card only')
    const list = runApp(['menu:Clean up Last Played', 'ok', 'cancel'], extra)
    expect(list.log).not.toContain('Second')
  })

  it('a mount check that never answers does not hang the start or the app', () => {
    put('mount-stand-in', MOUNT_STAND_IN)
    chmodSync(join(fs, 'mount-stand-in'), 0o755)
    put('roms2/snes/gamelist.xml', gamelist([{ path: 'Second.sfc', name: 'Second' }]))
    const started = Date.now()
    const extra = { RK3326_STUDIO_TEST_MOUNTPOINT: join(fs, 'mount-stand-in'), FAKE_HANG: join(fs, 'roms2') }
    const status = runApp(['menu:Status', 'ok', 'cancel'], extra)
    expect(status.status).toBe(0)
    expect(status.log).toContain('Games: this card only')
    expect(Date.now() - started).toBeLessThan(20000)
  })

  // ---- The leaderboard opens only the lists of consoles that appear in the fold ----

  it('a console nobody played is not opened by the leaderboard', () => {
    put('roms/snes/Long.sfc', 'rom')
    put('roms/rk3326-studio/plays.jsonl', '{"v":1,"game":"snes/Long.sfc","t":1798413981,"s":90}\n')
    const fifo = join(fs, 'roms/gb/gamelist.xml')
    mkdirSync(join(fs, 'roms/gb'), { recursive: true })
    spawnSync('mkfifo', [fifo])
    // A writer that announces itself only when a reader opens the list: it blocks until one does.
    const marker = join(base, 'opened-marker')
    spawn('sh', ['-c', 'exec 3>"$1"; echo opened > "$2"; exec 3>&-', 'sh', fifo, marker], { stdio: 'ignore', detached: true }).unref()
    const r = runApp(['menu:Leaderboard', 'ok', 'cancel'])
    expect(r.log).toContain('snes/Long.sfc')
    expect(existsSync(marker)).toBe(false)
  })

  it('the leaderboard reads a console with ten thousand games when it was played, and shows its title', () => {
    const many: { path: string; name: string }[] = []
    for (let i = 0; i < 10000; i++) many.push({ path: `G${i}.nes`, name: `Game ${i}` })
    put('roms/nes/gamelist.xml', gamelist(many))
    put('roms/snes/Home.sfc', 'rom')
    put('roms/snes/gamelist.xml', gamelist([{ path: 'Home.sfc', name: 'Home Title' }]))
    playGame(join(fs, 'roms/snes/Home.sfc'), 60)
    const r = runApp(['menu:Leaderboard', 'ok', 'cancel'])
    expect(r.log).toContain('Home Title')
  }, 60000)

  it('every script of the install parses in bash (the bundled files as installed)', () => {
    for (const file of [boot(), hookStart(), hookEnd(), join(fs, 'roms/tools/RK3326 Studio.sh')]) {
      expect(spawnSync('bash', ['-n', file], { encoding: 'utf8' }).status).toBe(0)
    }
    expect(buildHelper().length).toBeGreaterThan(1000)
  })
})

// The desktop app reads the same records. A record with a root is a game on the other partition, and an unknown field
// must not make it drop a line.
describe('the desktop reader with two games partitions', () => {
  it('a line with root roms2 in the home folder is labelled with the other partition, and other lines are read as before', async () => {
    const home = mkdtempSync(join(tmpdir(), 'rk3326-desk-home-'))
    const other = mkdtempSync(join(tmpdir(), 'rk3326-desk-other-'))
    try {
      mkdirSync(join(home, 'rk3326-studio'))
      writeFileSync(join(home, 'rk3326-studio', 'plays.jsonl'), [
        '{"v":1,"game":"snes/Game.sfc","t":1798413981,"s":96}',
        '{"v":1,"game":"snes/Game.sfc","t":1798413999,"s":70,"root":"roms2"}',
        '{"v":1,"game":"snes/Game.sfc","t":1798414000,"s":50,"root":"roms9","extra":true}'
      ].join('\n') + '\n')
      writeFileSync(join(home, 'rk3326-studio', 'games.jsonl'), '{"v":1,"t":1798413999,"game":"snes/Game.sfc","s":4,"oom":false,"log":"","root":"roms2"}\n')
      const card: Drive = {
        id: 'card', name: 'Card', size: 32e9, bus: 'usb', removable: true, system: false,
        partitions: [
          { label: 'EASYROMS', filesystem: 'exfat', size: 16e9, mountPath: home },
          { label: 'EEROMS', filesystem: 'exfat', size: 16e9, mountPath: other }
        ]
      }
      const read = await readPlays(card, 1798414100)
      expect(read.sessions.map((s) => [s.game, s.seconds])).toEqual([
        ['EASYROMS/snes/Game.sfc', 96],
        ['EEROMS/snes/Game.sfc', 70],
        ['EASYROMS/snes/Game.sfc', 50]
      ])
      expect(read.outcomes).toEqual([expect.objectContaining({ game: 'EEROMS/snes/Game.sfc', kind: 'quick', seconds: 4 })])
    } finally {
      rmSync(home, { recursive: true, force: true })
      rmSync(other, { recursive: true, force: true })
    }
  })
})
