import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile, lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listChanges, undoChange } from '../src/core/changes'
import { cleanName, currentNetwork, type CommandRunner } from '../src/core/computer-wifi'
import { checkWifiInput, WIFI_FILE_PATH, wifiFileState, wifiFileText, wifiWriteProblem, writeWifiFile } from '../src/core/wifi-file'
import type { Drive } from '../src/core/types'

// Obviously fake words. They are not a real password or key, and never leave this file.
const FAKE_NAME = 'Fake Test Network'
const FAKE_PASS = 'FakeWordsOnly9'

let root: string
let games: string
let drive: Drive

function cardWith(mountPath: string): Drive {
  return {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath }]
  }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-wifi-file-'))
  games = join(root, 'EASYROMS')
  await mkdir(join(games, 'tools'), { recursive: true })
  await mkdir(join(games, 'gba'), { recursive: true })
  await writeFile(join(games, 'gba', 'Fake Game.gba'), 'fake game bytes')
  drive = cardWith(games)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** Every file under the card with its bytes, so "the same as before" is an exact comparison. */
async function snapshot(dir: string, prefix = ''): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    const full = join(dir, entry.name)
    if (entry.isDirectory()) Object.assign(out, await snapshot(full, rel))
    else out[rel] = createHash('sha256').update(await readFile(full)).digest('hex')
  }
  return out
}

/** Every file's text under the card, joined: used to look for the password anywhere on the card. */
async function everythingOnCard(dir: string): Promise<string> {
  let text = ''
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) text += await everythingOnCard(full)
    else text += `\n${entry.name}\n` + (await readFile(full)).toString('latin1')
  }
  return text
}

describe('input the handheld can read', () => {
  it('writes the two lines the firmware documents', () => {
    expect(wifiFileText({ ssid: FAKE_NAME, pass: FAKE_PASS })).toBe(`ssid="${FAKE_NAME}"\npass="${FAKE_PASS}"\n`)
  })

  it('accepts a plain name and password', () => {
    expect(checkWifiInput({ ssid: FAKE_NAME, pass: FAKE_PASS })).toEqual([])
  })

  it('refuses what would break the two lines, and says why', () => {
    expect(checkWifiInput({ ssid: 'a"b', pass: FAKE_PASS })[0]).toMatch(/double quote/)
    expect(checkWifiInput({ ssid: FAKE_NAME, pass: 'Fake"Word9x' })[0]).toMatch(/double quote/)
    expect(checkWifiInput({ ssid: FAKE_NAME, pass: 'Fake\\Word9x' })[0]).toMatch(/backslash/)
    expect(checkWifiInput({ ssid: FAKE_NAME, pass: 'Fake\nWord9x' })[0]).toMatch(/not plain text/)
    expect(checkWifiInput({ ssid: FAKE_NAME, pass: '' })[0]).toMatch(/empty password/)
    expect(checkWifiInput({ ssid: '', pass: FAKE_PASS })[0]).toMatch(/network name/)
    expect(checkWifiInput({ ssid: FAKE_NAME, pass: 'short' })[0]).toMatch(/8 to 63/)
    expect(checkWifiInput({ ssid: FAKE_NAME, pass: ' FakeWords9 ' })[0]).toMatch(/space/)
    expect(checkWifiInput({ ssid: 'x'.repeat(33), pass: FAKE_PASS })[0]).toMatch(/32 bytes/)
  })

  it('never repeats the password in a problem message', () => {
    for (const pass of ['Fake"Word9', 'Fake\\Word9', 'short', ' FakeWords9', '']) {
      for (const line of checkWifiInput({ ssid: 'a"b', pass })) expect(line).not.toContain(pass.trim() || '@@none@@')
    }
  })
})

describe('the file on the card', () => {
  it('is refused when the card has no tools folder yet, and nothing is written', async () => {
    await rm(join(games, 'tools'), { recursive: true })
    const outcome = await writeWifiFile(drive, { ssid: FAKE_NAME, pass: FAKE_PASS })
    expect(outcome.status).toBe('failed')
    expect(await wifiFileState(drive)).toEqual({ kind: 'no-tools' })
    expect(await snapshot(games)).not.toHaveProperty(WIFI_FILE_PATH)
  })

  it('is refused when tools is a link, not a folder', async () => {
    await rm(join(games, 'tools'), { recursive: true })
    await symlink(join(root, 'gba'), join(games, 'tools'))
    expect((await writeWifiFile(drive, { ssid: FAKE_NAME, pass: FAKE_PASS })).status).toBe('failed')
  })

  it('writes the file, and says it is waiting for the handheld', async () => {
    const outcome = await writeWifiFile(drive, { ssid: FAKE_NAME, pass: FAKE_PASS })
    expect(outcome.status).toBe('done')
    expect(await readFile(join(games, WIFI_FILE_PATH), 'utf8')).toBe(`ssid="${FAKE_NAME}"\npass="${FAKE_PASS}"\n`)
    expect(await wifiFileState(drive)).toEqual({ kind: 'waiting' })
  })

  it('shows refused when the handheld left the .nogood file', async () => {
    await writeFile(join(games, 'tools', 'wifikeyfile.txt.nogood'), 'left by the handheld')
    expect(await wifiFileState(drive)).toEqual({ kind: 'refused' })
    // A new file beside the refused one is the one that counts.
    expect((await writeWifiFile(drive, { ssid: 'Fake Test Network', pass: 'x'.repeat(8) })).status).toBe('done')
    expect(await wifiFileState(drive)).toEqual({ kind: 'waiting' })
    expect(await wifiWriteProblem(drive)).toContain('already waiting')
  })

  it('shows "no file" after the handheld has used it, and never says "used" as a fact', async () => {
    await writeWifiFile(drive, { ssid: FAKE_NAME, pass: FAKE_PASS })
    await rm(join(games, WIFI_FILE_PATH))
    expect(await wifiFileState(drive)).toEqual({ kind: 'none' })
  })

  it('undo gives back exactly the game and tool files there were before', async () => {
    // The change system keeps its own record folder (marked undone), so that folder is left out of the comparison.
    const withoutRecords = async () => Object.fromEntries(Object.entries(await snapshot(games)).filter(([p]) => !p.startsWith('.rk3326-studio/')))
    const before = await withoutRecords()
    const outcome = await writeWifiFile(drive, { ssid: FAKE_NAME, pass: FAKE_PASS })
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    expect(await withoutRecords()).not.toEqual(before)
    const undo = await undoChange(drive, outcome.changeId)
    expect(undo.status).toBe('done')
    expect(await withoutRecords()).toEqual(before)
    expect(await listChanges(drive)).toEqual([expect.objectContaining({ state: 'undone' })])
  })

  it('keeps no copy of the password on the card once it is written', async () => {
    const outcome = await writeWifiFile(drive, { ssid: FAKE_NAME, pass: FAKE_PASS })
    expect(outcome.status).toBe('done')
    // Only the file itself holds the password, and only until the handheld has used it.
    const hits = (await everythingOnCard(games)).split(FAKE_PASS).length - 1
    expect(hits).toBe(1)
    if (outcome.status === 'done') {
      const history = await readFile(join(games, '.rk3326-studio', 'history', `${outcome.changeId}.json`), 'utf8')
      expect(history).not.toContain(FAKE_PASS)
    }
  })

  it('removes every copy of the password on undo', async () => {
    const outcome = await writeWifiFile(drive, { ssid: FAKE_NAME, pass: FAKE_PASS })
    if (outcome.status !== 'done') throw new Error('write failed')
    await undoChange(drive, outcome.changeId)
    expect((await everythingOnCard(games)).includes(FAKE_PASS)).toBe(false)
    expect(await listChanges(drive)).toEqual([expect.objectContaining({ state: 'undone' })])
  })

  it('refuses to overwrite a file that is already waiting', async () => {
    await writeFile(join(games, WIFI_FILE_PATH), 'someone else\n')
    expect((await writeWifiFile(drive, { ssid: FAKE_NAME, pass: FAKE_PASS })).status).toBe('failed')
    expect(await readFile(join(games, WIFI_FILE_PATH), 'utf8')).toBe('someone else\n')
  })
})

describe("the computer's network name", () => {
  const fake = (answers: Record<string, string | null>): CommandRunner => async (file) => answers[file] ?? null

  it('reads the name on macOS, and says when it is hidden', async () => {
    const found = await currentNetwork('darwin', fake({ '/usr/sbin/networksetup': 'Current Wi-Fi Network: Fake Test Network\n' }))
    expect(found).toEqual({ status: 'found', name: FAKE_NAME })
    const hidden = await currentNetwork('darwin', fake({ '/usr/sbin/networksetup': 'Current Wi-Fi Network: <redacted>\n' }))
    expect(hidden).toMatchObject({ status: 'hidden' })
    expect(hidden.status === 'hidden' && hidden.message).toMatch(/hides the network name/)
    const none = await currentNetwork('darwin', fake({ '/usr/sbin/networksetup': 'You are not associated with an AirPort network.\n' }))
    expect(none.status).toBe('none')
    expect((await currentNetwork('darwin', fake({}))).status).toBe('unknown')
  })

  it('reads the SSID line on Windows, not the BSSID line, and only when connected', async () => {
    const report = [
      '    Name                   : Wi-Fi',
      '    State                  : connected',
      '    SSID                   : Fake Test Network',
      '    BSSID                  : 00:11:22:33:44:55'
    ].join('\n')
    expect(await currentNetwork('win32', fake({ netsh: report }))).toEqual({ status: 'found', name: FAKE_NAME })
    const off = report.replace('connected', 'disconnected')
    expect((await currentNetwork('win32', fake({ netsh: off }))).status).toBe('none')
    const otherLanguage = '    Name : Wi-Fi\n    BSSID : 00:11:22:33:44:55\n'
    expect((await currentNetwork('win32', fake({ netsh: otherLanguage }))).status).toBe('unknown')
  })

  it('reads iwgetid on Linux; an empty answer is no network, and no tool is unknown', async () => {
    expect(await currentNetwork('linux', fake({ iwgetid: `${FAKE_NAME}\n` }))).toEqual({ status: 'found', name: FAKE_NAME })
    expect((await currentNetwork('linux', fake({ iwgetid: '\n' }))).status).toBe('none')
    expect((await currentNetwork('linux', fake({}))).status).toBe('unknown')
  })

  it('treats odd output as untrusted: control characters and long names are refused', () => {
    expect(cleanName('ok\u0007name')).toBeNull()
    expect(cleanName('x'.repeat(40))).toBeNull()
    expect(cleanName('  Fake Net  ')).toBe('Fake Net')
  })

  it('reports an unknown platform as unknown, never as a name', async () => {
    expect((await currentNetwork('freebsd', fake({}))).status).toBe('unknown')
  })
})

// Shows the check that the password stays out of the history records. Each record is only the file's checksum and size.
describe('the history', () => {
  it('lists the Wi-Fi change without the password', async () => {
    const outcome = await writeWifiFile(drive, { ssid: FAKE_NAME, pass: FAKE_PASS })
    expect(outcome.status).toBe('done')
    const records = await listChanges(drive)
    expect(JSON.stringify(records)).not.toContain(FAKE_PASS)
    const meta = await lstat(join(games, WIFI_FILE_PATH))
    expect(meta.isFile()).toBe(true)
    expect((await stat(join(games, WIFI_FILE_PATH))).size).toBe(wifiFileText({ ssid: FAKE_NAME, pass: FAKE_PASS }).length)
  })
})
