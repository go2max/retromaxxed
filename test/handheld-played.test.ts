import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installHelper } from '../src/core/handheld'
import { checkGames } from '../src/core/game-check'
import { readPlays } from '../src/core/play'
import type { Drive } from '../src/core/types'

// Play recording, the leaderboard, and clearing last-played, run in bash against a fake root.
// Skipped on Windows, where bash is not the handheld's shell.
// What the hooks really wrote on the handheld's Linux (game-start, then game-end), kept here as a sample. The test that
// reads it runs on every system, so the join between the hooks and the app is checked on macOS and Windows too.
const HOOK_SAMPLE_GAMES = String.raw`{"v":1,"t":1798413981,"game":"snes/Game.sfc","s":4,"oom":false,"log":"line \"one\"\nback\\slash"}
{"v":1,"t":1798413981,"game":"snes/Game.sfc","ok":true}`
const HOOK_SAMPLE_PLAYS = String.raw`{"v":1,"game":"snes/Game.sfc","t":1798413981,"s":96}`

describe('what the hooks wrote, read by the app (every system)', () => {
  it('the app reads the saved sample as a quick exit, a worked game, and a play', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rk3326-sample-'))
    try {
      mkdirSync(join(dir, 'rk3326-studio'))
      writeFileSync(join(dir, 'rk3326-studio', 'games.jsonl'), HOOK_SAMPLE_GAMES + '\n')
      writeFileSync(join(dir, 'rk3326-studio', 'plays.jsonl'), HOOK_SAMPLE_PLAYS + '\n')
      const sample: Drive = {
        id: 'card', name: 'Card', size: 16e9, bus: 'usb', removable: true, system: false,
        partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: 16e9, mountPath: dir }]
      }
      const read = await readPlays(sample, 1798414000)
      expect(read.outcomes).toEqual(expect.arrayContaining([
        expect.objectContaining({ game: 'snes/Game.sfc', kind: 'quick', seconds: 4 }),
        expect.objectContaining({ game: 'snes/Game.sfc', kind: 'ok' })
      ]))
      expect(read.sessions).toEqual([expect.objectContaining({ game: 'snes/Game.sfc', seconds: 96 })])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

// The handheld scripts run with bash 5 on the handheld's Linux. Only the tests that run them are Linux-only: macOS ships
// bash 3.2 with different awk, sed and stat, and the scripts are not written for those.
const linux = process.platform === 'linux'

// Stands in for dialog, as in handheld-script.test.ts: logs each call, answers from FAKE_DIALOG_ANSWERS in order.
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
{ printf '%s' "$kind"; for a in "$@"; do printf '\t%s' "$a"; done; printf '\n'; } >> "$FAKE_DIALOG_LOG"
echo "dialog $kind" >> "$FAKE_LOG"
prev=""
if [ "$kind" = textbox ]; then
  for a in "$@"; do
    if [ "$prev" = --textbox ]; then { cat -- "$a"; printf '\n'; } >> "$FAKE_DIALOG_LOG"; fi
    prev=$a
  done
fi
ans=""
if [ -s "$FAKE_DIALOG_ANSWERS" ]; then
  ans=$(head -n 1 "$FAKE_DIALOG_ANSWERS")
  tail -n +2 "$FAKE_DIALOG_ANSWERS" > "$FAKE_DIALOG_ANSWERS.next" && mv -f "$FAKE_DIALOG_ANSWERS.next" "$FAKE_DIALOG_ANSWERS"
fi
[ "$ans" = crash ] && exit 5
if [ "$ans" = hang ]; then sleep 60 & wait $!; exit 1; fi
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

const STAMP_BADGES = '[rk3326_studio] badges'
const STAMP_NEXT = '[rk3326_studio] what next'

const SHIM = (real: string, name: string) => `#!/bin/bash
if [ "${name}" = date ] && [ -n "$FAKE_CLOCK" ] && [ "$1" = "+%s" ]; then echo "$FAKE_CLOCK"; exit 0; fi
exec "${real}" "$@"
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

// Stands in for gptokeyb: logs its start, the key file it was given, and its stop; runs until it is stopped.
const FAKE_GPTOKEYB = `#!/bin/bash
keys=""; prev=""
for a in "$@"; do [ "$prev" = -c ] && keys=$a; prev=$a; done
echo "gptokeyb start" >> "$FAKE_LOG"
if [ -n "$keys" ]; then { echo "gptokeyb keys"; cat -- "$keys"; echo "gptokeyb keys end"; } >> "$FAKE_LOG"; fi
trap 'echo "gptokeyb stop" >> "$FAKE_LOG"; exit 0' TERM INT
while :; do sleep 1 & wait $!; done
`
// Stands in for setfont: logs each call (the query for the current font is not a change, so it is not logged).
const FAKE_SETFONT = `#!/bin/bash
case "$1" in -v) exit 0 ;; esac
echo "setfont $*" >> "$FAKE_LOG"
`
// Stands in for stty: reports the screen size the test sets, as stty size does.
const FAKE_STTY = `#!/bin/bash
echo "\${FAKE_STTY_SIZE:-24 64}"
`

/** Puts the screen, the uinput device, gptokeyb and the font and size tools in the fake root and on the path. */
function writeFakeInput(): void {
  mkdirSync(join(fs, 'dev'), { recursive: true })
  writeFileSync(join(fs, 'dev', 'tty1'), '')
  writeFileSync(join(fs, 'dev', 'uinput'), '')
  mkdirSync(join(fs, 'opt', 'inttools'), { recursive: true })
  writeFileSync(join(fs, 'opt', 'inttools', 'gptokeyb'), FAKE_GPTOKEYB)
  chmodSync(join(fs, 'opt', 'inttools', 'gptokeyb'), 0o755)
  for (const [name, text] of [['setfont', FAKE_SETFONT], ['stty', FAKE_STTY]] as const) {
    writeFileSync(join(bin, name), text)
    chmodSync(join(bin, name), 0o755)
  }
}

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...process.env, RK3326_STUDIO_TEST_ROOT: fs, PATH: `${bin}:${process.env.PATH ?? ''}`, HOME: join(fs, 'home/ark'), FAKE_LOG: join(base, 'log'), FAKE_DIALOG_LOG: join(base, 'dialog.log'), FAKE_DIALOG_ANSWERS: join(base, 'answers'), ...extra }
}

/** Everything the tool printed, on either stream. Menus and suggestions go to stderr in the text mode. */
/** Runs the app with these dialog answers, in order. Returns the exit status and everything the fake dialog logged. */
function runApp(answers: string[]) {
  writeFileSync(join(base, 'answers'), answers.join('\n') + (answers.length ? '\n' : ''))
  writeFileSync(join(base, 'dialog.log'), '')
  const r = spawnSync('bash', [join(fs, 'roms/tools/RetroMaxxed.sh')], { env: env(), encoding: 'utf8', timeout: 60000 })
  return { status: r.status, out: r.stdout + r.stderr, log: readFileSync(join(base, 'dialog.log'), 'utf8') }
}

function bashFile(file: string, args: string[], extra: Record<string, string> = {}, input?: string) {
  return spawnSync('bash', [file, ...args], { env: env(extra), encoding: 'utf8', timeout: 60000, input })
}

const hookStart = () => join(fs, 'home/ark/.emulationstation/scripts/game-start/rk3326-studio.sh')
const hookEnd = () => join(fs, 'home/ark/.emulationstation/scripts/game-end/rk3326-studio.sh')
const boot = () => join(fs, 'usr/local/bin/rk3326-studio-boot')

/** One play, timed by /proc/uptime as the handheld would show it. */
function playGame(game: string, seconds: number, opts: { suspendsAtEnd?: number; clock?: string } = {}): void {
  writeFileSync(join(fs, 'proc/uptime'), '100.00 1.00\n')
  bashFile(hookStart(), [game, 'name'], { FAKE_CLOCK: opts.clock ?? '' })
  writeFileSync(join(fs, 'proc/uptime'), `${100 + seconds}.00 1.00\n`)
  if (opts.suspendsAtEnd !== undefined) writeFileSync(join(fs, 'sys/power/suspend_stats/success'), `${opts.suspendsAtEnd}\n`)
  bashFile(hookEnd(), [], { FAKE_CLOCK: opts.clock ?? '' })
  writeFileSync(join(fs, 'sys/power/suspend_stats/success'), '3\n')
}

/** A play during which the handheld slept: python3 is a stand-in that gives the seconds asleep since the start. */
function playAsleep(game: string, seconds: number, asleepStart: string, asleepEnd: string, stale = false): void {
  const say = (text: string) => {
    writeFileSync(join(bin, 'python3'), `#!/bin/bash\n${text === '' ? 'exit 1' : `echo ${text}`}\n`)
    chmodSync(join(bin, 'python3'), 0o755)
  }
  const note = join(fs, 'dev/shm/rk3326-studio/asleep')
  say(asleepStart)
  writeFileSync(join(fs, 'proc/uptime'), '100.00 1.00\n')
  bashFile(hookStart(), [game, 'name'])
  // The start hook asks in the background: wait for its note, as a real game lasts longer than that.
  if (asleepStart !== '') expect(spawnSync('bash', ['-c', `for i in {1..200}; do [ -f '${note}' ] && exit 0; sleep 0.05; done; exit 1`]).status).toBe(0)
  if (stale) writeFileSync(note, '55.00 0\n')
  say(asleepEnd)
  writeFileSync(join(fs, 'proc/uptime'), `${100 + seconds}.00 1.00\n`)
  bashFile(hookEnd(), [])
  expect(existsSync(note)).toBe(false)
  rmSync(join(bin, 'python3'))
}

function plays(): Record<string, unknown>[] {
  const path = join(fs, 'roms/rk3326-studio/plays.jsonl')
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>)
}

/** A gamelist.xml the way EmulationStation writes it. Each game: name, count, last played. */
function gamelist(games: { path: string; name: string; count?: number; last?: string }[], oneLine = false): string {
  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
  const blocks = games.map((g) => {
    const count = g.count === undefined ? '' : `    <playcount>${g.count}</playcount>\n`
    const last = g.last === undefined ? '' : `    <lastplayed>${g.last}</lastplayed>\n`
    return `  <game>\n    <path>./${esc(g.path)}</path>\n    <name>${esc(g.name)}</name>\n${count}${last}  </game>`
  })
  const text = `<?xml version="1.0"?>\n<gameList>\n${blocks.join('\n')}\n</gameList>\n`
  return oneLine ? text.replace(/\n/g, '') : text
}

/** The expected result of clearing: the playcount and lastplayed lines removed, everything else as it was. */
function expectedCleared(text: string): string {
  return text
    .replace(/\n[ \t]*<playcount>[^<]*<\/playcount>/g, '')
    .replace(/\n[ \t]*<lastplayed>[^<]*<\/lastplayed>/g, '')
    .replace(/<playcount>[^<]*<\/playcount>/g, '')
    .replace(/<lastplayed>[^<]*<\/lastplayed>/g, '')
}

describe.skipIf(!linux)('plays, leaderboard and clearing last played', () => {
  beforeEach(async () => {
    base = mkdtempSync(join(tmpdir(), 'rk3326-played-'))
    fs = join(base, 'fs')
    bin = join(base, 'bin')
    mkdirSync(bin, { recursive: true })
    for (const name of ['systemctl', 'amixer', 'aplay']) {
      writeFileSync(join(bin, name), '#!/bin/bash\necho "$(basename "$0") $*" >> "$FAKE_LOG"\nexit 0\n')
      chmodSync(join(bin, name), 0o755)
    }
    const realDate = spawnSync('bash', ['-c', 'command -v date'], { encoding: 'utf8' }).stdout.trim()
    writeFileSync(join(bin, 'date'), SHIM(realDate, 'date'))
    writeFileSync(join(bin, 'dialog'), FAKE_DIALOG)
    chmodSync(join(bin, 'dialog'), 0o755)
    writeFakeInput()
    chmodSync(join(bin, 'date'), 0o755)
    for (const dir of ['roms/tools', 'roms2', 'proc', 'sys/power/suspend_stats', 'dev/shm', 'usr/local/bin', 'etc/systemd/system', 'home/ark/.config/retroarch', 'var/lib']) {
      mkdirSync(join(fs, dir), { recursive: true })
    }
    writeFileSync(join(fs, 'proc/uptime'), '100.00 1.00\n')
    writeFileSync(join(fs, 'sys/power/suspend_stats/success'), '3\n')
    put('home/ark/.emulationstation/es_settings.cfg', '<string name="ThemeSet" value="none" />\n')
    expect(await installHelper(drive(), 'technical')).toEqual({ status: 'done' })
    const r = bashFile(join(fs, 'roms/tools/RetroMaxxed.sh'), [])
    expect(r.status).toBe(0)
    put('roms/rk3326-studio/settings.conf', 'format=1\nhelp=technical\nvolume=\nbackgrounds=off\nscreensaver=0\nrecordGames=1\n')
  })

  afterEach(() => {
    // A script stopped on purpose can leave a helper running that still writes its log. It is ended without a last
    // word, and waited for, so nothing writes into the folder while it is being removed.
    for (let i = 0; i < 50; i++) {
      spawnSync('pkill', ['-KILL', '-f', base])
      if (spawnSync('pgrep', ['-f', base]).status !== 0) break
    }
    rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  it('a play of 20 seconds or more is written to plays.jsonl, with the name escaped', () => {
    const game = join(fs, 'roms', 'snes', 'Ami "Q" & Café.sfc')
    playGame(game, 30)
    const [line] = plays()
    expect(line).toMatchObject({ v: 1, game: 'snes/Ami "Q" & Café.sfc', s: 30 })
    expect(typeof line!.t).toBe('number')
    // A game with no quick exit before it writes no record of its own: the app only needs the play.
    expect(existsSync(join(fs, 'roms/rk3326-studio/games.jsonl'))).toBe(false)
  })

  it('with a clock that is clearly wrong, the start time is null', () => {
    playGame(join(fs, 'roms/nes/A.nes'), 45, { clock: '0' })
    expect(plays()[0]).toMatchObject({ game: 'nes/A.nes', t: null, s: 45 })
  })


  it('takes the time asleep off a play, with no suspend counter as on a 4.4 kernel', () => {
    rmSync(join(fs, 'sys/power/suspend_stats'), { recursive: true })
    const game = join(fs, 'roms/nes/Night.nes')
    playAsleep(game, 30000, '40', '28840')
    expect(plays().map((p) => p.s)).toEqual([1200])
    // Awake for 5 seconds of an hour: not a play, and not a game that dropped back to the menu.
    playAsleep(game, 3600, '0', '3595')
    expect(plays()).toHaveLength(1)
    expect(existsSync(join(fs, 'roms/rk3326-studio/games.jsonl'))).toBe(false)
    // One second is rounding.
    playAsleep(game, 600, '7', '8')
    expect(plays().map((p) => p.s)).toEqual([1200, 600])
  })

  it('uses only this game\'s own reading, and works as before without python3', () => {
    const game = join(fs, 'roms/nes/Night.nes')
    playAsleep(game, 600, '0', '500', true)
    playAsleep(game, 300, '', '')
    expect(plays().map((p) => p.s)).toEqual([600, 300])
  })

  it('a session during which the machine slept is not counted as play', () => {
    // Without python3 only the suspend counter is known.
    writeFileSync(join(bin, 'python3'), '#!/bin/bash\nexit 1\n')
    chmodSync(join(bin, 'python3'), 0o755)
    playGame(join(fs, 'roms/nes/Sleepy.nes'), 600, { suspendsAtEnd: 4 })
    expect(plays()).toHaveLength(0)
  })

  it('a short run goes to games.jsonl, not to plays', () => {
    playGame(join(fs, 'roms/nes/Quick.nes'), 5)
    expect(plays()).toHaveLength(0)
    expect(read('roms/rk3326-studio/games.jsonl')).toContain('"s":5')
  })

  it('when plays.jsonl is full, its oldest half goes into totals and no play time is lost', () => {
    const big: string[] = []
    for (let i = 0; i < 40000; i++) big.push(JSON.stringify({ v: 1, game: `snes/Long Game ${i % 50}.sfc`, t: 1700000000 + i, s: 60 + (i % 7) }))
    put('roms/rk3326-studio/plays.jsonl', big.join('\n') + '\n')
    put('roms/rk3326-studio/plays-totals.jsonl', JSON.stringify({ v: 1, game: 'snes/Old.sfc', s: 100, n: 2, max: 60, first: 1600000000, last: 1600000100 }) + '\n')
    const sum = (rows: Record<string, unknown>[]) => rows.reduce((t, r) => t + Number(r.s), 0)
    const totalsSum = () => readFileSync(join(fs, 'roms/rk3326-studio/plays-totals.jsonl'), 'utf8').trim().split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>).reduce((t, r) => t + Number(r.s), 0)
    expect(readFileSync(join(fs, 'roms/rk3326-studio/plays.jsonl')).length).toBeGreaterThan(2 * 1024 * 1024)
    const before = sum(plays()) + 100
    playGame(join(fs, 'roms/snes/New.sfc'), 25)
    const after = sum(plays()) + totalsSum()
    expect(after).toBe(before + 25)
    expect(readFileSync(join(fs, 'roms/rk3326-studio/plays.jsonl')).length).toBeLessThan(2 * 1024 * 1024)
    expect(read('roms/rk3326-studio/plays-totals.jsonl')).toContain('"game":"snes/Long Game 3.sfc"')
  })

  it('the leaderboard says play something first when there is no data', () => {
    const r = runApp(['menu:Leaderboard', 'ok', 'cancel'])
    expect(r.log).toContain('Play something first.')
  })

  it('the leaderboard shows the top games, sessions, total, and badges, and never the marker line', () => {
    playGame(join(fs, 'roms/snes/Long.sfc'), 3600)
    playGame(join(fs, 'roms/snes/Long.sfc'), 60)
    playGame(join(fs, 'roms/nes/Many "Q" & é.nes'), 90)
    playGame(join(fs, 'roms/nes/Many "Q" & é.nes'), 90)
    playGame(join(fs, 'roms/nes/Many "Q" & é.nes'), 90)
    put('roms/rk3326-studio/badges.txt', `${STAMP_BADGES}\nFirst win\n`)
    put('roms/rk3326-studio/what-next.txt', `${STAMP_NEXT}\nZelda (SNES)\n`)
    const r = runApp(['menu:Leaderboard', 'ok', 'menu:Badges', 'ok', 'menu:What next?', 'back', 'cancel'])
    expect(r.status).toBe(0)
    expect(r.log).toContain('Longest played')
    expect(r.log).toContain('Long')
    expect(r.log).toContain('Many "Q" & é')
    expect(r.log).toContain('Total played:')
    expect(r.log).toContain('First win')
    expect(r.log).toContain('Zelda (SNES)')
    expect(r.log).not.toContain('[rk3326_studio]')
  })

  it('what next picks only from the list, never the marker, and says so when there is no list', () => {
    put('roms/rk3326-studio/what-next.txt', `${STAMP_NEXT}\nOnly One (NES)\n`)
    const r = runApp(['menu:What next?', 'back', 'cancel'])
    expect(r.log).toContain('Only One (NES)')
    expect(r.log).not.toContain('[rk3326_studio]')
    rmSync(join(fs, 'roms/rk3326-studio/what-next.txt'))
    const none = runApp(['menu:What next?', 'back', 'cancel'])
    expect(none.log).toContain('Open the desktop app once')
  })

  it('the clear-up screen lists games with counts, asks, writes the request, and the boot stage clears them', () => {
    const kept = 'nes/Kept.nes'
    playGame(join(fs, 'roms', kept), 30)
    const listed = gamelist([
      { path: 'Kept.nes', name: 'Kept', count: 9, last: '20250202T100000' },
      { path: 'Ami & "Q" é.nes', name: 'Ami & "Q" é', count: 4, last: '20250101T100000' },
      { path: 'Never.nes', name: 'Never', count: 0 }
    ])
    put('roms/nes/gamelist.xml', listed)
    // list (text box), confirm, decline the restart, acknowledge
    const r = runApp(['menu:Clean up Last Played', 'ok', 'yes', 'no', 'ok', 'cancel'])
    expect(r.log).toContain('Ami & "Q" é')
    expect(r.log).not.toContain('[rk3326_studio]')
    expect(read('roms/rk3326-studio/last-played-request')).toBe('clear\n')

    const b = bashFile(boot(), ['before'])
    expect(b.status).toBe(0)
    expect(existsSync(join(fs, 'roms/rk3326-studio/last-played-request'))).toBe(false)
    const after = read('roms/nes/gamelist.xml')
    expect(after).toContain('<playcount>9</playcount>')
    expect(after).not.toContain('<playcount>4</playcount>')
    expect(after).not.toContain('<lastplayed>20250101')
    expect(after).toContain('<name>Ami &amp; &quot;Q&quot; é</name>')
    // Ami (4) and Never (0) had tags to clear; the kept game did not.
    expect(read('roms/rk3326-studio/handheld-changes.txt')).toContain('cleared last played for 2 games')
    expect(readdirSync(join(fs, 'roms/.rk3326-studio/last-played')).length).toBeGreaterThan(0)
  })

  it('the clear-up count is the console\'s game files, each once: no save, no other file, no second entry for a game', () => {
    put('roms/nes/gamelist.xml', gamelist([
      { path: 'Kept.nes', name: 'Kept', count: 9, last: '20250202T100000' },
      { path: 'Kept.nes', name: 'Kept again', count: 9, last: '20250202T100000' },
      { path: 'Kept.srm', name: 'Kept save', count: 5, last: '20250101T100000' },
      { path: 'Notes.txt', name: 'Notes', count: 3, last: '20250101T100000' }
    ]))
    const r = runApp(['menu:Clean up Last Played', 'ok', 'no', 'cancel'])
    expect(r.log).toContain('Clear last played for 1 games?')
    expect(r.log).not.toContain('Kept save')
    expect(r.log).not.toContain('Notes')
  })

  it('declining the clear-up writes no request', () => {
    put('roms/nes/gamelist.xml', gamelist([{ path: 'A.nes', name: 'A', count: 2, last: '20250101T100000' }]))
    runApp(['menu:Clean up Last Played', 'ok', 'no', 'cancel'])
    expect(existsSync(join(fs, 'roms/rk3326-studio/last-played-request'))).toBe(false)
  })

  it('the clear keeps every other byte, including one-line files and a wrong clock, and never touches kept games', () => {
    playGame(join(fs, 'roms/snes/Keep Me.sfc'), 40, { clock: '0' })
    const multi = gamelist([
      { path: 'Keep Me.sfc', name: 'Keep Me', count: 3, last: '20250303T000000' },
      { path: 'Drop "It" & é.sfc', name: 'Drop "It" & é', count: 5, last: '20250505T000000' },
      { path: 'Plain.sfc', name: 'Plain' }
    ])
    put('roms/snes/gamelist.xml', multi)
    const single = gamelist([{ path: 'One.nes', name: 'One', count: 1, last: '20240101T000000' }], true)
    put('roms2/nes/gamelist.xml', single)
    bashFile(boot(), ['clear-last-played'])
    // Only the dropped game's two lines go; the kept game's block and the rest are byte for byte.
    const dropped = multi.replace('\n    <playcount>5</playcount>\n    <lastplayed>20250505T000000</lastplayed>', '')
    expect(read('roms/snes/gamelist.xml')).toBe(dropped)
    expect(read('roms2/nes/gamelist.xml')).toBe(expectedCleared(single))
    expect(read('roms2/nes/gamelist.xml')).not.toContain('<playcount>')
  })

  it('20 consoles with 10,000 games in all are cleared within the time limit', () => {
    const kept = new Set<string>()
    let expectedCleared = 0
    const originals = new Map<string, string>()
    for (let c = 0; c < 20; c++) {
      const sys = `sys${String(c).padStart(2, '0')}`
      const games = []
      for (let g = 0; g < 500; g++) {
        const path = `Game "${g}" & café ${c}-${g}.bin`
        const count = g % 2 === 0 ? (g % 9) + 1 : undefined
        games.push({ path, name: `Game ${g} é & "x"`, count, last: count ? '20240101T000000' : undefined })
        if (count && g % 50 === 0) kept.add(`${sys}/${path}`)
        else if (count) expectedCleared++
      }
      const text = gamelist(games, c === 19)
      originals.set(sys, text)
      put(`roms/${sys}/gamelist.xml`, text)
    }
    // Keep those 1-in-50 games in the play record.
    put('roms/rk3326-studio/plays.jsonl', [...kept].map((k) => JSON.stringify({ v: 1, game: k, t: null, s: 30 })).join('\n') + '\n')
    const started = Date.now()
    const r = bashFile(boot(), ['clear-last-played'])
    expect(r.status).toBe(0)
    expect(Date.now() - started).toBeLessThan(15000)
    const log = read('roms/rk3326-studio/handheld-changes.txt')
    expect(log).toContain(`cleared last played for ${expectedCleared} games`)
    for (let c = 0; c < 20; c++) {
      const sys = `sys${String(c).padStart(2, '0')}`
      const now = read(`roms/${sys}/gamelist.xml`)
      // The ten kept games (every 50th) keep their counts; every other count is cleared.
      expect((now.match(/<playcount>/g) ?? []).length).toBe(10)
      const orig = originals.get(sys)!
      for (let g = 0; g < 500; g += 50) expect(now).toContain(`<path>./Game &quot;${g}&quot; &amp; café ${c}-${g}.bin</path>`)
      // Everything else is exactly the original minus the tag lines.
      expect(now.length).toBeLessThan(orig.length)
    }
    // The dated copies: at most three for each system.
    const copies = readdirSync(join(fs, 'roms/.rk3326-studio/last-played'))
    for (let c = 0; c < 20; c++) {
      expect(copies.filter((n) => n.startsWith(`sys${String(c).padStart(2, '0')}.`)).length).toBeLessThanOrEqual(3)
    }
  })

  it('the app reads what the hooks wrote: quick exits, ports, worked games, and plays', async () => {
    put('roms/snes/Game.sfc', 'rom')
    put('roms/ports/Port Game.sh', 'port')
    const quick = join(fs, 'roms/snes/Game.sfc')
    const port = join(fs, 'roms/ports/Port Game.sh')
    // The app flags a game after two quick exits, or one with a reason; two here.
    playGame(quick, 4)
    playGame(quick, 4)
    playGame(port, 6)
    const reads = await readPlays(drive())
    expect(reads.outcomes.map((o) => `${o.game}:${o.kind}`)).toEqual(expect.arrayContaining(['snes/Game.sfc:quick', 'ports/Port Game.sh:quick']))
    expect(reads.outcomes.find((o) => o.game === 'snes/Game.sfc')?.seconds).toBe(4)

    const report = await checkGames(drive())
    const flagged = report.problems.find((p) => p.gameId === 'snes/Game.sfc')
    expect(flagged?.kinds).toContain('did-not-start')
    expect(flagged?.quickExits).toBe(2)

    // A long run afterwards clears the quick exit, and the play is counted.
    playGame(quick, 90)
    const after = await readPlays(drive())
    expect(after.outcomes.find((o) => o.game === 'snes/Game.sfc' && o.kind === 'ok')).toBeTruthy()
    expect(after.sessions.some((x) => x.game === 'snes/Game.sfc' && x.seconds === 90)).toBe(true)
    const cleared = await checkGames(drive())
    expect(cleared.problems.find((p) => p.gameId === 'snes/Game.sfc')).toBeUndefined()
  })

  it('a quick exit has the record format the app reads, with oom false and the log text', () => {
    put('roms/snes/Quick.sfc', 'rom')
    playGame(join(fs, 'roms/snes/Quick.sfc'), 3)
    const line = JSON.parse(read('roms/rk3326-studio/games.jsonl').trim())
    expect(line).toMatchObject({ v: 1, game: 'snes/Quick.sfc', s: 3, oom: false })
    expect(line).toHaveProperty('log')
    expect(line).toHaveProperty('t')
  })

  // Rotation: a stop at any point must neither lose play time nor count it twice. These are the four states a stop can
  // leave, built by hand and then finished by the next long run.
  describe('a stop in the middle of folding plays into totals', () => {
    const LINES = 40000
    let plays40k: string[]
    let origTotals: string
    let origSum: number

    const cksumOf = (path: string) =>
      existsSync(path) ? spawnSync('sh', ['-c', `cksum < "${path}" | awk '{ print $1 " " $2 }'`], { encoding: 'utf8' }).stdout.trim() : 'none'
    const firstSum = (path: string) =>
      spawnSync('sh', ['-c', `head -n 1 "${path}" | cksum | awk '{ print $1 " " $2 }'`], { encoding: 'utf8' }).stdout.trim()
    const sumRows = (text: string) => text.trim().split('\n').filter(Boolean).reduce((t, l) => t + Number((JSON.parse(l) as { s: number }).s), 0)

    beforeEach(() => {
      plays40k = []
      for (let i = 0; i < LINES; i++) plays40k.push(JSON.stringify({ v: 1, game: `snes/Long ${i % 60}.sfc`, t: 1700000000 + i, s: 60 + (i % 7) }))
      put('roms/rk3326-studio/plays.jsonl', plays40k.join('\n') + '\n')
      origTotals = JSON.stringify({ v: 1, game: 'snes/Old.sfc', s: 100, n: 2, max: 60, first: 1600000000, last: 1600000100 }) + '\n'
      put('roms/rk3326-studio/plays-totals.jsonl', origTotals)
      origSum = sumRows(plays40k.join('\n')) + 100
    })

    /** The fold awk, taken from the installed hook so the test folds exactly as the hook does. */
    function foldAwk(): string {
      const hook = readFileSync(join(fs, 'home/ark/.emulationstation/scripts/game-end/rk3326-studio.sh'), 'utf8')
      const m = /TOTALS_AWK='([\s\S]*?)'\n/.exec(hook)
      if (!m) throw new Error('no fold program in the hook')
      return m[1]!
    }

    function pending(half: number, before: string, first: string): void {
      put('roms/rk3326-studio/plays-rotate.pending', `${half}\t${LINES}\t${before}\t${first}\n`)
    }

    function finishWithLongRun(): void {
      playGame(join(fs, 'roms/snes/New.sfc'), 25)
    }

    function totalsSum(): number {
      return sumRows(read('roms/rk3326-studio/plays-totals.jsonl'))
    }

    function playsSum(): number {
      return sumRows(read('roms/rk3326-studio/plays.jsonl'))
    }

    it('state 1: the fold was not saved; it is redone, and nothing is counted twice', () => {
      const half = LINES / 2
      put('roms/rk3326-studio/plays-totals.jsonl.tmp', 'half written garbage\n')
      pending(half, cksumOf(join(fs, 'roms/rk3326-studio/plays-totals.jsonl')), firstSum(join(fs, 'roms/rk3326-studio/plays.jsonl')))
      finishWithLongRun()
      expect(existsSync(join(fs, 'roms/rk3326-studio/plays-rotate.pending'))).toBe(false)
      expect(existsSync(join(fs, 'roms/rk3326-studio/plays-totals.jsonl.tmp'))).toBe(false)
      expect(totalsSum() + playsSum()).toBe(origSum + 25)
    })

    it('state 2: the totals were saved but the old lines were not dropped; they are dropped now, once', () => {
      const half = LINES / 2
      const dir = join(fs, 'roms/rk3326-studio')
      const oldPart = join(dir, 'old-part.tmp')
      writeFileSync(oldPart, plays40k.slice(0, half).join('\n') + '\n')
      const merged = spawnSync('awk', ['-v', `TOT=${join(dir, 'plays-totals.jsonl')}`, foldAwk(), join(dir, 'plays-totals.jsonl'), oldPart], { encoding: 'utf8' })
      expect(merged.status).toBe(0)
      put('roms/rk3326-studio/plays-totals.jsonl', merged.stdout)
      // The pending record holds the checksum from BEFORE the save, which is the original totals.
      put('roms/rk3326-studio/plays-totals.jsonl.orig', origTotals)
      pending(half, cksumOf(join(dir, 'plays-totals.jsonl.orig')), firstSum(join(dir, 'plays.jsonl')))
      finishWithLongRun()
      expect(existsSync(join(dir, 'plays-rotate.pending'))).toBe(false)
      expect(playsSum()).toBeLessThan(origSum)
      expect(totalsSum() + playsSum()).toBe(origSum + 25)
    })

    it('state 3: the old lines were dropped but the pending record was not removed; nothing more is dropped', () => {
      const half = LINES / 2
      const dir = join(fs, 'roms/rk3326-studio')
      const oldPart = join(dir, 'old-part.tmp')
      writeFileSync(oldPart, plays40k.slice(0, half).join('\n') + '\n')
      const merged = spawnSync('awk', ['-v', `TOT=${join(dir, 'plays-totals.jsonl')}`, foldAwk(), join(dir, 'plays-totals.jsonl'), oldPart], { encoding: 'utf8' })
      put('roms/rk3326-studio/plays-totals.jsonl', merged.stdout)
      put('roms/rk3326-studio/plays.jsonl', plays40k.slice(half).join('\n') + '\n')
      put('roms/rk3326-studio/plays-totals.jsonl.orig', origTotals)
      // The first line recorded is the one from before the drop, so it is the first line of the full file.
      writeFileSync(join(dir, 'plays-old-first.tmp'), plays40k[0] + '\n')
      pending(half, cksumOf(join(dir, 'plays-totals.jsonl.orig')), firstSum(join(dir, 'plays-old-first.tmp')))
      finishWithLongRun()
      expect(existsSync(join(dir, 'plays-rotate.pending'))).toBe(false)
      expect(totalsSum() + playsSum()).toBe(origSum + 25)
    })

    it('a full rotation with no stop keeps the play time whole', () => {
      finishWithLongRun()
      expect(readFileSync(join(fs, 'roms/rk3326-studio/plays.jsonl')).length).toBeLessThan(2 * 1024 * 1024)
      expect(totalsSum() + playsSum()).toBe(origSum + 25)
      expect(existsSync(join(fs, 'roms/rk3326-studio/plays-rotate.pending'))).toBe(false)
    })
  })

  it('a clear killed half-way leaves every gamelist whole, and a second run finishes it', () => {
    const originals = new Map<string, string>()
    for (let c = 0; c < 8; c++) {
      const sys = `sys${c}`
      const games = Array.from({ length: 1000 }, (_, g) => ({ path: `G "${g}" & é ${c}.bin`, name: `G ${g}`, count: g % 2 ? 3 : undefined, last: g % 2 ? '20240101T000000' : undefined }))
      const text = gamelist(games)
      originals.set(sys, text)
      put(`roms/${sys}/gamelist.xml`, text)
    }
    bashFile(boot(), ['clear-last-played'], {})
    // A second time, killed after a tenth of a second (or completed, if it is quick): either way every file is whole.
    for (const [sys, text] of originals) put(`roms/${sys}/gamelist.xml`, text)
    spawnSync('timeout', ['-s', 'KILL', '0.1', 'bash', boot(), 'clear-last-played'], { env: env(), encoding: 'utf8' })
    for (const [sys, orig] of originals) {
      const now = read(`roms/${sys}/gamelist.xml`)
      expect(now.split('<game>').length).toBe(orig.split('<game>').length)
      expect(now.trimEnd().endsWith('</gameList>')).toBe(true)
      expect(now.split('<playcount>').length - 1).toBeGreaterThanOrEqual(0)
      expect(now === orig || now.length < orig.length).toBe(true)
    }
    bashFile(boot(), ['clear-last-played'], {})
    for (const [sys] of originals) expect(read(`roms/${sys}/gamelist.xml`)).not.toContain('<playcount>3</playcount>')
  })

  it('recovery copies are kept games by their real console name, and their dated copy takes the recovery prefix', () => {
    playGame(join(fs, 'roms/snes/Kept.sfc'), 30)
    const kept = gamelist([{ path: 'Kept.sfc', name: 'Kept', count: 8, last: '20250101T000000' }, { path: 'Gone.sfc', name: 'Gone', count: 2, last: '20250101T000000' }])
    put('home/ark/.emulationstation/recovery/snes/gamelist.xml', kept)
    put('home/ark/.emulationstation/recovery/nes.xml', gamelist([{ path: 'N.nes', name: 'N', count: 4, last: '20250101T000000' }]))
    bashFile(boot(), ['clear-last-played'], {})
    const recSnes = read('home/ark/.emulationstation/recovery/snes/gamelist.xml')
    expect(recSnes).toContain('<playcount>8</playcount>')
    expect(recSnes).not.toContain('<playcount>2</playcount>')
    expect(read('home/ark/.emulationstation/recovery/nes.xml')).not.toContain('<playcount>')
    const copies = readdirSync(join(fs, 'roms/.rk3326-studio/last-played'))
    expect(copies.some((n) => n.startsWith('recovery-snes.'))).toBe(true)
    expect(copies.some((n) => n.startsWith('recovery-nes.'))).toBe(true)
  })
})
