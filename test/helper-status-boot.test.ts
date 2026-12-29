import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import bootSource from '../handheld/payload/boot.sh?raw'

/** Runs the handheld's own plymouth_title and write_status (taken from boot.sh) against a fake root and a fake card. */
async function runStatus(opts: { title?: string | null; titleLink?: boolean; prettyName?: string | null; retroarch?: [string | null, string | null] }) {
  const root = await mkdtemp(`${tmpdir()}/rk3326-status-`)
  const fs = `${root}/fs`
  const card = `${root}/card`
  await mkdir(`${fs}/usr/share/plymouth/themes`, { recursive: true })
  await mkdir(`${fs}/etc`, { recursive: true })
  await mkdir(card, { recursive: true })
  if (opts.prettyName !== null && opts.prettyName !== undefined) {
    await writeFile(`${fs}/etc/os-release`, `NAME="x"\nPRETTY_NAME="${opts.prettyName}"\n`)
  }
  if (opts.title !== null && opts.title !== undefined) {
    if (opts.titleLink) {
      await writeFile(`${root}/elsewhere.plymouth`, `title=${opts.title}\n`)
      await symlink(`${root}/elsewhere.plymouth`, `${fs}/usr/share/plymouth/themes/text.plymouth`)
    } else {
      await writeFile(`${fs}/usr/share/plymouth/themes/text.plymouth`, `[Daemon]\ntitle=${opts.title}\n`)
    }
  }
  if (opts.retroarch) {
    const [a, b] = opts.retroarch
    const cfgs = [`${fs}/home/ark/.config/retroarch/retroarch.cfg`, `${fs}/home/ark/.config/retroarch32/retroarch.cfg`]
    for (const [i, text] of [a, b].entries()) {
      if (text === null) continue
      await mkdir(cfgs[i]!.slice(0, cfgs[i]!.lastIndexOf('/')), { recursive: true })
      await writeFile(cfgs[i]!, text)
    }
  }
  const functions = ['plymouth_title', 'autosave_reading', 'write_status'].map((name) => {
    const m = bootSource.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))
    if (!m) throw new Error(`${name} not found in boot.sh`)
    return m[0]
  })
  const script = [
    'FS="$1"; CARD="$2"; HELPER_VERSION="0.3.0"; BACKGROUNDS="0"; SCREENSAVER=0; RECORD=0',
    `RETROARCH_CFGS=("$FS/home/ark/.config/retroarch/retroarch.cfg" "$FS/home/ark/.config/retroarch32/retroarch.cfg")`,
    ...functions,
    'write_status theme'
  ].join('\n')
  const run = spawnSync('bash', ['-c', script, 'bash', fs, card], { encoding: 'utf8', timeout: 20000 })
  expect(run.status).toBe(0)
  return JSON.parse(await readFile(`${card}/helper.json`, 'utf8')) as Record<string, string>
}

describe('helper.json autosave reading, written by the handheld', () => {
  const cfg = (n: string) => `input_x = "1"\nautosave_interval = "${n}"\n`
  it('writes the autosave number when both RetroArch configs say the same', async () => {
    const r = await runStatus({ title: null, prettyName: null, retroarch: [cfg('0'), cfg('0')] })
    expect(r.autosave).toBe(0)
  })
  it('writes nothing when the two configs differ, when one is missing, or when a value is not digits', async () => {
    expect((await runStatus({ title: null, prettyName: null, retroarch: [cfg('0'), cfg('60')] })).autosave).toBeUndefined()
    expect((await runStatus({ title: null, prettyName: null, retroarch: [cfg('300'), null] })).autosave).toBeUndefined()
    expect((await runStatus({ title: null, prettyName: null, retroarch: [cfg('6x'), cfg('6x')] })).autosave).toBeUndefined()
  })
})

describe('helper.json system name, written by the handheld', () => {
  it('uses the plymouth title as the system, and PRETTY_NAME as the base', async () => {
    const r = await runStatus({ title: 'ArkOS 2.0 (07312025)', prettyName: 'Ubuntu 22.04 LTS' })
    expect(r.system).toBe('ArkOS 2.0 (07312025)')
    expect(r.base).toBe('Ubuntu 22.04 LTS')
    expect(r.version).toBe('0.3.0')
  })
  it('uses PRETTY_NAME for both when the title file is missing', async () => {
    const r = await runStatus({ title: null, prettyName: 'Debian GNU/Linux 12 (bookworm)' })
    expect(r.system).toBe('Debian GNULinux 12 (bookworm)')
    expect(r.base).toBe('Debian GNULinux 12 (bookworm)')
  })
  it('uses the title alone when PRETTY_NAME is missing', async () => {
    const r = await runStatus({ title: 'dArkOS (12282026)', prettyName: null })
    expect(r.system).toBe('dArkOS (12282026)')
    expect(r.base).toBe('')
  })
  it('ignores a title file that is a link, and uses PRETTY_NAME', async () => {
    const r = await runStatus({ title: 'ArkOS 2.0', titleLink: true, prettyName: 'Ubuntu 22.04' })
    expect(r.system).toBe('Ubuntu 22.04')
  })
  it('ignores a damaged title (odd characters are removed, so it does not match), and uses PRETTY_NAME', async () => {
    const r = await runStatus({ title: 'ArkOS <b>2.0</b> $(reboot)', prettyName: 'Ubuntu 22.04' })
    expect(r.system).toBe('Ubuntu 22.04')
  })
  it('writes nothing it cannot read: both missing gives empty names', async () => {
    const r = await runStatus({ title: null, prettyName: null })
    expect(r.system).toBe('')
    expect(r.base).toBe('')
  })
})
