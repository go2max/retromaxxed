import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  analyseLauncher,
  checkPortMaster,
  NAMES_SHOWN,
  parseVersion,
  SCRIPT_MAX_BYTES,
  type PartitionReport,
  type PortMasterReport
} from '../src/core/portmaster-check'
import type { Drive } from '../src/core/types'

// What the issue describes: the old launcher checks for a default route and has no autoinstall step.
const OLD_LAUNCHER = [
  '#!/bin/bash',
  '# PortMaster 6.51 launcher',
  'if ! ip route | grep -q default; then',
  '  echo "Your network connection doesn\'t seem to be working"',
  '  exit 1',
  'fi',
  'controlfolder=/opt/system/Tools/PortMaster',
  ''
].join('\n')

// A launcher that scans its autoinstall folder and has no network check.
const NEW_LAUNCHER = [
  '#!/bin/bash',
  'controlfolder=/opt/system/Tools/PortMaster',
  'for zip in "$controlfolder/autoinstall"/*.zip; do',
  '  echo "$zip"',
  'done',
  ''
].join('\n')

// Mac's extra-details file: the marker, then some data.
const APPLE = Buffer.from([0x00, 0x05, 0x16, 0x07, 0x00, 0x02, 0x00, 0x00, 0x41, 0x42, 0x43])

let root: string
let games: string
let other: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-portmaster-'))
  games = join(root, 'EASYROMS')
  other = join(root, 'EEROMS')
  await mkdir(games, { recursive: true })
  await mkdir(other, { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** Writes files under the games folder. A number is a file of that many bytes; a string or Buffer is its content. */
async function card(files: Record<string, string | number | Buffer>, folder = games): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const abs = join(folder, path)
    await mkdir(join(abs, '..'), { recursive: true })
    const bytes = typeof content === 'number' ? Buffer.alloc(content, 1) : content
    await writeFile(abs, bytes)
  }
}

function driveFor(partitions: { label: string; mountPath: string }[], overrides: Partial<Drive> = {}): Drive {
  return {
    id: 'test-card',
    name: 'Test card',
    size: 8_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: partitions.map((p) => ({ ...p, filesystem: 'exFAT', size: 8_000_000_000 })),
    ...overrides
  }
}

function oneGames(overrides: Partial<Drive> = {}): Drive {
  return driveFor([{ label: 'EASYROMS', mountPath: games }], overrides)
}

async function check(drive: Drive = oneGames()): Promise<PortMasterReport> {
  const outcome = await checkPortMaster(drive)
  if (outcome.status !== 'checked') throw new Error(`Expected a check, got ${outcome.status}`)
  return outcome.report
}

function only(report: PortMasterReport): PartitionReport {
  expect(report.partitions).toHaveLength(1)
  return report.partitions[0]!
}

/** Every file's path, size, time and hash, so a change anywhere shows up. */
async function snapshot(folder: string, prefix = ''): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const rel = prefix + entry.name
    const abs = join(folder, entry.name)
    if (entry.isDirectory()) out.push(rel + '/', ...(await snapshot(abs, rel + '/')))
    else {
      const info = await stat(abs)
      const hash = createHash('sha256').update(await readFile(abs)).digest('hex')
      out.push(`${rel} ${info.size} ${info.mtimeMs} ${hash}`)
    }
  }
  return out.sort()
}

describe('the card from the issue', () => {
  beforeEach(async () => {
    await card({
      'tools/PortMaster/version': '6.51\n',
      'tools/PortMaster/PortMaster.sh': OLD_LAUNCHER,
      'ports/PortMaster/version': '8.7.1\n',
      'ports/PortMaster/PortMaster.sh': NEW_LAUNCHER,
      'ports/PortMaster/autoinstall/Stardew Valley.zip': 4000,
      'ports/PortMaster/autoinstall/Fallout 2.zip': 3000,
      'ports/PortMaster/autoinstall/._Stardew Valley.zip': APPLE,
      'ports/PortMaster/autoinstall/._Fallout 2.zip': APPLE
    })
  })

  it('names the copy the menu runs, and why it may need Wi-Fi', async () => {
    const part = only(await check())
    expect(part.state).toBe('look')
    expect(part.copies.map((c) => [c.path, c.version])).toEqual([
      ['tools/PortMaster', '6.51'],
      ['ports/PortMaster', '8.7.1']
    ])
    expect(part.menuCopy).toBe('tools/PortMaster')
    expect(part.menuReason).toMatch(/\/opt\/system\/Tools\/PortMaster/)
    expect(part.menuReason).toMatch(/best guess/)
    const old = part.copies[0]!.launcher
    expect(old.file).toBe('tools/PortMaster/PortMaster.sh')
    expect(old.network).toBe('needs-wifi')
    expect(old.autoinstall).toBe('no')
    expect(part.findings.join('\n')).toMatch(/tools\/PortMaster\/PortMaster\.sh checks for a default network route/)
  })

  it('says the zips in the unread copy are not read, and where they would need to be', async () => {
    const part = only(await check())
    const unread = part.autoinstall.find((f) => f.path === 'ports/PortMaster/autoinstall')!
    expect(unread.read).toBe('no')
    expect(unread.zipCount).toBe(2)
    expect(unread.zips).toEqual(['Fallout 2.zip', 'Stardew Valley.zip'])
    expect(unread.neededIn).toBe('tools/PortMaster/autoinstall')
    expect(part.findings.join('\n')).toMatch(/2 port zips in ports\/PortMaster\/autoinstall aren't read/)
    expect(part.findings.join('\n')).toMatch(/no autoinstall step/)
  })

  it('counts the Mac leftover files, and never counts them as zips', async () => {
    const part = only(await check())
    const folder = part.autoinstall.find((f) => f.path === 'ports/PortMaster/autoinstall')!
    expect(folder.macFiles).toBe(2)
    expect(folder.zipCount).toBe(2)
    expect(part.findings.join('\n')).toMatch(/2 Mac leftover files in ports\/PortMaster\/autoinstall/)
    expect(part.findings.join('\n')).toMatch(/"Mac leftover files" tool/)
  })

  it('says it cannot repair the card and needs the full offline installer', async () => {
    const part = only(await check())
    expect(part.next).toMatch(/can't repair PortMaster yet/)
    expect(part.next).toMatch(/full offline installer/)
  })

  it('reports the card-relative paths only', async () => {
    const text = JSON.stringify(await check())
    expect(text).not.toContain(root)
    expect(text).not.toContain(games)
  })
})

describe('copies and the menu', () => {
  it('uses the only copy, the new one in tools, and finds nothing wrong', async () => {
    await card({
      'tools/PortMaster/version': '8.7.1\n',
      'tools/PortMaster/PortMaster.sh': NEW_LAUNCHER,
      'tools/PortMaster/autoinstall/Game.zip': 100
    })
    const part = only(await check())
    expect(part.copies.map((c) => c.path)).toEqual(['tools/PortMaster'])
    expect(part.menuCopy).toBe('tools/PortMaster')
    expect(part.copies[0]!.launcher.network).toBe('no-check-found')
    expect(part.copies[0]!.launcher.autoinstall).toBe('yes')
    expect(part.autoinstall[0]!.read).toBe('yes')
    expect(part.autoinstall[0]!.neededIn).toBeNull()
    expect(part.state).toBe('fine')
    expect(part.summary).toMatch(/does not show that PortMaster works/)
    expect(part.next).toBeNull()
  })

  it('falls back to ports when there is no copy in tools, and says so', async () => {
    await card({
      'ports/PortMaster/version': '8.7.1\n',
      'ports/PortMaster/PortMaster.sh': NEW_LAUNCHER,
      'ports/PortMaster/autoinstall/Game.zip': 100
    })
    const part = only(await check())
    expect(part.menuCopy).toBe('ports/PortMaster')
    expect(part.menuReason).toMatch(/fall back to ports\/PortMaster/)
    expect(part.autoinstall.find((f) => f.path === 'ports/PortMaster/autoinstall')!.read).toBe('yes')
    expect(part.state).toBe('fine')
  })

  it('reports no PortMaster on the card without claiming anything else', async () => {
    await card({ 'ports/Other Game.zip': 10, 'tools/Something/readme.txt': 5 })
    const part = only(await check())
    expect(part.state).toBe('none')
    expect(part.copies).toEqual([])
    expect(part.menuCopy).toBeNull()
    expect(part.summary).toMatch(/No PortMaster was found/)
    expect(part.next).toBeNull()
  })

  it('takes the real folder name when the case differs', async () => {
    await card({
      'TOOLS/portmaster/VERSION': '6.51',
      'TOOLS/portmaster/PortMaster.sh': OLD_LAUNCHER,
      'Ports/PORTMASTER/Version': '8.7.1',
      'Ports/PORTMASTER/AutoInstall/Game.ZIP': 50
    })
    const part = only(await check())
    expect(part.copies.map((c) => [c.path, c.version])).toEqual([
      ['TOOLS/portmaster', '6.51'],
      ['Ports/PORTMASTER', '8.7.1']
    ])
    expect(part.menuCopy).toBe('TOOLS/portmaster')
    expect(part.autoinstall.map((f) => f.path)).toEqual(['Ports/PORTMASTER/AutoInstall'])
    expect(part.autoinstall[0]!.zips).toEqual(['Game.ZIP'])
  })

  it('reads the loose tools/PortMaster.sh separately, and says the two files differ', async () => {
    await card({
      'tools/PortMaster/version': '8.7.1\n',
      'tools/PortMaster/PortMaster.sh': NEW_LAUNCHER,
      'tools/PortMaster.sh': OLD_LAUNCHER
    })
    const part = only(await check())
    expect(part.looseLauncher?.file).toBe('tools/PortMaster.sh')
    expect(part.looseLauncher?.network).toBe('needs-wifi')
    expect(part.copies[0]!.launcher.network).toBe('no-check-found')
    expect(part.findings.join('\n')).toMatch(/tools\/PortMaster\.sh is not the same file as tools\/PortMaster\/PortMaster\.sh/)
    expect(part.state).toBe('look')
  })

  it('does not treat a loose launcher with no folder as a copy', async () => {
    await card({ 'tools/PortMaster.sh': OLD_LAUNCHER })
    const part = only(await check())
    expect(part.state).toBe('look')
    expect(part.copies).toEqual([])
    expect(part.findings.join('\n')).toMatch(/no PortMaster folder next to it/)
  })
})

describe('the network check', () => {
  it('ignores a commented-out route check', async () => {
    await card({
      'tools/PortMaster/version': '6.51',
      'tools/PortMaster/PortMaster.sh': [
        '#!/bin/bash',
        '# if ! ip route | grep -q default; then exit 1; fi',
        '  # ip route show default',
        'echo starting',
        ''
      ].join('\n')
    })
    const part = only(await check())
    expect(part.copies[0]!.launcher.network).toBe('no-check-found')
    expect(part.state).toBe('fine')
  })

  it('does not decide from the version number alone', async () => {
    await card({ 'tools/PortMaster/version': '6.51\n' })
    const part = only(await check())
    const launcher = part.copies[0]!.launcher
    expect(launcher.present).toBe(false)
    expect(launcher.network).toBe('couldnt-tell')
    expect(launcher.networkNote).toMatch(/no PortMaster\.sh/)
    expect(part.state).toBe('look')
  })

  it('mentions the version when the launcher is too big to read in full', async () => {
    await card({
      'tools/PortMaster/version': '6.51',
      'tools/PortMaster/PortMaster.sh': 'echo hello\n'.repeat(Math.ceil((SCRIPT_MAX_BYTES + 100) / 11))
    })
    const launcher = only(await check()).copies[0]!.launcher
    expect(launcher.network).toBe('couldnt-tell')
    expect(launcher.networkNote).toMatch(/too big/)
    expect(launcher.networkNote).toMatch(/version 6\.51/)
  })

  it('still finds a route check near the top of a huge launcher', async () => {
    await card({
      'tools/PortMaster/PortMaster.sh': OLD_LAUNCHER + 'echo x\n'.repeat(Math.ceil((SCRIPT_MAX_BYTES + 100) / 7))
    })
    expect(only(await check()).copies[0]!.launcher.network).toBe('needs-wifi')
  })

  it('says couldn\'t tell for a binary launcher, even one with the words in it', async () => {
    await card({
      'tools/PortMaster/PortMaster.sh': Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from('ip route default')])
    })
    const launcher = only(await check()).copies[0]!.launcher
    expect(launcher.network).toBe('couldnt-tell')
    expect(launcher.networkNote).toMatch(/isn't a text file/)
  })

  it('says couldn\'t tell when ip route is used without a default-route check', async () => {
    await card({ 'tools/PortMaster/PortMaster.sh': 'ip route get 1.1.1.1\n' })
    expect(only(await check()).copies[0]!.launcher.network).toBe('couldnt-tell')
  })

  it('reads a launcher that mentions autoinstall only in a comment as having no autoinstall step', () => {
    expect(analyseLauncher(Buffer.from('# autoinstall later\necho hi\n'), false).autoinstall).toBe('no')
    expect(analyseLauncher(Buffer.from('echo hi\n'), true).autoinstall).toBe('couldnt-tell')
    expect(analyseLauncher(Buffer.from('ls autoinstall\n'), true).autoinstall).toBe('yes')
  })

  it('reads a launcher with no line ending', () => {
    expect(analyseLauncher(Buffer.from('ip route default'), false).network).toBe('needs-wifi')
    expect(analyseLauncher(Buffer.from(''), false).network).toBe('no-check-found')
  })
})

describe('the version file', () => {
  it('accepts a short plausible version', () => {
    expect(parseVersion(Buffer.from('6.51\n'), 5)).toBe('6.51')
    expect(parseVersion(Buffer.from('v2024.1'), 7)).toBe('v2024.1')
  })

  it('refuses huge, binary and odd text', () => {
    expect(parseVersion(Buffer.alloc(100_000, 0x41), 100_000)).toBeNull()
    expect(parseVersion(Buffer.from('6.51' + ' '.repeat(10_000)), 10_004)).toBeNull()
    expect(parseVersion(Buffer.from([0x36, 0x00, 0x2e, 0x35]), 4)).toBeNull()
    expect(parseVersion(Buffer.from('PortMaster 6.51 (beta) <script>'), 31)).toBeNull()
    expect(parseVersion(Buffer.from('6.51\nmore lines'), 15)).toBeNull()
  })

  it('shows version unknown on the card for damaged version files', async () => {
    await card({
      'tools/PortMaster/version': Buffer.alloc(50_000, 0x41),
      'tools/PortMaster/PortMaster.sh': OLD_LAUNCHER
    })
    const part = only(await check())
    expect(part.copies[0]!.version).toBeNull()
    expect(part.copies[0]!.launcher.network).toBe('needs-wifi')
  })
})

describe('two games partitions', () => {
  it('checks each on its own and does not say which one the menu uses', async () => {
    await card({ 'tools/PortMaster/PortMaster.sh': OLD_LAUNCHER, 'tools/PortMaster/version': '6.51' }, games)
    await card({ 'ports/PortMaster/PortMaster.sh': NEW_LAUNCHER, 'ports/PortMaster/version': '8.7.1' }, other)
    const drive = driveFor([
      { label: 'EASYROMS', mountPath: games },
      { label: 'EEROMS', mountPath: other }
    ])
    const report = await check(drive)
    expect(report.partitions.map((p) => p.name)).toEqual(['Games partition 1', 'Games partition 2'])
    for (const part of report.partitions) {
      expect(part.menuCopy).toBeNull()
      expect(part.menuReason).toMatch(/can't say which one the menu uses/)
      expect(part.copies).toHaveLength(1)
    }
    expect(report.partitions[0]!.copies[0]!.launcher.network).toBe('needs-wifi')
    expect(report.notes.join(' ')).toMatch(/2 games partitions/)
  })
})

describe('links, unreadable folders and safety', () => {
  it('refuses a PortMaster folder that is a link and never follows it', async () => {
    await card({ 'ports/PortMaster/version': '8.7.1', 'ports/PortMaster/PortMaster.sh': NEW_LAUNCHER })
    try {
      await mkdir(join(games, 'tools'), { recursive: true })
      await symlink(join(games, 'ports', 'PortMaster'), join(games, 'tools', 'PortMaster'))
    } catch {
      return // This system can't make links, so there is nothing to check.
    }
    const part = only(await check())
    expect(part.copies.map((c) => c.path)).toEqual(['ports/PortMaster'])
    expect(part.menuCopy).toBe('ports/PortMaster')
    expect(part.findings.join('\n')).toMatch(/tools\/PortMaster is a link, so it wasn't checked/)
    expect(part.state).toBe('look')
  })

  it('does not read a launcher that is a link', async () => {
    await card({ 'tools/PortMaster/version': '6.51', 'elsewhere/secret.sh': 'ip route default\n' })
    try {
      await symlink(join(games, 'elsewhere', 'secret.sh'), join(games, 'tools', 'PortMaster', 'PortMaster.sh'))
    } catch {
      return
    }
    const part = only(await check())
    expect(part.copies[0]!.launcher.network).toBe('couldnt-tell')
    expect(part.copies[0]!.launcher.networkNote).not.toMatch(/needs/)
  })

  it('refuses a drive that is not a card, and looks at nothing', async () => {
    await card({ 'tools/PortMaster/PortMaster.sh': OLD_LAUNCHER })
    const outcome = await checkPortMaster(oneGames({ system: true }))
    expect(outcome.status).toBe('refused')
  })

  it('says a folder that cannot be read is not known, rather than fine', async () => {
    if (process.platform === 'win32' || (process.getuid && process.getuid() === 0)) return
    await card({
      'ports/PortMaster/version': '8.7.1',
      'ports/PortMaster/PortMaster.sh': NEW_LAUNCHER,
      'ports/PortMaster/autoinstall/Game.zip': 10
    })
    await (await import('node:fs/promises')).chmod(join(games, 'ports', 'PortMaster', 'autoinstall'), 0o000)
    try {
      const part = only(await check())
      expect(part.state).toBe('look')
      expect(part.findings.join('\n')).toMatch(/ports\/PortMaster\/autoinstall couldn't be read/)
    } finally {
      await (await import('node:fs/promises')).chmod(join(games, 'ports', 'PortMaster', 'autoinstall'), 0o755)
    }
  })
})

describe('autoinstall folders', () => {
  it('handles a large autoinstall folder, listing 200 names and the full count', async () => {
    const files: Record<string, number> = {}
    for (let i = 0; i < 1200; i++) files[`tools/PortMaster/autoinstall/Port ${String(i).padStart(4, '0')}.zip`] = 1
    await card({ ...files, 'tools/PortMaster/version': '8.7.1', 'tools/PortMaster/PortMaster.sh': NEW_LAUNCHER })
    const folder = only(await check()).autoinstall[0]!
    expect(folder.zipCount).toBe(1200)
    expect(folder.zips).toHaveLength(NAMES_SHOWN)
    expect(folder.zips[0]).toBe('Port 0000.zip')
  })

  it('shows a name made of odd characters as plain text', async () => {
    await card({
      'tools/PortMaster/version': '8.7.1',
      'tools/PortMaster/PortMaster.sh': NEW_LAUNCHER,
      'tools/PortMaster/autoinstall/<img src=x onerror=alert(1)>.zip': 1
    })
    const folder = only(await check()).autoinstall[0]!
    expect(folder.zips).toEqual(['<img src=x onerror=alert(1)>.zip'])
  })
})

describe('looking changes nothing', () => {
  it('leaves every name, size, time and hash on the card as it was', async () => {
    await card({
      'tools/PortMaster/version': '6.51\n',
      'tools/PortMaster/PortMaster.sh': OLD_LAUNCHER,
      'ports/PortMaster/version': '8.7.1\n',
      'ports/PortMaster/PortMaster.sh': NEW_LAUNCHER,
      'ports/PortMaster/autoinstall/Game.zip': 500,
      'ports/PortMaster/autoinstall/._Game.zip': APPLE
    })
    const before = await snapshot(games)
    await check()
    expect(await snapshot(games)).toEqual(before)
  })
})

describe('stopping', () => {
  it('stops when the person presses Cancel', async () => {
    await card({ 'tools/PortMaster/PortMaster.sh': OLD_LAUNCHER })
    const controller = new AbortController()
    controller.abort()
    await expect(checkPortMaster(oneGames(), { signal: controller.signal })).rejects.toThrow('Stopped.')
  })
})

describe('no games partition', () => {
  it('says nothing was checked, rather than that PortMaster is missing', async () => {
    const report = await check(driveFor([{ label: 'BOOT', mountPath: games }]))
    expect(report.partitions).toEqual([])
    expect(report.notes.join(' ')).toMatch(/nothing was checked/)
  })
})
