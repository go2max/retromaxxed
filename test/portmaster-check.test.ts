import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  analyseText,
  checkPortMaster,
  NAMES_SHOWN,
  parseVersion,
  SCRIPT_MAX_BYTES,
  type PartitionReport,
  type PortMasterReport
} from '../src/core/portmaster-check'

/** Running as root lets chmod-ed folders be read, so the unreadable-folder test can only prove itself as a normal user. */
const CAN_MAKE_UNREADABLE = process.platform !== 'win32' && !(process.getuid && process.getuid() === 0)
/** A stub launcher that loads the shared helper, as the newer PortMaster does. Written for these tests. */
const STUB_LAUNCHER = [
  '#!/bin/bash',
  'controlfolder=/opt/system/Tools/PortMaster',
  'source "$controlfolder/utils/pm_launch.txt"',
  'exit $?',
  ''
].join('\n')
/** A short helper with an autoinstall step and no network check. Written for these tests. */
const HELPER_WITH_AUTOINSTALL = [
  '# helper',
  'find "$controlfolder/autoinstall" -maxdepth 1 -iname \'*.zip\' -o -iname \'*.squashfs\'',
  ''
].join('\n')
const HELPER_PLAIN = ['# helper', 'echo starting', ''].join('\n')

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
    expect(part.findings.join('\n')).toMatch(/tools\/PortMaster\/PortMaster\.sh line 3 checks for a default network route/)
  })

  it('says the zips in the unread copy are not read, and where they would need to be', async () => {
    const part = only(await check())
    const unread = part.autoinstall.find((f) => f.path === 'ports/PortMaster/autoinstall')!
    expect(unread.read).toBe('no')
    expect(unread.zipCount).toBe(2)
    expect(unread.zips).toEqual(['Fallout 2.zip', 'Stardew Valley.zip'])
    // The 6.51 launcher has no autoinstall step, so moving zips won't help until PortMaster is replaced.
    expect(unread.neededIn).toBeNull()
    expect(part.findings.join('\n')).toMatch(/2 port zips in ports\/PortMaster\/autoinstall are most likely not read by the menu/)
    expect(part.findings.join('\n')).toMatch(/has no autoinstall step\. Moving them won't help until PortMaster is replaced/)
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
    expect(part.next).toMatch(/full offline installer.*Add port zips to PortMaster/)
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
    // Both launchers are judged, and the one with the check is named.
    expect(part.copies[0]!.launcher.network).toBe('needs-wifi')
    expect(part.copies[0]!.launcher.networkNote).toMatch(/tools\/PortMaster\.sh line 3/)
    expect(part.findings.join('\n')).toMatch(/tools\/PortMaster\.sh line 3 checks for a default network route/)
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
    expect(analyseText(Buffer.from('# autoinstall later\necho hi\n'), false, 'x.sh').autoinstall).toBe('no')
    expect(analyseText(Buffer.from('echo hi\n'), true, 'x.sh').autoinstall).toBe('couldnt-tell')
    expect(analyseText(Buffer.from('ls autoinstall\n'), true, 'x.sh').autoinstall).toBe('yes')
  })

  it('reads a launcher with no line ending', () => {
    expect(analyseText(Buffer.from('ip route default'), false, 'x.sh').network).toBe('needs-wifi')
    expect(analyseText(Buffer.from(''), false, 'x.sh').network).toBe('no-check-found')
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

  it('a link inside an autoinstall folder gives look, not fine', async () => {
    await card({
      'tools/PortMaster/version': '8.7.1',
      'tools/PortMaster/PortMaster.sh': NEW_LAUNCHER,
      'tools/PortMaster/autoinstall/Game.zip': 10,
      'elsewhere/Secret.zip': 10
    })
    try {
      await symlink(join(games, 'elsewhere', 'Secret.zip'), join(games, 'tools', 'PortMaster', 'autoinstall', 'Linked.zip'))
    } catch {
      return
    }
    const part = only(await check())
    expect(part.state).toBe('look')
    expect(part.findings.join('\n')).toMatch(/tools\/PortMaster\/autoinstall\/Linked\.zip is a link, so it wasn't checked/)
    expect(part.autoinstall[0]!.zips).toEqual(['Game.zip'])
  })

  it.skipIf(!CAN_MAKE_UNREADABLE)('an unreadable autoinstall folder gives look, not fine', async () => {
    await card({
      'tools/PortMaster/version': '8.7.1',
      'tools/PortMaster/PortMaster.sh': NEW_LAUNCHER,
      'tools/PortMaster/autoinstall/Game.zip': 10
    })
    await chmod(join(games, 'tools', 'PortMaster', 'autoinstall'), 0o000)
    try {
      expect(only(await check()).state).toBe('look')
    } finally {
      await chmod(join(games, 'tools', 'PortMaster', 'autoinstall'), 0o755)
    }
  })

  it('a card taken out while it is read gives a failure, not no PortMaster', async () => {
    await card({ 'tools/PortMaster/PortMaster.sh': OLD_LAUNCHER })
    await rm(games, { recursive: true, force: true })
    await expect(checkPortMaster(oneGames())).rejects.toThrow(/no longer there/)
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

  it.skipIf(!CAN_MAKE_UNREADABLE)('says a folder that cannot be read is not known, rather than fine', async () => {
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
      "tools/PortMaster/autoinstall/Pokémon & 'Friends' %20 $(x) &lt;b&gt; [!].zip": 1
    })
    const folder = only(await check()).autoinstall[0]!
    expect(folder.zips).toEqual(["Pokémon & 'Friends' %20 $(x) &lt;b&gt; [!].zip"])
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

describe('stub launchers that load utils/pm_launch.txt', () => {
  it('judges the stub together with its helper, in the folder layout', async () => {
    await card({
      'tools/PortMaster/version': '8.7.1',
      'tools/PortMaster/PortMaster.sh': STUB_LAUNCHER,
      'tools/PortMaster/utils/pm_launch.txt': HELPER_WITH_AUTOINSTALL,
      'tools/PortMaster/autoinstall/Game.zip': 10
    })
    const part = only(await check())
    const launcher = part.copies[0]!.launcher
    expect(launcher.autoinstall).toBe('yes')
    expect(launcher.autoinstallNote).toMatch(/tools\/PortMaster\/utils\/pm_launch\.txt line 2 mentions autoinstall/)
    expect(launcher.network).toBe('no-check-found')
    expect(launcher.networkNote).toMatch(/tools\/PortMaster\/utils\/pm_launch\.txt/)
    expect(part.autoinstall[0]!.read).toBe('yes')
    expect(part.autoinstall[0]!.zipCount).toBe(1)
    expect(part.state).toBe('fine')
  })

  it('judges a stub in the ports layout, and the menu falls back to it', async () => {
    await card({
      'ports/PortMaster/version': '8.7.1',
      'ports/PortMaster/PortMaster.sh': STUB_LAUNCHER,
      'ports/PortMaster/utils/pm_launch.txt': HELPER_WITH_AUTOINSTALL,
      'ports/PortMaster/autoinstall/Game.zip': 10
    })
    const part = only(await check())
    expect(part.menuCopy).toBe('ports/PortMaster')
    expect(part.copies[0]!.launcher.autoinstall).toBe('yes')
    expect(part.state).toBe('fine')
  })

  it('finds a route check in the helper, and names the helper and line', async () => {
    await card({
      'tools/PortMaster/version': '8.7.1',
      'tools/PortMaster/PortMaster.sh': STUB_LAUNCHER,
      'tools/PortMaster/utils/pm_launch.txt': 'echo hi\nif ! ip route | grep -q default; then exit 1; fi\n'
    })
    const part = only(await check())
    expect(part.copies[0]!.launcher.network).toBe('needs-wifi')
    expect(part.copies[0]!.launcher.networkNote).toMatch(/tools\/PortMaster\/utils\/pm_launch\.txt line 2/)
    expect(part.findings.join('\n')).toMatch(/needs Wi-Fi/)
  })

  it('only suggests putting PortMaster back when its launcher is the problem, not for a stray Mac file', async () => {
    const good = {
      'tools/PortMaster/version': '8.7.1',
      'tools/PortMaster/PortMaster.sh': STUB_LAUNCHER,
      'ports/autoinstall/._Game.zip': 10
    }
    await card({ ...good, 'tools/PortMaster/utils/pm_launch.txt': HELPER_WITH_AUTOINSTALL })
    const stray = only(await check())
    expect(stray.state).toBe('look')
    expect(stray.findings).toHaveLength(1)
    expect(stray.next).toBeNull()
  })

  it('a stub whose helper is missing gives couldn\'t tell, and says the PortMaster looks incomplete', async () => {
    await card({
      'tools/PortMaster/version': '8.7.1',
      'tools/PortMaster/PortMaster.sh': STUB_LAUNCHER,
      'tools/PortMaster/autoinstall/Game.zip': 10
    })
    const part = only(await check())
    const launcher = part.copies[0]!.launcher
    expect(launcher.incomplete).toBe(true)
    expect(launcher.autoinstall).toBe('couldnt-tell')
    expect(launcher.network).toBe('couldnt-tell')
    expect(part.autoinstall[0]!.read).toBe('couldnt-tell')
    expect(part.findings.join('\n')).toMatch(/looks incomplete/)
    expect(part.next).toMatch(/full offline installer/)
    expect(part.state).toBe('look')
  })

  it('a stub whose helper has no autoinstall step is judged as no autoinstall, from the helper', async () => {
    await card({
      'tools/PortMaster/version': '8.7.1',
      'tools/PortMaster/PortMaster.sh': STUB_LAUNCHER,
      'tools/PortMaster/utils/pm_launch.txt': HELPER_PLAIN,
      'tools/PortMaster/autoinstall/Game.zip': 10
    })
    const part = only(await check())
    expect(part.copies[0]!.launcher.autoinstall).toBe('no')
    expect(part.copies[0]!.launcher.autoinstallNote).toMatch(/pm_launch\.txt doesn't mention autoinstall/)
  })

  it('loose-only layout: the loose launcher is the copy launcher, with no finding about it', async () => {
    await card({
      'tools/PortMaster/version': '8.7.1',
      'tools/PortMaster/utils/pm_launch.txt': HELPER_WITH_AUTOINSTALL,
      'tools/PortMaster/autoinstall/Game.zip': 10,
      'tools/PortMaster.sh': STUB_LAUNCHER
    })
    const part = only(await check())
    expect(part.copies.map((c) => c.path)).toEqual(['tools/PortMaster'])
    expect(part.copies[0]!.launcher.kind).toBe('loose')
    expect(part.copies[0]!.launcher.file).toBe('tools/PortMaster.sh')
    expect(part.copies[0]!.launcher.present).toBe(true)
    expect(part.copies[0]!.launcher.autoinstall).toBe('yes')
    expect(part.menuCopy).toBe('tools/PortMaster')
    expect(part.state).toBe('fine')
    expect(part.findings).toEqual([])
  })

  it('both launchers differ: the route check in either is named, and disagreement on autoinstall is couldn\'t tell', async () => {
    await card({
      'tools/PortMaster/version': '8.7.1',
      'tools/PortMaster/PortMaster.sh': OLD_LAUNCHER,
      'tools/PortMaster.sh': STUB_LAUNCHER,
      'tools/PortMaster/utils/pm_launch.txt': HELPER_WITH_AUTOINSTALL,
      'tools/PortMaster/autoinstall/Game.zip': 10
    })
    const part = only(await check())
    const launcher = part.copies[0]!.launcher
    expect(launcher.network).toBe('needs-wifi')
    expect(launcher.networkNote).toMatch(/tools\/PortMaster\/PortMaster\.sh line 3/)
    expect(launcher.autoinstall).toBe('couldnt-tell')
    expect(launcher.autoinstallNote).toMatch(/disagree about autoinstall/)
    expect(part.autoinstall[0]!.read).toBe('couldnt-tell')
    expect(part.findings.join('\n')).toMatch(/Couldn't tell whether the menu's launcher reads this folder/)
  })

  it('a loose launcher that needs Wi-Fi is mentioned when the in-folder one is fine', async () => {
    await card({
      'tools/PortMaster/version': '8.7.1',
      'tools/PortMaster/PortMaster.sh': NEW_LAUNCHER,
      'tools/PortMaster.sh': OLD_LAUNCHER
    })
    const part = only(await check())
    expect(part.findings.join('\n')).toMatch(/tools\/PortMaster\.sh line 3 checks for a default network route/)
    expect(part.state).toBe('look')
  })
})

describe('where zips and runtime files need to be', () => {
  it('points at ports/autoinstall when the menu launcher reads autoinstall', async () => {
    await card({
      'tools/PortMaster/version': '8.7.1',
      'tools/PortMaster/PortMaster.sh': STUB_LAUNCHER,
      'tools/PortMaster/utils/pm_launch.txt': HELPER_WITH_AUTOINSTALL,
      'ports/PortMaster/autoinstall/Game.zip': 10
    })
    const part = only(await check())
    const folder = part.autoinstall.find((f) => f.path === 'ports/PortMaster/autoinstall')!
    expect(folder.read).toBe('no')
    expect(folder.neededIn).toBe('ports/autoinstall')
    expect(part.findings.join('\n')).toMatch(/1 port zip in ports\/PortMaster\/autoinstall is most likely not read by the menu\. It would need to be in ports\/autoinstall\./)
  })

  it('counts .squashfs runtimes apart from zips, and a Mac ._ squashfs as a Mac leftover', async () => {
    await card({
      'tools/PortMaster/version': '8.7.1',
      'tools/PortMaster/PortMaster.sh': STUB_LAUNCHER,
      'tools/PortMaster/utils/pm_launch.txt': HELPER_WITH_AUTOINSTALL,
      'tools/PortMaster/autoinstall/mono-6.12.0.122-aarch64.squashfs': 10,
      'tools/PortMaster/autoinstall/Game.zip': 10,
      'tools/PortMaster/autoinstall/._mono.squashfs': APPLE
    })
    const folder = only(await check()).autoinstall[0]!
    expect(folder.zipCount).toBe(1)
    expect(folder.runtimeCount).toBe(1)
    expect(folder.runtimes).toEqual(['mono-6.12.0.122-aarch64.squashfs'])
    expect(folder.macFiles).toBe(1)
  })

  it('uses plain "most likely" wording for what the menu reads, never a flat claim', async () => {
    await card({
      'tools/PortMaster/version': '6.51',
      'tools/PortMaster/PortMaster.sh': OLD_LAUNCHER,
      'ports/PortMaster/autoinstall/Game.zip': 10
    })
    const part = only(await check())
    expect(part.findings.join('\n')).not.toMatch(/aren't read|isn't read/)
    expect(part.findings.join('\n')).toMatch(/most likely not read/)
  })

  it('a non-menu copy never gets a could-not-tell Wi-Fi finding', async () => {
    await card({
      'tools/PortMaster/version': '8.7.1',
      'tools/PortMaster/PortMaster.sh': NEW_LAUNCHER,
      'ports/PortMaster/version': '6.51'
    })
    const part = only(await check())
    expect(part.findings.join('\n')).not.toMatch(/Couldn't tell whether this launcher needs Wi-Fi/)
    expect(part.findings.join('\n')).toMatch(/More than one PortMaster copy is on this card: tools\/PortMaster and ports\/PortMaster\. Only one of them is used, most likely tools\/PortMaster\. Changes to the other one won't reach the menu\./)
  })

  it('the report never contains a backslash in a card path', async () => {
    await card({
      'tools/PortMaster/version': '6.51',
      'tools/PortMaster/PortMaster.sh': OLD_LAUNCHER,
      'tools/PortMaster/autoinstall/Game.zip': 10
    })
    expect(JSON.stringify(await check())).not.toContain('\\')
  })

  it('the report never contains a backslash when the copy has no launcher inside', async () => {
    await card({
      'tools/PortMaster/version': '8.7.1',
      'tools/PortMaster.sh': STUB_LAUNCHER,
      'tools/PortMaster/utils/pm_launch.txt': HELPER_WITH_AUTOINSTALL,
      'ports/PortMaster/version': '6.51',
      'ports/PortMaster/autoinstall/Game.zip': 10
    })
    const report = await check()
    expect(JSON.stringify(report)).not.toContain('\\')
    const part = only(report)
    expect(part.copies[0]!.launcher.file).toBe('tools/PortMaster.sh')
    expect(part.copies[1]!.launcher.file).toBe('ports/PortMaster/PortMaster.sh')
  })

  it('a copy with no launcher inside gives a card-relative launcher path with "/"', async () => {
    await card({ 'ports/PortMaster/version': '8.7.1', 'ports/PortMaster/autoinstall/Game.zip': 10 })
    const launcher = only(await check()).copies[0]!.launcher
    expect(launcher.file).toBe('ports/PortMaster/PortMaster.sh')
    expect(launcher.present).toBe(false)
  })
})
