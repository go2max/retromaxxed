import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, formatSettings, installHelper } from '../src/core/handheld'
import { duplicateGroupsAwk, duplicateTablesAwk } from '../src/core/handheld-duplicates'
import type { Drive } from '../src/core/types'

// The "Find duplicates" screen and its start-up stage, run in bash against a fake root with a fake dialog. Skipped on Windows and macOS: the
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
{ printf '%s' "$kind"; for a in "$@"; do printf '\\t%s' "$a"; done; printf '\\n'; } >> "$FAKE_DIALOG_LOG"
echo "dialog $kind" >> "$FAKE_LOG"
if [ "$kind" = textbox ]; then f=""; prev=""; for a in "$@"; do [ "$prev" = --textbox ] && f="$a"; prev="$a"; done; cat -- "$f" >> "$FAKE_TEXT_LOG" 2>/dev/null; echo "--- text box ---" >> "$FAKE_TEXT_LOG"; fi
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
  return { ...process.env, FAKE_TEXT_LOG: join(base, 'text.log'), RK3326_STUDIO_TEST_ROOT: fs, PATH: `${bin}:${process.env.PATH ?? ''}`, HOME: join(fs, 'home/ark'), FAKE_LOG: join(base, 'log'), FAKE_DIALOG_LOG: join(base, 'dialog.log'), FAKE_DIALOG_ANSWERS: join(base, 'answers') }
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
  // The card's answers so far: no region and no language preferred. Tests that want one write their own.
  put('roms/rk3326-studio/duplicates.conf', 'region=\nlanguage=\none_per_game=0\n')
})

afterEach(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})


const bootScript = () => join(fs, 'usr/local/bin/rk3326-studio-boot')
const cardDir = () => join(fs, 'roms/rk3326-studio')
const requestFile = () => join(cardDir(), 'duplicates-request.txt')
const recordFile = () => join(cardDir(), 'duplicates-put-away.tsv')
const readIfThere = (file: string): string => (existsSync(file) ? readFileSync(file, 'utf8') : '')
const gamelistOf = (console: string) => join(fs, 'roms', console, 'gamelist.xml')
const readText = () => readFileSync(join(base, 'text.log'), 'utf8').replace(/\n--- text box ---\n/g, '\n')

/** Runs the start-up stage's apply step (or another command) with the test root. Returns the exit status. */
function runBoot(args: string[], extra: Record<string, string> = {}): number | null {
  const r = spawnSync('bash', [bootScript(), ...args], { env: { ...env(), ...extra }, encoding: 'utf8', timeout: 120000 })
  return r.status
}

const xmlEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')

/** A gamelist as EmulationStation writes it: one block per file, paths with "./" and XML escapes. */
function gamelistXml(files: string[], hidden: string[] = []): string {
  const blocks = files.map((f) =>
    `\t<game>\n\t\t<path>./${xmlEscape(f)}</path>\n\t\t<name>${xmlEscape(f)}</name>\n${hidden.includes(f) ? '\t\t<hidden>true</hidden>\n' : ''}\t</game>\n`
  )
  return `<?xml version="1.0"?>\n<gameList>\n${blocks.join('')}</gameList>\n`
}

/** Writes a request file, as the Find duplicates screen does. */
function request(lines: string[][]): void {
  mkdirSync(cardDir(), { recursive: true })
  writeFileSync(requestFile(), lines.map((l) => l.join('\t')).join('\n') + '\n')
}

/** Lines of the menu that fakes "Find duplicates" in the Tools menu with a card holding the Super Game copies. */
function superGameCard(extra: () => void = () => {}, region = 'USA'): void {
  standardCard()
  put('roms/rk3326-studio/duplicates.conf', `region=${region}\nlanguage=\none_per_game=0\n`)
  game('snes', 'Super Game (USA).sfc')
  game('snes', 'Super Game (Europe).sfc')
  game('snes', 'Super Game (Japan).sfc')
  put('roms/snes/gamelist.xml', gamelistXml(['Super Game (USA).sfc', 'Super Game (Europe).sfc', 'Super Game (Japan).sfc']))
  extra()
}

const GROUP = '1. Super Game (3 copies, Super Nintendo)'
const OPEN_GROUP = ['menu:Find duplicates', 'menu:Find copies in all consoles', `menu:${GROUP}`]
// After the copies are shown in a text box: the box takes one answer ("ok").
const SEE_COPIES = [...OPEN_GROUP, 'ok']

describe.skipIf(!linux)('Find duplicates', () => {
  it('the copies of one game form one group under their console, and the USA copy is suggested when USA is chosen', () => {
    superGameCard()
    runApp([...SEE_COPIES, 'cancel', 'cancel', 'menu:Back'])
    expect(readText()).toContain('Keep (suggested): Super Game (USA).sfc')
    expect(readText()).toContain('Super Game (Europe).sfc')
    expect(readText()).toContain('Super Game (Japan).sfc')
  })

  it('a region chosen first changes the copy to keep, and is kept in duplicates.conf', () => {
    superGameCard()
    runApp(['menu:Find duplicates', 'menu:Region first: USA', 'menu:Japan', 'menu:Find copies in all consoles', `menu:${GROUP}`, 'ok', 'cancel', 'cancel', 'menu:Back'])
    expect(readText()).toContain('Keep (suggested): Super Game (Japan).sfc')
    expect(readFileSync(join(cardDir(), 'duplicates.conf'), 'utf8')).toContain('region=Japan')
  })

  it('when nothing tells the copies apart, it asks which one stays, and only the others are put away', () => {
    standardCard()
    game('snes', 'Tie (USA).sfc')
    game('snes', 'Tie (U).sfc')
    put('roms/snes/gamelist.xml', gamelistXml(['Tie (USA).sfc', 'Tie (U).sfc']))
    const open = ['menu:Find duplicates', 'menu:Find copies in all consoles', 'menu:1. Tie (2 copies, Super Nintendo)', 'ok']
    const r = runApp([...open, 'cancel', 'cancel', 'menu:Back'])
    expect(readText()).toContain('you choose which one stays')
    expect(readText()).not.toContain('Keep (suggested)')
    // Before a choice nothing can be put away, so no copy can disappear with the others.
    expect(menus(r).some((m) => m.items.some((i) => i.startsWith('Put away the other')))).toBe(false)
    expect(existsSync(requestFile())).toBe(false)
    const ask = menus(r).find((m) => m.items.some((i) => /^1\. Tie/.test(i) && i.endsWith('.sfc')))!
    const usa = ask.items.find((i) => i.includes('(USA)'))!
    runApp([...open, `menu:${usa}`, 'menu:Put away the other copies (1)', 'yes', 'no', 'ok', 'cancel', 'menu:Back'])
    expect(readFileSync(requestFile(), 'utf8')).toBe('put\thome\tsnes\tTie (U).sfc\n')
  })

  it('the same title on two consoles is never one group', () => {
    superGameCard()
    game('gba', 'Super Game (USA).gba')
    const r = runApp(['menu:Find duplicates', 'menu:Find copies in all consoles'])
    const groups = menus(r).filter((m) => m.items.some((i) => /^\d+\. /.test(i)))
    expect(groups).toHaveLength(1)
    expect(groups[0]!.items).toEqual([GROUP])
  })

  it('discs 1 and 2 of one game are never copies of each other', () => {
    standardCard()
    game('psx', 'Disc Game (Disc 1).chd')
    game('psx', 'Disc Game (Disc 2).chd')
    const r = runApp(['menu:Find duplicates', 'menu:Find copies in all consoles'])
    expect(texts(r).join('\n')).toContain('No copies of the same game were found.')
  })

  it('one copy with a save is kept and flagged; the copies without a save are offered, and the save copy never', () => {
    superGameCard(() => {
      game('snes', 'Super Game (Europe).srm')
    }, '')
    runApp([...SEE_COPIES, 'menu:Put away the other copies (2)', 'yes', 'no', 'ok', 'cancel', 'menu:Back'])
    expect(readText()).toContain('Keep (suggested): Super Game (Europe).sfc')
    expect(readText()).toContain('has a save, so it is never put away')
    expect(readFileSync(requestFile(), 'utf8')).toBe('put\thome\tsnes\tSuper Game (Japan).sfc\nput\thome\tsnes\tSuper Game (USA).sfc\n')
  })

  it('two copies with a save: the app does not choose, nothing is offered, and the person picks one', () => {
    superGameCard(() => {
      game('snes', 'Super Game (Europe).srm')
      game('snes', 'Super Game (Japan).srm')
    })
    const r = runApp([...SEE_COPIES, 'cancel', 'cancel', 'menu:Back'])
    expect(readText()).toContain('you choose which one stays')
    expect(readText()).not.toContain('Keep (suggested)')
    expect(menus(r).some((m) => m.items.some((i) => i.startsWith('Put away the other')))).toBe(false)
    expect(existsSync(requestFile())).toBe(false)
  })

  it('putting away only asks for the change: the list is not touched until the start', () => {
    superGameCard()
    const before = readFileSync(gamelistOf('snes'), 'utf8')
    runApp([...SEE_COPIES, 'menu:Put away the other copies (2)', 'yes', 'no', 'ok', 'cancel', 'menu:Back'])
    expect(readFileSync(gamelistOf('snes'), 'utf8')).toBe(before)
    expect(readFileSync(requestFile(), 'utf8')).toBe('put\thome\tsnes\tSuper Game (Europe).sfc\nput\thome\tsnes\tSuper Game (Japan).sfc\n')
  })

  it('"No" at the question changes nothing and asks for nothing', () => {
    superGameCard()
    runApp([...SEE_COPIES, 'menu:Put away the other copies (2)', 'no', 'ok', 'cancel', 'menu:Back'])
    expect(existsSync(requestFile())).toBe(false)
  })

  it('a game put away by the start-up stage can be brought back from the same screen', () => {
    superGameCard()
    request([['put', 'home', 'snes', 'Super Game (Europe).sfc']])
    expect(runBoot(['apply-duplicates'])).toBe(0)
    const r = runApp(['menu:Find duplicates', 'menu:Put away games (1)', 'menu:1. Super Game (Europe).sfc (Super Nintendo)', 'yes', 'no', 'ok', 'menu:Back'])
    expect(menus(r).some((m) => m.text.startsWith('Put away.'))).toBe(true)
    expect(readFileSync(requestFile(), 'utf8')).toBe('back\thome\tsnes\tSuper Game (Europe).sfc\n')
  })

  it('one per game hides the copies that are not kept from Find a game', () => {
    // A card with only the three copies, so the letter S counts exactly those three names.
    game('snes', 'Super Game (USA).sfc')
    game('snes', 'Super Game (Europe).sfc')
    game('snes', 'Super Game (Japan).sfc')
    put('roms/rk3326-studio/duplicates.conf', 'region=USA\nlanguage=\none_per_game=0\n')
    const before = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:S (3)', 'menu:Show results (3)', 'cancel', 'cancel'])
    expect(menus(before).flatMap((m) => m.items).filter((i) => i.includes('Super Game'))).toHaveLength(3)
    runApp(['menu:Find duplicates', 'menu:One per game in Find a game: off', 'menu:Back'])
    expect(readFileSync(join(cardDir(), 'duplicates.conf'), 'utf8')).toContain('one_per_game=1')
    // The last search survives until the handheld restarts (it lives in /dev/shm): a restart is simulated.
    rmSync(join(fs, 'dev/shm/rk3326-studio-find-state'), { force: true })
    const after = runApp(['menu:Find a game', 'menu:Type letters to search', 'menu:S (1)', 'menu:Show results (1)', 'cancel', 'cancel'])
    // With the switch on, the letter S counts only the copy to keep; then its results show it.
    expect(menus(after).find((m) => m.text.startsWith('Press a letter'))!.items).toContain('S (1)')
    // Find a game shows the names without their extension, and the kept copy is the only one listed.
    const results = menus(after).flatMap((m) => m.items).filter((i) => i.includes('Super Game'))
    expect(results).toEqual(['  1. Super Game (USA)'])
  })

  it('asks for the region and then the language when the card has no answer, and keeps both', () => {
    superGameCard()
    rmSync(join(cardDir(), 'duplicates.conf'))
    const r = runApp(['menu:Find duplicates', 'menu:USA', 'menu:English', 'menu:Find copies in all consoles', `menu:${GROUP}`, 'ok', 'cancel', 'cancel', 'menu:Back'])
    expect(menus(r).some((m) => m.text.startsWith('Region first'))).toBe(true)
    expect(menus(r).some((m) => m.text.startsWith('Language first'))).toBe(true)
    const conf = readFileSync(join(cardDir(), 'duplicates.conf'), 'utf8')
    expect(conf).toContain('region=USA')
    expect(conf).toContain('language=English')
    expect(readText()).toContain('Keep (suggested): Super Game (USA).sfc')
  })

  it('"No preference" is an answer too: the handheld does not ask again', () => {
    superGameCard(() => {}, '')
    rmSync(join(cardDir(), 'duplicates.conf'))
    const r = runApp(['menu:Find duplicates', 'menu:No preference', 'menu:No preference', 'menu:Back'])
    expect(menus(r).filter((m) => m.text.startsWith('Region first') || m.text.startsWith('Language first'))).toHaveLength(2)
    const again = runApp(['menu:Find duplicates', 'menu:Back'])
    expect(menus(again).some((m) => m.text.startsWith('Region first') || m.text.startsWith('Language first'))).toBe(false)
  })

  it('the computer settings give the region and the language, and the handheld does not ask', () => {
    superGameCard(() => {}, '')
    rmSync(join(cardDir(), 'duplicates.conf'))
    put('roms/rk3326-studio/settings.conf', formatSettings(DEFAULT_SETTINGS, false, {}, [], undefined, 1, null, 'technical', false, { region: 'Japan', language: 'French' }))
    const r = runApp(['menu:Find duplicates', 'menu:Find copies in all consoles', `menu:${GROUP}`, 'ok', 'cancel', 'cancel', 'menu:Back'])
    expect(menus(r).some((m) => m.text.startsWith('Region first') || m.text.startsWith('Language first'))).toBe(false)
    expect(readText()).toContain('Keep (suggested): Super Game (Japan).sfc')
  })

  it('the language comes before the region: a copy whose name says the language is the one kept', () => {
    standardCard()
    game('snes', 'Lang Game (USA).sfc')
    game('snes', 'Lang Game (En,Fr).sfc')
    put('roms/snes/gamelist.xml', gamelistXml(['Lang Game (USA).sfc', 'Lang Game (En,Fr).sfc']))
    put('roms/rk3326-studio/duplicates.conf', 'region=USA\nlanguage=French\none_per_game=0\n')
    runApp(['menu:Find duplicates', 'menu:Find copies in all consoles', 'menu:1. Lang Game (2 copies, Super Nintendo)', 'ok', 'cancel', 'cancel', 'menu:Back'])
    expect(readText()).toContain('Keep (suggested): Lang Game (En,Fr).sfc')
  })

  it('a region or a language the lists do not have is not used: the handheld asks, and writes the answer', () => {
    superGameCard(() => {}, '')
    put('roms/rk3326-studio/duplicates.conf', 'region=Narnia\nlanguage=Klingon\none_per_game=0\n')
    runApp(['menu:Find duplicates', 'menu:Japan', 'menu:Spanish', 'menu:Back'])
    const conf = readFileSync(join(cardDir(), 'duplicates.conf'), 'utf8')
    expect(conf).toContain('region=Japan')
    expect(conf).toContain('language=Spanish')
    expect(conf).not.toContain('Narnia')
    expect(conf).not.toContain('Klingon')
  })

})

describe.skipIf(!linux)('the start-up stage that makes the change', () => {
  const ORIGINAL = gamelistXml(['Super Game (USA).sfc', 'Super Game (Europe).sfc', 'Super Game (Japan).sfc'])

  function setUp(): void {
    superGameCard()
    put('roms/snes/gamelist.xml', ORIGINAL)
  }

  it('hides the game in its gamelist, records it, keeps a copy of the list, and does it once', () => {
    setUp()
    request([['put', 'home', 'snes', 'Super Game (Europe).sfc']])
    expect(runBoot(['apply-duplicates'])).toBe(0)
    const hidden = readFileSync(gamelistOf('snes'), 'utf8')
    expect(hidden.match(/<hidden>true<\/hidden>/g)?.length).toBe(1)
    expect(hidden).toContain('<path>./Super Game (Europe).sfc</path>')
    expect(readFileSync(recordFile(), 'utf8')).toContain('P\thome\tsnes\tSuper Game (Europe).sfc\t')
    expect(readdirSync(join(cardDir(), 'duplicates-backup'))).toHaveLength(1)
    expect(existsSync(requestFile())).toBe(false)
    expect(runBoot(['apply-duplicates'])).toBe(0)
    expect(readFileSync(gamelistOf('snes'), 'utf8')).toBe(hidden)
  })

  it('bringing back gives back exactly the same bytes', () => {
    setUp()
    request([['put', 'home', 'snes', 'Super Game (Europe).sfc']])
    runBoot(['apply-duplicates'])
    request([['back', 'home', 'snes', 'Super Game (Europe).sfc']])
    expect(runBoot(['apply-duplicates'])).toBe(0)
    expect(readFileSync(gamelistOf('snes'), 'utf8')).toBe(ORIGINAL)
    expect(readIfThere(recordFile())).not.toContain('Super Game (Europe).sfc')
  })

  it('a stop at each step is safe: the next start finishes with the same result', () => {
    for (const step of ['record', 'gamelist', 'request']) {
      setUp()
      request([['put', 'home', 'snes', 'Super Game (Europe).sfc']])
      expect(runBoot(['apply-duplicates'], { RK3326_STUDIO_TEST_STOP: step })).toBe(99)
      expect(runBoot(['apply-duplicates'])).toBe(0)
      const text = readFileSync(gamelistOf('snes'), 'utf8')
      expect(text.match(/<hidden>true<\/hidden>/g)?.length, `after a stop at ${step}`).toBe(1)
      expect(readFileSync(recordFile(), 'utf8').match(/^P\t/gm)?.length, `record after a stop at ${step}`).toBe(1)
      expect(existsSync(requestFile()), `request after a stop at ${step}`).toBe(false)
      rmSync(cardDir(), { recursive: true, force: true })
      rmSync(join(fs, 'roms/snes/gamelist.xml'), { force: true })
    }
  })

  it('a copy with a save is refused at the start, and the list is not changed', () => {
    setUp()
    game('snes', 'Super Game (Japan).srm')
    request([['put', 'home', 'snes', 'Super Game (Japan).sfc']])
    runBoot(['apply-duplicates'])
    expect(readFileSync(gamelistOf('snes'), 'utf8')).toBe(ORIGINAL)
    expect(readFileSync(join(cardDir(), 'handheld-changes.txt'), 'utf8')).toContain('it has a save')
  })

  it('names with quotes, dollar signs and spaces are put away and brought back exactly', () => {
    const odd = 'Sonic\'s "Party" $pecial (Europe).sfc'
    superGameCard(() => {
      game('snes', odd)
      put('roms/snes/gamelist.xml', gamelistXml(['Super Game (USA).sfc', odd]))
    })
    const original = readFileSync(gamelistOf('snes'), 'utf8')
    request([['put', 'home', 'snes', odd]])
    runBoot(['apply-duplicates'])
    expect(readFileSync(gamelistOf('snes'), 'utf8')).toContain('<hidden>true</hidden>')
    expect(readFileSync(gamelistOf('snes'), 'utf8')).toContain('Sonic&apos;s &quot;Party&quot; $pecial (Europe).sfc')
    request([['back', 'home', 'snes', odd]])
    runBoot(['apply-duplicates'])
    expect(readFileSync(gamelistOf('snes'), 'utf8')).toBe(original)
  })

  it('a game the user had already hidden is left as it is, and is not recorded', () => {
    setUp()
    put('roms/snes/gamelist.xml', gamelistXml(['Super Game (USA).sfc', 'Super Game (Europe).sfc'], ['Super Game (Europe).sfc']))
    const before = readFileSync(gamelistOf('snes'), 'utf8')
    request([['put', 'home', 'snes', 'Super Game (Europe).sfc'], ['back', 'home', 'snes', 'Super Game (Europe).sfc']])
    runBoot(['apply-duplicates'])
    expect(readFileSync(gamelistOf('snes'), 'utf8')).toBe(before)
    expect(readIfThere(recordFile())).not.toContain('Super Game (Europe).sfc')
  })

  it('a game that is not on the card is not put away, and the request line is used up', () => {
    setUp()
    request([['put', 'home', 'snes', 'Gone Game (USA).sfc']])
    expect(runBoot(['apply-duplicates'])).toBe(0)
    expect(readFileSync(gamelistOf('snes'), 'utf8')).toBe(ORIGINAL)
    expect(readFileSync(join(cardDir(), 'handheld-changes.txt'), 'utf8')).toContain('no such game on the card')
    expect(existsSync(requestFile())).toBe(false)
  })

  it('a line for the second games card waits in the request while that card is not there', () => {
    setUp()
    request([['put', 'other', 'snes', 'Super Game (Europe).sfc'], ['put', 'home', 'snes', 'Super Game (Japan).sfc']])
    runBoot(['apply-duplicates'])
    expect(readFileSync(requestFile(), 'utf8')).toBe('put\tother\tsnes\tSuper Game (Europe).sfc\n')
    expect(readFileSync(gamelistOf('snes'), 'utf8')).toContain('<path>./Super Game (Japan).sfc</path>')
  })

  it('removing the app brings back every game it put away, and the lists are as they were', () => {
    setUp()
    request([['put', 'home', 'snes', 'Super Game (Europe).sfc'], ['put', 'home', 'snes', 'Super Game (Japan).sfc']])
    runBoot(['apply-duplicates'])
    expect(runBoot(['undo'])).toBe(0)
    expect(readFileSync(gamelistOf('snes'), 'utf8')).toBe(ORIGINAL)
    expect(readIfThere(recordFile())).not.toMatch(/^P\t/m)
  })
})

describe.skipIf(!linux)('the index that the duplicate groups read', () => {
  it('each game row has its size and a save flag', () => {
    superGameCard(() => game('snes', 'Super Game (Japan).srm'))
    runApp(['menu:Find a game', 'cancel'])
    const rows = index().split('\n').filter((l) => l.startsWith('G\thome\tsnes\tSuper Game'))
    expect(rows.find((l) => l.includes('(Japan).sfc'))!.split('\t').slice(5, 7)).toEqual(['0', '1'])
    expect(rows.find((l) => l.includes('(USA).sfc'))!.split('\t').slice(5, 7)).toEqual(['0', '0'])
    expect(index().split('\n')[0]).toBe('H\trk3326-studio-find\t4')
  })

  it('a name with a tab is listed, but its size and save are unknown, so it is never grouped', () => {
    standardCard()
    game('snes', 'Tab\tGame (USA).sfc')
    game('snes', 'Tab\tGame (Europe).sfc')
    runApp(['menu:Find a game', 'cancel'])
    const rows = index().split('\n').filter((l) => l.startsWith('G\thome\tsnes\tTab'))
    expect(rows).toHaveLength(2)
    for (const row of rows) expect(row.split('\t').slice(5, 7)).toEqual(['-', '-'])
    const r = runApp(['menu:Find duplicates', 'menu:Find copies in all consoles'])
    expect(texts(r).join('\n')).toContain('No copies of the same game were found.')
  })

  it('a name split by a line break is left out, with a note, and is never grouped', () => {
    standardCard()
    game('snes', 'Line\nBreak (USA).sfc')
    runApp(['menu:Find a game', 'cancel'])
    // The listing reads names one by one, so the name is seen whole and left out (not split into two games).
    expect(index().split('\n').filter((l) => l.startsWith('G\thome\tsnes\tLine') || l.startsWith('G\thome\tsnes\tBreak'))).toEqual([])
    expect(index()).toContain('have a line break in the name')
  })

  it('10,000 games: the groups are found in one pass, and the time is written down', () => {
    const big = bigLibrary()
    for (const g of big) {
      mkdirSync(join(fs, 'roms', g.console), { recursive: true })
      writeFileSync(join(fs, 'roms', g.console, g.file), '')
    }
    const started = Date.now()
    const r = runApp(['menu:Find duplicates', 'menu:Find copies in all consoles', 'cancel', 'cancel', 'menu:Back'])
    const seconds = (Date.now() - started) / 1000
    expect(r.status).toBe(0)
    expect(index().split('\n').filter((l) => l.startsWith('G\t')).length).toBe(10000)
    writeFileSync(join(base, 'timing.txt'), `${seconds.toFixed(1)} s for 10,000 games, all consoles, whole app run\n`)
    console.log(`10,000 games, whole app run: ${seconds.toFixed(1)} s`)
    expect(seconds).toBeLessThan(120)
  }, 240000)

  it('10,000 games: the grouping program alone is timed, and finds 3,000 groups', () => {
    const big = bigLibrary()
    const rows = ['H\trk3326-studio-find\t2', ...big.map((g) => ['G', 'home', g.console, g.file, g.file, '1000', '0'].join('\t'))]
    const idx = join(base, 'big-index.tsv')
    writeFileSync(idx, rows.join('\n') + '\n')
    const started = Date.now()
    const run = spawnSync('awk', ['-F\t', '-v', 'PREF=', `${duplicateTablesAwk()}\n${duplicateGroupsAwk()}`, idx], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } })
    const ms = Date.now() - started
    expect(run.status).toBe(0)
    expect(run.stdout.split('\n').filter((l) => l.startsWith('D\t')).length).toBe(3000)
    writeFileSync(join(base, 'timing-awk.txt'), `${ms} ms for the grouping over 10,000 rows\n`)
    console.log(`grouping over 10,000 rows: ${ms} ms`)
  })
})

/** 10 consoles of 1,000 games, each a real console folder that takes .zip games. In each console, 300 pairs of copies
 *  (USA and Europe) and 400 games with names of their own. */
const BIG_CONSOLES = ['snes', 'nes', 'gba', 'gb', 'gbc', 'genesis', 'gamegear', 'atari2600', 'atarilynx', 'n64']
function bigLibrary(): { console: string; file: string }[] {
  const out: { console: string; file: string }[] = []
  for (const console of BIG_CONSOLES) {
    for (let g = 0; g < 1000; g++) {
      if (g < 600) out.push({ console, file: `Game ${console} ${g >> 1} (${g % 2 === 0 ? 'USA' : 'Europe'}).zip` })
      else out.push({ console, file: `Unique ${console} ${g} (Japan).zip` })
    }
  }
  return out
}
