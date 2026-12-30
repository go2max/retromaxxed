import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  makeRunner,
  nameProblem,
  outcomeWords,
  parseNmcliValue,
  MAC_READ_TIMEOUT_MS,
  READ_TIMEOUT_MS,
  parseWindowsProfile,
  PendingPasswords,
  readComputerPassword,
  type PasswordRunner,
  type ReadOutcome
} from '../src/core/computer-password'
import { KeptStore, type KeyVault } from '../src/core/known-networks'
import { wifiActions, type ComputerOptions } from '../src/main/tools/wifi-file'
import type { ToolContext } from '../src/core/tool-types'
import type { Drive } from '../src/core/types'

// Obviously made-up text. It is not a real password or key, and it never leaves this file.
const MADE_UP_NAME = 'Made Up Network'
const MADE_UP_PASS = 'made-up-example'
const ODD_NAMES = ['Café Made 📶 Net', 'Net (x) & y: one', "Net's #1", '日本 made up']

let root: string
let fakeScript: string
let logFile: string
let savedMode: string | undefined

/**
 * One fake program for all four names. It is run with node, so it works the same on Windows. It writes each call's
 * arguments to a log, so tests can check the exact argument arrays. FAKE_MODE picks what it prints.
 */
const FAKE_SOURCE = `
import { appendFileSync } from 'node:fs'
const [, , prog, ...args] = process.argv
appendFileSync(process.env.FAKE_LOG, JSON.stringify({ prog, args }) + '\\n')
const mode = process.env.FAKE_MODE || ''
const out = (text, code = 0) => { process.stdout.write(text); process.exitCode = code }
const PASS = 'made-up-example'
const WIN_EN = [
  'Profile Information', '-------------------', '    Version                : 1', '    Name                   : Made Up Network', '',
  'Connectivity settings', '---------------------', '    Number of SSIDs        : 1', '    Network type           : Infrastructure', '',
  'Security settings', '-----------------', '    Authentication         : WPA2-Personal', '    Cipher                 : CCMP',
  '    Security key           : Present', '    Key Content            : ' + PASS, '',
  'Cost settings', '-------------', '    Cost                   : Unrestricted', ''
].join('\\r\\n')
const WIN_FR = [
  'Informations sur le profil', '---------------------------', '    Version                : 1', '    Nom                    : Made Up Network', '',
  'Paramètres de connectivité', '---------------------------', '    Nombre de SSID         : 1', '',
  'Paramètres de sécurité', '-----------------------', '    Authentification       : WPA2-Personnel', '    Chiffrement            : CCMP',
  '    Clé de sécurité        : Présente', '    Contenu de la clé      : ' + PASS, ''
].join('\\r\\n')
if (mode === 'hang') setTimeout(() => {}, 60000)
else if (mode === 'big') process.stdout.write('x'.repeat(40000))
else if (prog === 'security') {
  if (mode === 'ok') out(PASS + '\\n')
  else if (mode === 'nonl') out(PASS)
  else if (mode === 'refused') out('', 128)
  else if (mode === 'leak') { process.stderr.write('leaked ' + PASS + '\\n'); out('', 1) }
  else out('', 44)
} else if (prog === 'netsh') {
  if (mode === 'ok') out(WIN_EN)
  else if (mode === 'fr') out(WIN_FR)
  else if (mode === 'enterprise') out(WIN_EN.replace('WPA2-Personal', 'WPA2-Enterprise').replace(/    Security key .*\\r\\n.*Key Content.*\\r\\n/, '    Security key           : Absent\\r\\n'))
  else if (mode === 'open') out(WIN_EN.replace('WPA2-Personal', 'Open').replace(/    Security key .*\\r\\n.*Key Content.*\\r\\n/, '    Security key           : Absent\\r\\n'))
  else if (mode === 'two-auth') out(WIN_EN + 'Other settings\\r\\n--------------\\r\\n    Authentication         : WPA\\r\\n    Cipher                 : TKIP\\r\\n')
  else if (mode === 'leak') { process.stderr.write('leaked ' + PASS + '\\n'); out('', 1) }
  else out('The profile is not found.\\n', 1)
} else if (prog === 'nmcli') {
  if (mode === 'ok') out(PASS + '\\n')
  else if (mode === 'colon') out('made\\\\:up-example\\n')
  else if (mode === 'empty') out('\\n')
  else if (mode === 'leak') { process.stderr.write('leaked ' + PASS + '\\n'); out('', 10) }
  else out('', 10)
} else if (prog === 'iwgetid') {
  if (mode === 'ok' || mode === 'refused' || mode === 'nonl') out('Made Up Network\\n')
  else out('', 1)
}
`

/** The app's own limit. Only the test that hangs on purpose uses a short one: a busy computer needs longer than that to start a program. */
function runnerFor(limitMs = READ_TIMEOUT_MS): PasswordRunner {
  const real = makeRunner(limitMs, 8192)
  return (file, args) => {
    const base = /[^\\/]+$/.exec(file)?.[0] ?? file
    const prog = base.replace(/\.exe$/, '')
    return real(process.execPath, [fakeScript, prog, ...args])
  }
}

function setMode(mode: string) {
  process.env.FAKE_MODE = mode
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-computer-pass-'))
  fakeScript = join(root, 'fake-program.mjs')
  logFile = join(root, 'calls.log')
  await writeFile(fakeScript, FAKE_SOURCE)
  savedMode = process.env.FAKE_MODE
  process.env.FAKE_LOG = logFile
})

afterEach(async () => {
  if (savedMode === undefined) delete process.env.FAKE_MODE
  else process.env.FAKE_MODE = savedMode
  delete process.env.FAKE_LOG
  await rm(root, { recursive: true, force: true })
})

async function calls(): Promise<Array<{ prog: string; args: string[] }>> {
  const text = await readFile(logFile, 'utf8').catch(() => '')
  return text
    .split('\n')
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l) as { prog: string; args: string[] })
}

const WIN_ENV = { SystemRoot: 'C:\\Windows' }

describe('Windows profile reading (by layout, not by words)', () => {
  it('reads the key from the security section in English', () => {
    const text = 'Profile Information\r\n-------------------\r\n    Name : Made Up Network\r\n\r\nSecurity settings\r\n-----------------\r\n    Authentication : WPA2-Personal\r\n    Cipher : CCMP\r\n    Security key : Present\r\n    Key Content : made-up-example\r\n'
    expect(parseWindowsProfile(text)).toEqual({ status: 'found', pass: MADE_UP_PASS })
  })

  it('reads the same layout in another language', () => {
    const text = 'Informations\n------------\n    Nom : Made Up Network\n\nParamètres\n----------\n    Authentification : WPA2-Personnel\n    Chiffrement : CCMP\n    Clé de sécurité : Présente\n    Contenu : made-up-example\n'
    expect(parseWindowsProfile(text)).toEqual({ status: 'found', pass: MADE_UP_PASS })
  })

  it('keeps a colon inside the key', () => {
    const text = 'Security settings\n-----------------\n    Authentication : WPA2-Personal\n    Cipher : CCMP\n    Security key : Present\n    Key Content : made:up-example\n'
    expect(parseWindowsProfile(text)).toEqual({ status: 'found', pass: 'made:up-example' })
  })

  it('says company for an enterprise profile and no-shared-password for open', () => {
    const enterprise = 'Security settings\n-----------------\n    Authentication : WPA2-Enterprise\n    Cipher : CCMP\n    Security key : Absent\n'
    const open = 'Security settings\n-----------------\n    Authentication : Open\n    Cipher : None\n    Security key : Absent\n'
    expect(parseWindowsProfile(enterprise)).toEqual({ status: 'company' })
    expect(parseWindowsProfile(open)).toEqual({ status: 'no-shared-password' })
  })

  it('is unsure when the layout is not the one it knows', () => {
    const extra = 'Security settings\n-----------------\n    Authentication : WPA2-Personal\n    Cipher : CCMP\n    Security key : Present\n    Key Content : made-up-example\n    Other : x\n'
    const twoAuth = 'A\n-\n    Authentication : WPA2-Personal\n    Cipher : CCMP\n    Security key : Present\n    Key Content : made-up-example\n\nB\n-\n    Authentication : WPA\n    Cipher : TKIP\n'
    const noDashes = '    Authentication : WPA2-Personal\n    Cipher : CCMP\n    Security key : Present\n    Key Content : made-up-example\n'
    const emptyKey = 'Security settings\n-----------------\n    Authentication : WPA2-Personal\n    Cipher : CCMP\n    Security key : Present\n    Key Content :\n'
    const oddLine = 'Security settings\n-----------------\n    Authentication : WPA2-Personal\n    a line without a colon\n    Cipher : CCMP\n    Security key : Present\n    Key Content : made-up-example\n'
    for (const text of [extra, twoAuth, noDashes, emptyKey, oddLine, '']) expect(parseWindowsProfile(text)).toEqual({ status: 'unsure' })
  })
})

describe('answers as real computers give them', () => {
  const pairs = (words: string[]) =>
    `Settings\n--------\n    ${words[0]} : WPA2-Personal\n    ${words[1]} : CCMP\n    ${words[0]} : WPA2-Personal\n    ${words[1]} : GCMP\n    ${words[2]} : x\n    ${words[3]} : made-up-example\n`

  it('Windows lists two ciphers on many PCs, in any language', () => {
    expect(parseWindowsProfile(pairs(['Authentication', 'Cipher', 'Security key', 'Key Content']))).toEqual({ status: 'found', pass: 'made-up-example' })
    expect(parseWindowsProfile(pairs(['Authentifizierung', 'Verschl', 'Sicherheitsschl', 'Schl']))).toEqual({ status: 'found', pass: 'made-up-example' })
  })
  it('two ciphers without a key line: no shared password', () => {
    const text = 'S\n---\n    A : WPA2-Personal\n    C : CCMP\n    A : WPA2-Personal\n    C : GCMP\n    K : Absent\n'
    expect(parseWindowsProfile(text)).toEqual({ status: 'no-shared-password' })
  })
  it('a Windows key with other than plain characters may have been read wrongly: unsure', () => {
    const text = pairs(['A', 'C', 'K', 'V']).replace('made-up-example', 'made-up-\ufffdxample')
    expect(parseWindowsProfile(text)).toEqual({ status: 'unsure' })
  })
  it('a Mac answer in hex digits that spells special characters is unsure, other hex digits are a password', async () => {
    const hex = Buffer.from('made-up-\u00fc', 'utf8').toString('hex')
    const mac = (stdout: string) => readComputerPassword('darwin', 'Made Up', async () => ({ code: 0, stdout, timedOut: false, tooBig: false }))
    expect(await mac(`${hex}\n`)).toEqual({ status: 'unsure' })
    expect(await mac('0123456789\n')).toEqual({ status: 'found', pass: '0123456789' })
    expect(await mac('made-up-example\n')).toEqual({ status: 'found', pass: 'made-up-example' })
  })
  it('a Mac waits long enough for the person to answer the system', () => {
    expect(MAC_READ_TIMEOUT_MS).toBeGreaterThanOrEqual(60_000)
  })
})

describe('Linux and name rules', () => {
  it('unescapes the one value nmcli prints, and reads an empty answer as no shared password', () => {
    expect(parseNmcliValue('made\\:up-example\n')).toEqual({ status: 'found', pass: 'made:up-example' })
    expect(parseNmcliValue('\n')).toEqual({ status: 'no-shared-password' })
    expect(parseNmcliValue('a\nb\n')).toEqual({ status: 'unsure' })
  })

  it('refuses a name that starts with a dash, a double quote, or is too long', () => {
    expect(nameProblem('-made')).toMatch(/dash/)
    expect(nameProblem('made "up"')).not.toBeNull()
    expect(nameProblem('x'.repeat(33))).not.toBeNull()
    expect(nameProblem('')).not.toBeNull()
  })

  it('accepts the odd names the importer takes', () => {
    for (const name of ODD_NAMES) expect(nameProblem(name)).toBeNull()
  })

  it('no outcome sentence contains a password or a name', () => {
    const outcomes: ReadOutcome[] = [
      { status: 'refused' },
      { status: 'not-found' },
      { status: 'no-shared-password' },
      { status: 'company' },
      { status: 'unreadable' },
      { status: 'unsure' }
    ]
    for (const o of outcomes) expect(outcomeWords(o)).not.toContain(MADE_UP_PASS)
  })
})

describe('the three programs, run as fake programs', () => {
  it('macOS: exact arguments as an array, and a found password', async () => {
    setMode('ok')
    const name = ODD_NAMES[1]!
    expect(await readComputerPassword('darwin', name, runnerFor())).toEqual({ status: 'found', pass: MADE_UP_PASS })
    const [call] = await calls()
    expect(call).toEqual({ prog: 'security', args: ['find-generic-password', '-D', 'AirPort network password', '-a', name, '-w'] })
  })

  it('macOS: refusal (128), not found (44), no newline, and output too big', async () => {
    setMode('refused')
    expect(await readComputerPassword('darwin', MADE_UP_NAME, runnerFor())).toEqual({ status: 'refused' })
    setMode('notfound')
    expect(await readComputerPassword('darwin', MADE_UP_NAME, runnerFor())).toEqual({ status: 'not-found' })
    setMode('nonl')
    expect(await readComputerPassword('darwin', MADE_UP_NAME, runnerFor())).toEqual({ status: 'unsure' })
    setMode('big')
    expect(await readComputerPassword('darwin', MADE_UP_NAME, runnerFor())).toEqual({ status: 'unreadable' })
  })

  it('macOS: a time-out is unreadable, and stops in about the limit', async () => {
    setMode('hang')
    const started = Date.now()
    expect(await readComputerPassword('darwin', MADE_UP_NAME, runnerFor(400))).toEqual({ status: 'unreadable' })
    expect(Date.now() - started).toBeLessThan(5000)
  })

  it('Windows: full path under SystemRoot, and a found password in English and in French', async () => {
    setMode('ok')
    expect(await readComputerPassword('win32', ODD_NAMES[0]!, runnerFor(), WIN_ENV)).toEqual({ status: 'found', pass: MADE_UP_PASS })
    setMode('fr')
    expect(await readComputerPassword('win32', MADE_UP_NAME, runnerFor(), WIN_ENV)).toEqual({ status: 'found', pass: MADE_UP_PASS })
    const seen = await calls()
    expect(seen.every((c) => c.prog === 'netsh')).toBe(true)
    expect(seen[0]!.args).toEqual(['wlan', 'show', 'profile', `name=${ODD_NAMES[0]}`, 'key=clear'])
  })

  it('Windows: not found, company, and open networks', async () => {
    setMode('notfound')
    expect(await readComputerPassword('win32', MADE_UP_NAME, runnerFor(), WIN_ENV)).toEqual({ status: 'not-found' })
    setMode('enterprise')
    expect(await readComputerPassword('win32', MADE_UP_NAME, runnerFor(), WIN_ENV)).toEqual({ status: 'company' })
    setMode('open')
    expect(await readComputerPassword('win32', MADE_UP_NAME, runnerFor(), WIN_ENV)).toEqual({ status: 'no-shared-password' })
    setMode('two-auth')
    expect(await readComputerPassword('win32', MADE_UP_NAME, runnerFor(), WIN_ENV)).toEqual({ status: 'unsure' })
  })

  it('Linux: exact arguments, the colon case, empty answer, not found, and time-out', async () => {
    setMode('colon')
    expect(await readComputerPassword('linux', 'Net (x) & y: one', runnerFor())).toEqual({ status: 'found', pass: 'made:up-example' })
    const [call] = await calls()
    expect(call).toEqual({ prog: 'nmcli', args: ['-s', '-g', '802-11-wireless-security.psk', 'connection', 'show', 'Net (x) & y: one'] })
    setMode('empty')
    expect(await readComputerPassword('linux', MADE_UP_NAME, runnerFor())).toEqual({ status: 'no-shared-password' })
    setMode('notfound')
    expect(await readComputerPassword('linux', MADE_UP_NAME, runnerFor())).toEqual({ status: 'not-found' })
    setMode('hang')
    expect(await readComputerPassword('linux', MADE_UP_NAME, runnerFor(400))).toEqual({ status: 'unreadable' })
  })

  it('odd names reach each program as one argument, never through a shell', async () => {
    setMode('notfound')
    for (const name of ODD_NAMES) await readComputerPassword('linux', name, runnerFor(400))
    const seen = await calls()
    expect(seen.map((c) => c.args.at(-1))).toEqual(ODD_NAMES)
  })

  it('a refused name runs no program at all', async () => {
    expect(await readComputerPassword('linux', '-rf', runnerFor())).toEqual({ status: 'unsure' })
    expect(await calls()).toEqual([])
  })

  it('no argument and no log ever holds the password, and a leak on purpose is caught', async () => {
    setMode('ok')
    await readComputerPassword('darwin', MADE_UP_NAME, runnerFor())
    setMode('leak')
    const leaked = [
      await readComputerPassword('darwin', MADE_UP_NAME, runnerFor()),
      await readComputerPassword('win32', MADE_UP_NAME, runnerFor(), WIN_ENV),
      await readComputerPassword('linux', MADE_UP_NAME, runnerFor())
    ]
    expect(JSON.stringify(leaked)).not.toContain(MADE_UP_PASS)
    expect(JSON.stringify(await calls())).not.toContain(MADE_UP_PASS)
    const log = await readFile(logFile, 'utf8').catch(() => '')
    expect(log).not.toContain(MADE_UP_PASS)
  })
})

describe('the action: one press, filled by token, never shown', () => {
  let card: string
  let drive: Drive

  function fakeVault(): KeyVault {
    const xor = (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a))
    return {
      problem: () => null,
      seal: (text) => xor(Buffer.from(text, 'utf8')),
      open: (sealed) => xor(sealed).toString('utf8')
    }
  }

  function computer(platform: string, pending = new PendingPasswords(() => 1000)): ComputerOptions {
    return { platform, run: runnerFor(), env: WIN_ENV, pending }
  }

  function contextWith(records: Array<Record<string, unknown>>): ToolContext {
    return {
      drive,
      vault: root,
      signal: new AbortController().signal,
      progress: () => undefined,
      change: async (task) => task(),
      record: async (entry) => {
        records.push({ ...entry })
      },
      askSave: async () => null,
      askOpen: async () => []
    }
  }

  beforeEach(async () => {
    card = join(root, 'EASYROMS')
    await mkdir(join(card, 'tools'), { recursive: true })
    drive = {
      id: 'test-card',
      name: 'Test card',
      size: 32_000_000_000,
      bus: 'usb',
      removable: true,
      system: false,
      partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: card }]
    }
  })

  it('reads the name here, returns only a token, and writes the card with the password', async () => {
    setMode('ok')
    const pending = new PendingPasswords(() => 1000)
    const kept = new KeptStore(join(root, 'kept.bin'), fakeVault(), () => 1)
    const actions = wifiActions(async () => kept, computer('linux', pending))
    const records: Array<Record<string, unknown>> = []
    const answer = await actions.fromComputer!(contextWith(records), {})
    expect(answer).toMatchObject({ status: 'filled', name: MADE_UP_NAME })
    expect(JSON.stringify(answer)).not.toContain(MADE_UP_PASS)
    const token = (answer as { token: string }).token
    expect(token).toMatch(/^[0-9a-f]{16}$/)

    const written = await actions.write!(contextWith(records), { computerToken: token, keep: false })
    expect(written).toMatchObject({ status: 'done', keep: 'none' })
    expect(JSON.stringify(written)).not.toContain(MADE_UP_PASS)
    expect(await readFile(join(card, 'tools', 'wifikeyfile.txt'), 'utf8')).toContain(MADE_UP_PASS)
    expect(JSON.stringify(records)).not.toContain(MADE_UP_PASS)
    // Used once: the token is dropped after the write.
    expect(await actions.write!(contextWith(records), { computerToken: token })).toMatchObject({ status: 'refused' })
  })

  it('keeps only when the tick is on', async () => {
    setMode('ok')
    const kept = new KeptStore(join(root, 'kept.bin'), fakeVault(), () => 1)
    const pending = new PendingPasswords(() => 1000)
    const actions = wifiActions(async () => kept, computer('linux', pending))
    const token = (await actions.fromComputer!(contextWith([]), { name: MADE_UP_NAME })) as { token: string }
    expect(await actions.write!(contextWith([]), { computerToken: token.token, keep: false })).toMatchObject({ keep: 'none' })
    expect(await kept.list()).toMatchObject({ status: 'none' })

    await rm(join(card, 'tools', 'wifikeyfile.txt'), { force: true })
    const again = (await actions.fromComputer!(contextWith([]), { name: MADE_UP_NAME })) as { token: string }
    const answer = await actions.write!(contextWith([]), { computerToken: again.token, keep: true })
    expect(answer).toMatchObject({ status: 'done', keep: 'kept' })
    expect(JSON.stringify(answer)).not.toContain(MADE_UP_PASS)
  })

  it('asks for a name when this computer does not say which network it is on', async () => {
    setMode('iwgetid-none')
    const actions = wifiActions(async () => new KeptStore(join(root, 'k.bin'), fakeVault(), () => 1), computer('linux'))
    const answer = await actions.fromComputer!(contextWith([]), {})
    expect(answer).toMatchObject({ status: 'needs-name' })
    expect(JSON.stringify(answer)).not.toContain(MADE_UP_PASS)
  })

  it('a refusal, a missing network, and a bad name change nothing and say one plain sentence', async () => {
    const actions = wifiActions(async () => new KeptStore(join(root, 'k.bin'), fakeVault(), () => 1), computer('darwin'))
    setMode('refused')
    expect(await actions.fromComputer!(contextWith([]), { name: MADE_UP_NAME })).toMatchObject({ status: 'refused', message: expect.stringMatching(/Nothing was changed/) })
    setMode('notfound')
    expect(await actions.fromComputer!(contextWith([]), { name: MADE_UP_NAME })).toMatchObject({ status: 'refused' })
    expect(await actions.fromComputer!(contextWith([]), { name: '-x' })).toMatchObject({ status: 'refused' })
    expect(await readdir(card)).toEqual(['tools'])
  })

  it('a token expires after ten minutes, a new read replaces the old token, and a bad token is refused', async () => {
    setMode('ok')
    let now = 1000
    const pending = new PendingPasswords(() => now)
    const actions = wifiActions(async () => new KeptStore(join(root, 'k.bin'), fakeVault(), () => 1), computer('darwin', pending))
    const first = (await actions.fromComputer!(contextWith([]), { name: MADE_UP_NAME })) as { token: string }
    const second = (await actions.fromComputer!(contextWith([]), { name: MADE_UP_NAME })) as { token: string }
    expect(await actions.write!(contextWith([]), { computerToken: first.token })).toMatchObject({ status: 'refused' })
    now += 10 * 60_000 + 1
    expect(await actions.write!(contextWith([]), { computerToken: second.token })).toMatchObject({ status: 'refused' })
    expect(await actions.write!(contextWith([]), { computerToken: 'not-a-token' })).toMatchObject({ status: 'refused' })
  })
})
