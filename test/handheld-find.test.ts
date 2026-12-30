import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installHelper } from '../src/core/handheld'
import { listGamesIn } from '../src/core/listing'
import type { Drive } from '../src/core/types'

// The "Find a game" screen, run in bash against a fake root with a fake dialog. Skipped on Windows and macOS: the
// handheld's scripts are written for its bash 5 and GNU tools. Names with quotes, $, backticks and accents are not
// allowed on Windows, which is one more reason these tests run only on Linux.
const linux = process.platform === 'linux'

// Stands in for dialog. Logs each call (its kind and every argument, tab-separated) and answers from FAKE_DIALOG_ANSWERS
// in order: "menu:<item text>" picks that item, "ok", "no", "cancel" and "back" as the screen expects.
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
{ printf '%s' "$kind"; for a in "$@"; do printf '\\t%s' "\${a//$'\\n'/ }"; done; printf '\\n'; } >> "$FAKE_DIALOG_LOG"
echo "dialog $kind" >> "$FAKE_LOG"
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
    echo "no item \\"$want\\"" >> "$FAKE_LOG"
    exit 1 ;;
  yesno) [ "$ans" = no ] && exit 1; exit 0 ;;
  msgbox) [ "$ans" = back ] && exit 3; [ "$ans" = esc ] && exit 255; exit 0 ;;
  *) exit 0 ;;
esac
`

// Stands in for gptokeyb: runs until it is stopped.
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

/** An empty game file at roms/<console>/<name>. */
function game(console: string, name: string): void {
  put(join('roms', console, name), '')
}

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

function env(): NodeJS.ProcessEnv {
  return { ...process.env, RK3326_STUDIO_TEST_ROOT: fs, PATH: `${bin}:${process.env.PATH ?? ''}`, HOME: join(fs, 'home/ark'), FAKE_LOG: join(base, 'log'), FAKE_DIALOG_LOG: join(base, 'dialog.log'), FAKE_DIALOG_ANSWERS: join(base, 'answers') }
}

interface Run { status: number | null; out: string; screens: Screen[] }
type Menu = { kind: 'menu'; text: string; items: string[] }
type Screen = Menu | { kind: 'msgbox' | 'yesno'; text: string }

/** Runs the app: the main menu, then the answers in order. Returns what each dialog showed. */
function runApp(answers: string[]): Run {
  writeFileSync(join(base, 'answers'), answers.join('\n') + (answers.length ? '\n' : ''))
  writeFileSync(join(base, 'dialog.log'), '')
  const r = spawnSync('bash', [join(fs, 'roms/tools/RK3326 Studio.sh')], { env: env(), encoding: 'utf8', timeout: 120000 })
  return { status: r.status, out: r.stdout + r.stderr, screens: parseScreens(readFileSync(join(base, 'dialog.log'), 'utf8')) }
}

/** The fake dialog's log, one call per line: kind, then the arguments. Menus give their text and item names. */
function parseScreens(log: string): Screen[] {
  const out: Screen[] = []
  for (const line of log.split('\n')) {
    if (!line) continue
    const f = line.split('\t')
    const kind = f[0]
    if (kind === 'menu') {
      const i = f.indexOf('--menu')
      const items: string[] = []
      for (let k = i + 5 + 1; k < f.length; k += 2) items.push(f[k]!)
      out.push({ kind: 'menu', text: f[i + 1]!, items })
    } else if (kind === 'msgbox' || kind === 'yesno') {
      const i = f.indexOf(kind === 'msgbox' ? '--msgbox' : '--yesno')
      out.push({ kind, text: f[i + 1]! })
    }
  }
  return out
}

// The last search is kept between runs of the app (until the handheld restarts). A test that runs the app again
// for another search forgets the last one first.
const forgetSearch = () => rmSync(join(fs, 'dev/shm/rk3326-studio-find-state'), { force: true })

const menus = (r: Run): Menu[] => r.screens.filter((s): s is Menu => s.kind === 'menu')
const texts = (r: Run): string[] => r.screens.map((s) => s.text)

/** The fixed name list of the menu's systems: the folder in each <path>, and the full name the menu shows. */
const ES_SYSTEMS = `<?xml version="1.0"?>
<systemList>
	<system>
		<name>snes</name>
		<fullname>Super Nintendo</fullname>
		<path>/roms/snes/</path>
	</system>
	<system>
		<name>nes</name>
		<fullname>NES &amp; Famicom</fullname>
		<path>/roms/nes</path>
	</system>
	<system>
		<name>gba</name>
		<fullname>Game Boy Advance</fullname>
		<path>/roms/gba</path>
	</system>
</systemList>
`

/** Pads the card's console folders with a plain list of games, so the index has the names the test needs. */
function standardCard(): void {
  put('etc/emulationstation/es_systems.cfg', ES_SYSTEMS)
  game('snes', 'Super Mario World.sfc')
  game('snes', 'Mario Kart.smc')
  game('snes', 'Zelda.sfc')
  game('nes', 'Mario Bros.nes')
  game('gba', 'Metroid Fusion.gba')
}

// The results and index files are written in the home card's own folder; these read them back for the tests.
const index = () => readFileSync(join(fs, 'roms/rk3326-studio/find-index.tsv'), 'utf8')

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), 'rk3326-find-'))
  fs = join(base, 'fs')
  bin = join(base, 'bin')
  mkdirSync(bin, { recursive: true })
  for (const name of ['systemctl', 'amixer', 'aplay']) {
    writeFileSync(join(bin, name), '#!/bin/bash\necho "$(basename "$0") $*" >> "$FAKE_LOG"\nexit 0\n')
    chmodSync(join(bin, name), 0o755)
  }
  writeFileSync(join(bin, 'dialog'), FAKE_DIALOG)
  chmodSync(join(bin, 'dialog'), 0o755)
  writeFakeInput()
  for (const dir of ['roms/tools', 'roms2', 'proc', 'sys/power/suspend_stats', 'dev/shm', 'usr/local/bin', 'etc/systemd/system', 'home/ark/.config/retroarch', 'var/lib']) {
    mkdirSync(join(fs, dir), { recursive: true })
  }
  writeFileSync(join(fs, 'proc/uptime'), '100.00 1.00\n')
  writeFileSync(join(fs, 'sys/power/suspend_stats/success'), '3\n')
  put('home/ark/.emulationstation/es_settings.cfg', '<string name="ThemeSet" value="none" />\n')
  expect(await installHelper(drive(), 'technical')).toEqual({ status: 'done' })
  // The first run of the app finishes the install (the menu's first-run dialog answers yes by default); later runs
  // open the menu.
  writeFileSync(join(base, 'answers'), '')
  writeFileSync(join(base, 'dialog.log'), '')
  const first = spawnSync('bash', [join(fs, 'roms/tools/RK3326 Studio.sh')], { env: env(), encoding: 'utf8', timeout: 120000 })
  expect(first.status).toBe(0)
})

afterEach(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

describe.skipIf(!linux)('Find a game', () => {
  it('an empty card says so, and does not offer a search', () => {
    const r = runApp(['menu:Find a game'])
    expect(r.status).toBe(0)
    expect(texts(r).join('\n')).toMatch(/No games were found/)
    expect(menus(r).some((m) => m.text.startsWith('Press a letter'))).toBe(false)
  })

  it('"Show results" is the first item and counts the matches as letters are added', () => {
    standardCard()
    const r = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:M (4)', 'menu:A (3)', 'menu:R (3)', 'cancel', 'cancel'])
    expect(r.status).toBe(0)
    const letters = menus(r).find((m) => m.text.startsWith('Press a letter'))!
    expect(letters.items[0]).toBe('Show results (5)')
    // After M and A: "ma" matches Super Mario World, Mario Kart, Mario Bros. (three); after R the same three.
    const after = menus(r).find((m) => m.text.startsWith('Typed: MA'))
    expect(after).toBeDefined()
    expect(after!.items[0]).toBe('Show results (3)')
    expect(after!.items[1]).toBe('Delete last letter')
    expect(menus(r).some((m) => m.text.startsWith('Typed: MAR'))).toBe(true)
  })

  it('results are grouped by console with counts, and the console filter lists only consoles with a match', () => {
    standardCard()
    const r = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:M (4)', 'menu:A (3)', 'menu:R (3)', 'menu:Show results (3)', 'menu:Choose a console (now: All consoles)', 'menu:All consoles (3)', 'cancel', 'cancel'])
    const filter = menus(r).find((m) => m.text.startsWith('Show only one console'))
    expect(filter).toBeDefined()
    expect(filter!.items).toEqual(['All consoles (3)', 'NES & Famicom (1)', 'Super Nintendo (2)'])
    const results = menus(r).find((m) => m.items.includes('Super Nintendo (2)'))
    expect(results!.items).toEqual(expect.arrayContaining(['Super Nintendo (2)', 'NES & Famicom (1)', '  1. Mario Bros', '  2. Mario Kart']))
    // Game Boy Advance has no "mar" in its name, so it is not a group at all.
    expect(menus(r).flatMap((m) => m.items).some((i) => i.startsWith('Game Boy Advance'))).toBe(false)
  })

  it('choosing one console hides the others, and All brings them back', () => {
    standardCard()
    const r = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:M (4)', 'menu:A (3)', 'menu:R (3)', 'menu:Show results (3)', 'menu:Choose a console (now: All consoles)', 'menu:NES & Famicom (1)', 'menu:Choose a console (now: NES & Famicom)', 'menu:All consoles (3)', 'cancel', 'cancel'])
    const shown = menus(r).filter((m) => m.items.some((i) => i.startsWith('  ')))
    // Once NES is chosen, only the NES group and its game are listed; the Super Nintendo heading is gone.
    const nesOnly = shown.find((m) => m.text.includes('Showing: NES & Famicom'))
    expect(nesOnly).toBeDefined()
    expect(nesOnly!.items).not.toContain('Super Nintendo (2)')
    expect(nesOnly!.items).toContain('  1. Mario Bros')
    // All brings the other group back.
    // The last results menu is the one drawn after All consoles was chosen.
    const back = menus(r).filter((m) => m.text.includes('Showing:')).at(-1)
    expect(back!.text).toContain('Showing: All consoles')
    expect(back!.items).toContain('Super Nintendo (2)')
  })

  it('after looking at a game and going back, the search and the chosen console are still there', () => {
    standardCard()
    const r = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:M (4)', 'menu:A (3)', 'menu:R (3)', 'menu:Show results (3)', 'menu:Choose a console (now: All consoles)', 'menu:NES & Famicom (1)', 'menu:  1. Mario Bros', 'ok', 'cancel', 'cancel'])
    expect(r.status).toBe(0)
    const info = texts(r).find((t) => t.includes('Mario Bros'))
    expect(info).toBeDefined()
    // The results menu opened again after the message, still with the letters and the NES filter.
    const back = menus(r).filter((m) => m.text.includes('letters MAR')).at(-1)
    expect(back).toBeDefined()
    expect(back!.text).toContain('Showing: NES & Famicom')
    expect(back!.items).not.toContain('Super Nintendo (2)')
  })

  it('nothing found: says so and offers to widen the search by removing the last letter', () => {
    standardCard()
    const r = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:Z (1)', 'menu:X (0)', 'menu:Show results (0)', 'no', 'cancel', 'cancel'])
    const yes = r.screens.find((s) => s.kind === 'yesno')
    expect(yes?.text).toMatch(/No game has the letters ZX\. Remove the last letter to widen the search\?/)
  })

  it('widening after nothing found removes the last letter', () => {
    standardCard()
    const r = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:Z (1)', 'menu:X (0)', 'menu:Show results (0)', 'ok', 'cancel', 'cancel'])
    // Saying yes removes the last letter, so the letter menu comes back with Z alone.
    expect(menus(r).filter((m) => m.text.startsWith('Typed:')).at(-1)!.text.startsWith('Typed: Z.')).toBe(true)
  })

  it('Browse by letter needs no typing: pick a first letter, see those games', () => {
    standardCard()
    const r = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:Browse by letter', 'menu:M (3)', 'cancel', 'cancel'])
    const browse = menus(r).find((m) => m.text.startsWith('Browse:'))
    expect(browse!.items).toContain('M (3)')
    const results = menus(r).find((m) => m.text.includes('starts with M'))
    expect(results).toBeDefined()
    // Names that start with M: Mario Kart (Super Nintendo), Mario Bros. (NES), Metroid (Game Boy Advance). "Super
    // Mario World" starts with S, so it is not in this list.
    expect(results!.items).toEqual(expect.arrayContaining(['Super Nintendo (1)', 'NES & Famicom (1)', 'Game Boy Advance (1)']))
    expect(results!.items.join('\n')).not.toContain('Super Mario World')
  })

  it('a name with quotes, dollars, backticks, accents and Japanese is listed as it is, and not run', () => {
    const tricky = [
      'Ami "Q" $HOME `id` Café.sfc',
      'Pokémon Red (Japan).smc',
      '東京 Story.sfc'
    ]
    for (const name of tricky) game('snes', name)
    game('nes', 'Japanese only 日本.nes')
    const r = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:Browse by letter', 'menu:A (1)', 'cancel', 'cancel'])
    expect(r.status).toBe(0)
    expect(menus(r).flatMap((m) => m.items).join('\n')).toContain('Ami "Q" $HOME `id` Café')
    const p = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:Browse by letter', 'menu:P (1)', 'cancel', 'cancel'])
    expect(menus(p).flatMap((m) => m.items).join('\n')).toContain('Pokémon Red (Japan)')
    const j = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:Browse by letter', 'menu:Other (numbers, symbols) (1)', 'cancel', 'cancel'])
    expect(menus(j).flatMap((m) => m.items).join('\n')).toContain('東京 Story')
    // The index file keeps the name as text: no shell has read it.
    expect(index()).toContain('Ami "Q" $HOME `id` Café.sfc')
    expect(existsSync(join(fs, 'HOME'))).toBe(false)
    expect(existsSync(join(fs, 'id'))).toBe(false)
  })

  it('browsing "other" lists names that start with a number, a symbol or Japanese', () => {
    game('snes', '東京 Story.sfc')
    game('snes', '2 Fast.sfc')
    game('snes', 'Zelda.sfc')
    const r = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:Browse by letter', 'menu:Other (numbers, symbols) (2)', 'cancel', 'cancel'])
    const results = menus(r).find((m) => m.text.includes('starts with #'))
    expect(results).toBeDefined()
    expect(results!.items.join('\n')).toContain('2 Fast')
    expect(results!.items.join('\n')).toContain('東京 Story')
    expect(results!.items.join('\n')).not.toContain('Zelda')
  })

  it('names come from gamelist.xml where there is one, and from the file name where it is not', () => {
    standardCard()
    put('roms/nes/gamelist.xml', '<gameList>\n<game><path>./Mario Bros.nes</path><name>Mario Bros. (Japan) &amp; Friends</name></game>\n</gameList>\n')
    const r = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:M (4)', 'menu:A (3)', 'menu:R (3)', 'menu:Show results (3)', 'cancel', 'cancel'])
    const all = menus(r).flatMap((m) => m.items).join('\n')
    expect(all).toContain('Mario Bros. (Japan) & Friends')
    expect(all).toContain('Mario Kart')
    expect(all).not.toContain('Mario Kart.smc')
  })

  it('a gamelist cut off part-way says so, and the names fall back to the file names', () => {
    standardCard()
    put('roms/snes/gamelist.xml', '<gameList>\n<game><path>./Zelda.sfc</path><name>Zelda Gold</name></game>\n<game><path>./Mario Kart.smc</path><name>Mario Ka')
    const r = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:Z (1)', 'menu:Show results (1)', 'cancel', 'cancel'])
    const all = menus(r).flatMap((m) => m.items).join('\n')
    expect(all).toContain('Note: Its gamelist.xml looks cut off')
    expect(all).toContain('Zelda Gold')
  })

  it('a gamelist that is a link is said to be not followed, and not read', () => {
    standardCard()
    rmSync(join(fs, 'roms/snes/gamelist.xml'), { force: true })
    writeFileSync(join(base, 'outside.xml'), '<gameList><game><path>./Zelda.sfc</path><name>Outside Name</name></game></gameList>')
    symlinkSync(join(base, 'outside.xml'), join(fs, 'roms/snes/gamelist.xml'))
    const r = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:Z (1)', 'menu:Show results (1)', 'cancel', 'cancel'])
    const all = menus(r).flatMap((m) => m.items).join('\n')
    expect(all).toContain('Note: Its gamelist.xml is a link')
    expect(all).not.toContain('Outside Name')
  })

  it('the index is rebuilt only when a console folder or a list changed', async () => {
    standardCard()
    runApp(['menu:Find a game', 'cancel'])
    const first = statSync(join(fs, 'roms/rk3326-studio/find-index.tsv')).mtimeMs
    const before = index()
    runApp(['menu:Find a game', 'cancel'])
    expect(index()).toBe(before)
    expect(statSync(join(fs, 'roms/rk3326-studio/find-index.tsv')).mtimeMs).toBe(first)
    // A new game in a console folder changes the folder, so the next open rebuilds the index and finds it.
    game('snes', 'Kirby Super Star.sfc')
    const r = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:K (2)', 'menu:Show results (2)', 'cancel', 'cancel'])
    expect(menus(r).flatMap((m) => m.items).join('\n')).toContain('Kirby Super Star')
  })

  it('the games and the other card are read the same way, and a card with the same folder is kept apart', () => {
    standardCard()
    game('snes', 'Mario Party.sfc')
    mkdirSync(join(fs, 'roms2/snes'), { recursive: true })
    writeFileSync(join(fs, 'roms2/snes/Mario Other.sfc'), '')
    // Names with "mar" on the home card: Super Mario World, Mario Kart, Mario Party (3); on the second card: Mario Other.
    const r = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:M (6)', 'menu:A (5)', 'menu:R (5)', 'menu:Show results (5)', 'menu:Choose a console (now: All consoles)', 'cancel', 'cancel'])
    const filter = menus(r).find((m) => m.text.startsWith('Show only one console'))
    expect(filter!.items).toContain('Super Nintendo (second card) (1)')
    expect(filter!.items).toContain('Super Nintendo (3)')
  })

  it('the card is unchanged by looking, apart from the index file', () => {
    standardCard()
    const snapshot = () => {
      const out: string[] = []
      const walk = (dir: string) => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          const p = join(dir, e.name)
          if (e.name === 'find-index.tsv') continue
          if (e.isDirectory()) walk(p); else out.push(`${p} ${statSync(p).size} ${statSync(p).mtimeMs}`)
        }
      }
      walk(join(fs, 'roms'))
      return out.sort().join('\n')
    }
    const before = snapshot()
    runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:M (4)', 'menu:Show results (4)', 'cancel', 'cancel'])
    expect(snapshot()).toBe(before)
  })

  it('the last search is kept when the app is left and opened again, and starts empty after a restart', () => {
    standardCard()
    const state = join(fs, 'dev/shm/rk3326-studio-find-state')
    runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:M (4)', 'menu:A (3)', 'menu:Show results (3)', 'menu:Choose a console (now: All consoles)', 'menu:Super Nintendo (2)', 'cancel', 'cancel', 'cancel'])
    expect(readFileSync(state, 'utf8')).toBe('ma\n\nhome/snes\n')
    const again = runApp(['menu:Find a game', 'cancel', 'cancel', 'cancel'])
    const letters = menus(again).filter((m) => m.text.startsWith('Typed: MA')).at(-1)
    expect(letters).toBeDefined()
    expect(letters!.items).toContain('Show results (3)')
    // The same start: open the results and the console is still Super Nintendo.
    const shown = runApp(['menu:Find a game', 'menu:Show results (3)', 'cancel', 'cancel', 'cancel'])
    expect(menus(shown).some((m) => m.text.includes('letters MA') && m.text.includes('Showing: Super Nintendo'))).toBe(true)
    // A restart clears /dev/shm: the screen starts empty.
    rmSync(state)
    const after = runApp(['menu:Find a game', 'cancel', 'cancel', 'cancel'])
    expect(menus(after).find((m) => m.text.startsWith('Pick a first letter'))).toBeDefined()
    expect(menus(after).some((m) => m.text.startsWith('Typed:'))).toBe(false)
  })

  it('a link or a damaged search file is ignored, and the screen starts empty', () => {
    standardCard()
    const state = join(fs, 'dev/shm/rk3326-studio-find-state')
    writeFileSync(join(base, 'elsewhere'), 'ma\n\n\n')
    symlinkSync(join(base, 'elsewhere'), state)
    const linked = runApp(['menu:Find a game', 'cancel', 'cancel', 'cancel'])
    expect(menus(linked).some((m) => m.text.startsWith('Typed:'))).toBe(false)
    rmSync(state)
    writeFileSync(state, '$(touch x)\n<\nnot-a-console\n')
    const damaged = runApp(['menu:Find a game', 'cancel', 'cancel', 'cancel'])
    expect(menus(damaged).some((m) => m.text.startsWith('Typed:'))).toBe(false)
    expect(menus(damaged).some((m) => m.text.startsWith('Games with') || m.text.includes('Showing: All'))).toBe(false)
    expect(existsSync(join(fs, 'roms/tools/x'))).toBe(false)
  })

  it('a game file with a line break in its name is left out, and the results say how many', () => {
    standardCard()
    game('snes', 'Line\nMario.sfc')
    const r = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:M (4)', 'menu:Show results (4)', 'cancel', 'cancel', 'cancel'])
    expect(index()).not.toContain('Line')
    expect(index()).not.toContain('Mario.sfc\tLine')
    expect(menus(r).flatMap((m) => m.items).some((i) => i.startsWith('Note: 1 game file name(s) have a line break'))).toBe(true)
    expect(menus(r).flatMap((m) => m.items).some((i) => i.includes('Mario Kart') || i.includes('Super Mario World'))).toBe(true)
  })

  it('a console with two emulator entries in the menu list is shown once, under its first name', () => {
    standardCard()
    put('etc/emulationstation/es_systems.cfg', ES_SYSTEMS.replace('</systemList>', `  <system>
		<name>snes-alt</name>
		<fullname>SNES (second emulator)</fullname>
		<path>/roms/snes</path>
	</system>
</systemList>
`))
    const r = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:M (4)', 'menu:Show results (4)', 'cancel', 'cancel', 'cancel'])
    const consoles = menus(r).find((m) => m.text.startsWith('Choose a console') || m.items.some((i) => i.startsWith('Super Nintendo')))
    expect(consoles).toBeDefined()
    expect(consoles!.items.filter((i) => i.startsWith('Super Nintendo (')).length).toBe(1)
    expect(consoles!.items.some((i) => i.startsWith('SNES (second'))).toBe(false)
  })

  it('a card pulled out between two opens: the screen says there are no games, and shows no old list', () => {
    standardCard()
    runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:M (4)', 'menu:Show results (4)', 'cancel', 'cancel', 'cancel'])
    for (const c of ['snes', 'nes', 'gba']) rmSync(join(fs, 'roms', c), { recursive: true, force: true })
    const r = runApp(['menu:Find a game'])
    expect(texts(r).some((t) => t.startsWith('No games were found'))).toBe(true)
    expect(menus(r).some((m) => m.items.some((i) => i.startsWith('  1.')))).toBe(false)
  })

  it('a long screen of results fits the 640 by 480 menu: names are cut, not wrapped', () => {
    game('snes', `${'A very long name '.repeat(8)}.sfc`)
    const r = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:A (1)', 'menu:Show results (1)', 'cancel', 'cancel'])
    const item = menus(r).flatMap((m) => m.items).find((i) => i.startsWith('  1. A very long'))
    expect(item).toBeDefined()
    expect(Buffer.byteLength(item!, 'utf8')).toBeLessThanOrEqual(40)
  })

  it('a long Japanese name is cut between characters, never in the middle of one', () => {
    game('snes', `${'東京都'.repeat(12)}.sfc`)
    const r = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:Browse by letter', 'menu:Other (numbers, symbols) (1)', 'cancel', 'cancel'])
    const item = menus(r).flatMap((m) => m.items).find((i) => i.startsWith('  1. 東京都'))
    expect(item).toBeDefined()
    expect(item).toContain('..')
    expect(item).not.toContain('\uFFFD')
    expect(Buffer.from(item!, 'utf8').toString('utf8')).toBe(item)
  })

  it('accents do not stop a search: pokemon finds Pokémon, uber finds Über, and Browse puts accented first letters under their plain letter', () => {
    game('snes', 'Pokémon Red.sfc')
    game('snes', 'Über Test.sfc')
    game('snes', 'Élan Vital.sfc')
    // Typed "pokemon", one letter at a time: each step has one match, so each menu item reads "(1)".
    const typed = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:P (1)', 'menu:O (1)', 'menu:K (1)', 'menu:E (1)', 'menu:M (1)', 'menu:O (1)', 'menu:N (1)', 'menu:Show results (1)', 'cancel', 'cancel', 'cancel'])
    expect(typed.status).toBe(0)
    expect(menus(typed).flatMap((m) => m.items)).toContain('  1. Pokémon Red')
    forgetSearch()
    const uber = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:U (1)', 'menu:B (1)', 'menu:E (1)', 'menu:R (1)', 'menu:Show results (1)', 'cancel', 'cancel', 'cancel'])
    expect(menus(uber).flatMap((m) => m.items)).toContain('  1. Über Test')
    // Browse: the first letter of an accented name is its plain letter (E for Élan, U for Über, P for Pokémon).
    forgetSearch()
    const browse = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:Browse by letter', 'menu:E (1)', 'cancel', 'cancel', 'cancel'])
    expect(menus(browse).flatMap((m) => m.items)).toContain('  1. Élan Vital')
    forgetSearch()
    const other = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:Browse by letter', 'menu:Other (numbers, symbols) (0)', 'cancel', 'cancel', 'cancel'])
    expect(menus(other).some((m) => m.items.some((i) => i.startsWith('  1.')))).toBe(false)
    // The name is still shown as it is written.
    expect(index()).toContain('Pokémon Red.sfc')
  })

  it('the same game on three consoles shows three sections, one game each, and the browse count is three', () => {
    game('snes', 'Tetris.sfc')
    game('nes', 'Tetris.nes')
    game('gba', 'Tetris.gba')
    put('etc/emulationstation/es_systems.cfg', ES_SYSTEMS)
    const r = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:Browse by letter', 'menu:T (3)', 'cancel', 'cancel', 'cancel'])
    const results = menus(r).find((m) => m.items.includes('Super Nintendo (1)'))
    expect(results).toBeDefined()
    expect(results!.items).toEqual(expect.arrayContaining(['Super Nintendo (1)', 'NES & Famicom (1)', 'Game Boy Advance (1)']))
    expect(results!.items.filter((i) => /^  \d+\. Tetris$/.test(i)).length).toBe(3)
  })

  it('a long name on a 480 by 320 screen (16 rows, 48 columns) is still cut to fit the menu', () => {
    writeFileSync(join(bin, 'stty'), '#!/bin/bash\necho "16 48"\n')
    chmodSync(join(bin, 'stty'), 0o755)
    game('snes', `${'A very long name '.repeat(8)}.sfc`)
    const r = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:A (1)', 'menu:Show results (1)', 'cancel', 'cancel', 'cancel'])
    expect(r.status).toBe(0)
    const item = menus(r).flatMap((m) => m.items).find((i) => i.startsWith('  1. A very long'))
    expect(item).toBeDefined()
    expect(Buffer.byteLength(item!, 'utf8')).toBeLessThanOrEqual(40)
  })

  for (const total of [5000, 10000]) {
    it(`${total} games in 10 consoles: the first list and each filter answer (timed, not a tight limit)`, () => {
      put('etc/emulationstation/es_systems.cfg', ES_SYSTEMS)
      const per = total / 10
      // Ten real console folders that take .zip games (so the desktop lists them), and none named in the menu list
      // above, so each shows under its folder name.
      const folders = Object.entries(JSON.parse(readFileSync(join(process.cwd(), 'data/consoles.json'), 'utf8')) as Record<string, { extensions?: string[] }>)
        .filter(([folder, info]) => info.extensions?.includes('.zip') && !ES_SYSTEMS.includes(`<name>${folder}</name>`))
        .map(([folder]) => folder)
        .slice(0, 10)
      expect(folders.length).toBe(10)
      for (const [c, folder] of folders.entries()) {
        for (let g = 0; g < per; g++) game(folder, `Game ${c}-${g} Mario.zip`)
      }
      const steps: Array<[string, string[]]> = [
        ['first open (index built)', ['menu:Find a game', `menu:M (${total})`, `menu:A (${total})`, `menu:R (${total})`, `menu:Show results (${total})`, 'cancel', 'cancel', 'cancel']],
        ['first list (index reused)', ['menu:Find a game', `menu:M (${total})`, `menu:A (${total})`, `menu:R (${total})`, `menu:Show results (${total})`, 'cancel', 'cancel', 'cancel']],
        ['console filter', ['menu:Find a game', `menu:M (${total})`, `menu:A (${total})`, `menu:R (${total})`, `menu:Show results (${total})`, `menu:Choose a console (now: All consoles)`, `menu:${folders[3]} (${per})`, 'cancel', 'cancel', 'cancel']],
        ['All back', ['menu:Find a game', `menu:M (${total})`, `menu:A (${total})`, `menu:R (${total})`, `menu:Show results (${total})`, `menu:Choose a console (now: ${folders[3]})`, `menu:All consoles (${total})`, 'cancel', 'cancel', 'cancel']],
        ['one more letter', ['menu:Find a game', `menu:M (${total})`, `menu:A (${total})`, `menu:R (${total})`, `menu:I (${total})`, `menu:Show results (${total})`, 'cancel', 'cancel', 'cancel']],
      ]
      const lines: string[] = []
      for (const [label, answers] of steps) {
        const t0 = Date.now()
        const r = runApp(answers)
        const ms = Date.now() - t0
        expect(r.status).toBe(0)
        lines.push(`${total} games: ${label} ${ms} ms`)
        expect(menus(r).length).toBeGreaterThan(1)
      }
      expect(index().split('\n').filter((l) => l.startsWith('G\t')).length).toBe(total)
      if (process.env.FIND_TIMING_FILE) writeFileSync(process.env.FIND_TIMING_FILE, lines.join('\n') + '\n', { flag: 'a' })
    }, 300000)
  }
  it('the first screen lists only the starting letters this card has, with counts, and Type letters last', () => {
    standardCard()
    const r = runApp(['menu:Find a game', 'cancel', 'cancel', 'cancel'])
    const start = menus(r).find((m) => m.text.startsWith('Pick a first letter'))!
    expect(start).toBeDefined()
    // Super Mario World, Mario Kart, Mario Bros, Metroid Fusion, Zelda: M (3), S (1), Z (1). No letter with none.
    expect(start.items).toEqual(['M (3)', 'S (1)', 'Z (1)', 'Type letters to search'])
    expect(start.items.some((i) => i.startsWith('A ('))).toBe(false)
  })

  it('Played lately lists the newest plays first, only games on the card, and no more than ten', () => {
    standardCard()
    put('roms/rk3326-studio/plays.jsonl', [
      '{"v":1,"game":"snes/Zelda.sfc","t":100,"s":60}',
      '{"v":1,"game":"snes/Gone.sfc","t":300,"s":60}',
      '{"v":1,"game":"gba/Metroid Fusion.gba","t":200,"s":30}',
      ''
    ].join('\n'))
    const r = runApp(['menu:Find a game', 'menu:Played lately (2)', 'cancel', 'cancel', 'cancel'])
    expect(r.status).toBe(0)
    const shown = menus(r).map((m) => m.items.join('\n')).join('\n')
    expect(shown.indexOf('Metroid Fusion')).toBeGreaterThan(-1)
    expect(shown.indexOf('Metroid Fusion')).toBeLessThan(shown.indexOf('Zelda'))
    expect(shown).not.toContain('Gone')
  })

  it('with nothing played there is no Played lately item and no list', () => {
    standardCard()
    const r = runApp(['menu:Find a game', 'cancel', 'cancel', 'cancel'])
    const start = menus(r).find((m) => m.text.startsWith('Pick a first letter'))!
    expect(start.items.some((i) => i.startsWith('Played lately'))).toBe(false)
  })
  it('Favourites come from the gamelist favourite flags, and are listed only when there are some', () => {
    standardCard()
    put('roms/snes/gamelist.xml', '<gameList>\n  <game>\n    <path>./Zelda.sfc</path>\n    <name>Zelda</name>\n    <favorite>true</favorite>\n  </game>\n  <game>\n    <path>./Mario Kart.smc</path>\n    <name>Mario Kart</name>\n    <favorite>false</favorite>\n  </game>\n</gameList>\n')
    const r = runApp(['menu:Find a game', 'menu:Favourites (1)', 'cancel', 'cancel', 'cancel'])
    expect(r.status).toBe(0)
    const favs = menus(r).find((m) => m.text.startsWith('Favourites'))!
    expect(favs.items).toEqual(['1. Zelda (Super Nintendo)'])
  })
  it('counts only game files, the same ones the desktop lists: no saves, save states, pictures, gamelist, the disc a cue holds, or leftovers', async () => {
    standardCard()
    // Save files, save states and their pictures, beside real games (none of these may be counted).
    for (const name of ['Zelda.srm', 'Zelda.sav', 'Zelda.state', 'Zelda.state1', 'Zelda.state.auto', 'Zelda.state.png', 'Zelda.sav.png', '._Zelda.sfc', '.DS_Store', 'Thumbs.db']) {
      put(join('roms/snes', name), '')
    }
    put('roms/snes/gamelist.xml', '<gameList />\n')
    // A folder that holds only saves, and one the desktop skips by name.
    put('roms/snes/backup/Zelda.srm', '')
    put('roms/snes/images/Zelda.png', '')
    // A disc sheet and the bin it holds: the sheet is one game, the bin is not counted again.
    // Sonic's sheet names its track "Sonic Track 1.bin", and the bin with its own name is hidden by the sheet's name too.
    put('roms/megadrive/Sonic.cue', 'FILE "Sonic Track 1.bin" BINARY\n  TRACK 01 MODE1/2352\n')
    game('megadrive', 'Sonic Track 1.bin')
    game('megadrive', 'Sonic.bin')
    game('megadrive', 'Golden Axe.bin')
    runApp(['menu:Find a game', 'cancel'])
    const handheld = index()
      .split('\n')
      .filter((line) => line.startsWith('G\t'))
      .map((line) => {
        const f = line.split('\t')
        return `${f[2]}/${f[3]}`
      })
      .sort()
    const desktop = (await listGamesIn(join(fs, 'roms'), { titles: false })).games.map((g) => `${g.consoleFolder}/${g.fileName}`).sort()
    expect(handheld).toEqual(desktop)
    expect(handheld).toContain('snes/Zelda.sfc')
    expect(handheld).toContain('megadrive/Sonic.cue')
    expect(handheld).toContain('megadrive/Golden Axe.bin')
    expect(handheld).not.toContain('megadrive/Sonic Track 1.bin')
    expect(handheld).not.toContain('megadrive/Sonic.bin')
    expect(handheld.some((line) => /\.(srm|sav|state|png)$/i.test(line))).toBe(false)
  })
})
