import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  checkStartUpFile,
  checkStartUpFolder,
  judge,
  lineEndingsOf,
  MAX_START_UP_BYTES,
  parseBootIni,
  parseExtlinux,
  parseStartUpText,
  roleOf,
  type Finding,
  type Reference
} from '../src/core/start-up-check'
import { makeDtb } from '../src/core/sample'

/** A small boot.ini in the same shape as the ones the handheld images ship: variables, two loads, one start. */
const GOOD_INI = [
  'odroidgoa-uboot-config',
  '',
  '# Boot Arguments',
  'setenv bootargs "root=UUID=1234 rootwait rw console=/dev/ttyFIQ0 quiet"',
  '',
  '# Booting',
  'setenv loadaddr "0x02000000"',
  'setenv initrd_loadaddr "0x01100000"',
  'setenv dtb_loadaddr "0x01f00000"',
  '',
  'load mmc 1:1 ${loadaddr} Image',
  'load mmc 1:1 ${initrd_loadaddr} uInitrd',
  '',
  'load mmc 1:1 ${dtb_loadaddr} rk3326-r36s-linux.dtb',
  '',
  'booti ${loadaddr} ${initrd_loadaddr} ${dtb_loadaddr}',
  ''
].join('\n')

const DTB_LINE = 14

let scratch: string

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'start-up-check-'))
})

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true })
})

let counter = 0
/** A new empty folder for one test, so tests never share files. */
async function folder(files: Record<string, string | Buffer> = {}): Promise<string> {
  const dir = join(scratch, `t${counter++}`)
  await mkdir(dir, { recursive: true })
  for (const [name, content] of Object.entries(files)) {
    const path = join(dir, name)
    await mkdir(join(path, '..'), { recursive: true })
    await writeFile(path, content)
  }
  return dir
}

/** A working card's start-up files: boot.ini, the kernel, a hardware file. */
function workingCard(): Record<string, string | Buffer> {
  return {
    'boot.ini': GOOD_INI,
    Image: Buffer.alloc(4096, 7),
    'uInitrd': Buffer.alloc(512, 3),
    'rk3326-r36s-linux.dtb': makeDtb('Test handheld', ['rockchip,rk3326'])
  }
}

const errors = (findings: Finding[]) => findings.filter((f) => f.severity === 'error')
const warnings = (findings: Finding[]) => findings.filter((f) => f.severity === 'warning')

async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const name of (await readdir(dir)).sort()) {
    const bytes = await readFile(join(dir, name))
    out[name] = createHash('sha256').update(bytes).digest('hex') + ':' + bytes.length
  }
  return out
}

describe('boot.ini text', () => {
  it('a working file reports no errors or warnings, and lists what it loads', () => {
    const parsed = parseBootIni(GOOD_INI, 'boot.ini')
    expect(parsed.findings).toEqual([])
    expect(parsed.refs.map((r) => [r.name, r.role, r.line])).toEqual([
      ['Image', 'kernel', 11],
      ['uInitrd', 'initrd', 12],
      ['rk3326-r36s-linux.dtb', 'hardware', DTB_LINE]
    ])
  })

  it('says plainly what it did not check: the boot arguments, and the commands it does not know', () => {
    const text = GOOD_INI.replace('booti', 'bootvx ${loadaddr}\nbooti')
    const parsed = parseBootIni(text, 'boot.ini')
    expect(parsed.notChecked.map((n) => n.text)).toContain('The boot arguments (bootargs) are not checked.')
    expect(parsed.notChecked.find((n) => n.text.startsWith('bootvx'))).toMatchObject({ line: 16 })
    expect(parsed.findings).toEqual([])
  })

  it('reports a renamed hardware file as an error on the line that loads it', () => {
    const renamed = GOOD_INI.replace('rk3326-r36s-linux.dtb', 'rk3326-r35s-linux.dtb')
    const parsed = parseBootIni(renamed, 'boot.ini')
    const ref = parsed.refs.find((r) => r.role === 'hardware')!
    const result = judge(ref, { kind: 'missing' }, 'card')
    expect(result.state).toBe('missing')
    expect(result.finding).toMatchObject({ severity: 'error', line: DTB_LINE, file: 'boot.ini' })
    expect(result.finding!.message).toContain('rk3326-r35s-linux.dtb')
    expect(result.finding!.message).toContain(`Line ${DTB_LINE}`)
  })

  it('flags CRLF endings with a warning on the first CRLF line, and never as an error', () => {
    const crlf = GOOD_INI.replace(/\n/g, '\r\n')
    const findings = parseBootIni(crlf, 'boot.ini').findings
    expect(errors(findings)).toEqual([])
    expect(warnings(findings)).toEqual([expect.objectContaining({ line: 1, file: 'boot.ini' })])
    expect(warnings(findings)[0]!.message).toContain('CRLF')
  })

  it('flags mixed line endings as a warning', () => {
    const mixed = GOOD_INI.replace('setenv loadaddr "0x02000000"', 'setenv loadaddr "0x02000000"\r')
    const findings = parseBootIni(mixed, 'boot.ini').findings
    expect(warnings(findings).map((f) => f.message).join(' ')).toContain('mixed')
  })

  it('gives no line-ending finding for plain LF text', () => {
    expect(lineEndingsOf(GOOD_INI).endings).toBe('lf')
    expect(parseBootIni(GOOD_INI, 'boot.ini').findings.some((f) => f.message.includes('line endings'))).toBe(false)
  })

  it('reports an empty file as an error, and a file with no commands as a warning', () => {
    expect(errors(parseBootIni('', 'boot.ini').findings)).toEqual([expect.objectContaining({ message: 'The file is empty, so there is nothing to start.' })])
    expect(warnings(parseBootIni('# only a comment\n', 'boot.ini').findings)[0]!.message).toContain('no commands')
  })

  it('says a binary file is binary rather than crashing', () => {
    const bytes = Buffer.from([0x00, 0xff, 0x10, 0x00, 0x42])
    const parsed = parseStartUpText('boot.ini', bytes, 'boot.ini')
    expect(parsed.findings).toEqual([expect.objectContaining({ severity: 'error', message: expect.stringContaining('binary') })])
    expect(parsed.refs).toEqual([])
  })

  it('warns about a hidden byte-order mark at the start', () => {
    const findings = parseBootIni('\uFEFF' + GOOD_INI, 'boot.ini').findings
    expect(warnings(findings)).toEqual([expect.objectContaining({ line: 1 })])
  })

  it('warns when a quote mark is not closed, and when a file never starts Linux', () => {
    const quote = parseBootIni(GOOD_INI.replace('quiet"', 'quiet'), 'boot.ini').findings
    expect(warnings(quote).map((f) => f.message).join(' ')).toContain('quote marks')
    const noBoot = parseBootIni(GOOD_INI.replace('booti ${loadaddr} ${initrd_loadaddr} ${dtb_loadaddr}', ''), 'boot.ini').findings
    expect(warnings(noBoot).map((f) => f.message).join(' ')).toContain('No line starts Linux')
  })

  it('warns about a variable used before the line that sets it', () => {
    const text = 'odroidgoa-uboot-config\nload mmc 1:1 ${dtb_loadaddr} a.dtb\nsetenv dtb_loadaddr "0x1"\nbooti\n'
    const findings = parseBootIni(text, 'boot.ini').findings
    expect(warnings(findings)).toEqual([expect.objectContaining({ line: 2, message: expect.stringContaining('before line 3') })])
  })

  it('warns about lines after the start line, which only run if starting fails', () => {
    const text = GOOD_INI.replace('booti ${loadaddr} ${initrd_loadaddr} ${dtb_loadaddr}\n', 'booti ${loadaddr} ${initrd_loadaddr} ${dtb_loadaddr}\nsetenv x 1\n')
    expect(warnings(parseBootIni(text, 'boot.ini').findings).map((f) => f.message).join(' ')).toContain('only runs if starting Linux fails')
  })

  it('does not follow a load line whose file name uses a variable: it is not checked', () => {
    const text = 'odroidgoa-uboot-config\nload mmc 1:1 0x1 ${name}.dtb\nbooti\n'
    const parsed = parseBootIni(text, 'boot.ini')
    expect(parsed.refs).toEqual([])
    expect(parsed.notChecked).toEqual([expect.objectContaining({ line: 2 })])
  })

  it('reports a load line with too few words as an error', () => {
    const findings = parseBootIni('load mmc 1:1\nbooti\n', 'boot.ini').findings
    expect(errors(findings)[0]).toMatchObject({ line: 1, message: expect.stringContaining('needs a device') })
  })
})

describe('extlinux.conf text', () => {
  const EXTLINUX = ['DEFAULT arkos', 'TIMEOUT 30', 'LABEL arkos', '  KERNEL /Image', '  FDT /rk3326-r36s-linux.dtb', '  APPEND root=UUID=1 quiet', ''].join('\n')

  it('lists the kernel and hardware files, and does not check APPEND', () => {
    const parsed = parseExtlinux(EXTLINUX, 'extlinux.conf')
    expect(parsed.findings).toEqual([])
    expect(parsed.refs.map((r) => [r.name, r.role])).toEqual([
      ['Image', 'kernel'],
      ['rk3326-r36s-linux.dtb', 'hardware']
    ])
    expect(parsed.notChecked.map((n) => n.text)).toContain('The APPEND arguments are not checked.')
  })

  it('reports a LABEL with no KERNEL line as an error', () => {
    const parsed = parseExtlinux('LABEL arkos\n  FDT /a.dtb\n', 'extlinux.conf')
    expect(errors(parsed.findings)).toEqual([expect.objectContaining({ line: 1, message: expect.stringContaining('no KERNEL') })])
  })

  it('warns when DEFAULT names a label that is not there', () => {
    const parsed = parseExtlinux(EXTLINUX.replace('DEFAULT arkos', 'DEFAULT other'), 'extlinux.conf')
    expect(warnings(parsed.findings)[0]!.message).toContain('DEFAULT names other')
  })
})

describe('judging a referenced file', () => {
  const kernel: Reference = { name: 'Image', role: 'kernel', file: 'boot.ini', line: 11 }
  const initrd: Reference = { name: 'uInitrd', role: 'initrd', file: 'boot.ini', line: 12 }
  const hardware: Reference = { name: 'a.dtb', role: 'hardware', file: 'boot.ini', line: 14 }
  const found = (size: number, head: number[] = [0xd0, 0x0d, 0xfe, 0xed]) => ({ kind: 'file' as const, size, head: Uint8Array.from(head), path: '/x' })

  it('a missing kernel on the card is an error; in a chosen folder it is only a note', () => {
    expect(judge(kernel, { kind: 'missing' }, 'card').finding!.severity).toBe('error')
    expect(judge(kernel, { kind: 'missing' }, 'folder').finding!.severity).toBe('note')
  })

  it('a missing initrd is a note in both scopes, because it is not confirmed as needed', () => {
    expect(judge(initrd, { kind: 'missing' }, 'card').finding!.severity).toBe('note')
    expect(judge(initrd, { kind: 'missing' }, 'folder').finding!.severity).toBe('note')
  })

  it('a missing hardware file is an error in both scopes', () => {
    expect(judge(hardware, { kind: 'missing' }, 'folder').finding!.severity).toBe('error')
  })

  it('an empty file, a folder, or a hardware file without the right first bytes is an error', () => {
    expect(judge(kernel, found(0), 'card').state).toBe('empty')
    expect(judge(kernel, { kind: 'folder' }, 'card').state).toBe('folder')
    expect(judge(hardware, found(100, [1, 2, 3, 4]), 'card').state).toBe('not-hardware')
  })

  it('a hardware file with the right first bytes is found; a kernel is not checked for its bytes', () => {
    expect(judge(hardware, found(100), 'card')).toEqual({ state: 'found', finding: null })
    expect(judge(kernel, found(100, [1, 2, 3, 4]), 'card').state).toBe('found')
  })

  it('a link is not followed and is a note', () => {
    expect(judge(kernel, { kind: 'link' }, 'card')).toMatchObject({ state: 'link', finding: { severity: 'note' } })
  })

  it('works out a role from the file name', () => {
    expect(roleOf('rk3326-r36s-linux.dtb')).toBe('hardware')
    expect(roleOf('uInitrd')).toBe('initrd')
    expect(roleOf('Image')).toBe('kernel')
    expect(roleOf('logo.bmp')).toBe('other')
  })
})

describe('a folder on disk', () => {
  it('a working, untouched card reports no errors or warnings', async () => {
    const dir = await folder(workingCard())
    const report = await checkStartUpFolder(dir, 'card')
    expect(errors(report.findings)).toEqual([])
    expect(warnings(report.findings)).toEqual([])
    expect(report.references.every((r) => r.state === 'found')).toBe(true)
    expect(report.files.map((f) => [f.name, f.checked, f.lineEndings])).toEqual([['boot.ini', true, 'lf']])
  })

  it('a renamed hardware file on the card is an error naming the file and the line', async () => {
    const dir = await folder(workingCard())
    await rm(join(dir, 'rk3326-r36s-linux.dtb'))
    const report = await checkStartUpFolder(dir, 'card')
    expect(report.findings).toEqual([expect.objectContaining({ severity: 'error', file: 'boot.ini', line: DTB_LINE })])
    expect(errors(report.findings)[0]!.message).toContain('rk3326-r36s-linux.dtb')
  })

  it('finds names in any letter case, the way the handheld reads a FAT card', async () => {
    const dir = await folder({
      'BOOT.INI': GOOD_INI,
      IMAGE: Buffer.alloc(64, 1),
      'RK3326-R36S-LINUX.DTB': makeDtb('Test', ['rockchip,rk3326'])
    })
    const report = await checkStartUpFolder(dir, 'card')
    expect(errors(report.findings)).toEqual([])
    expect(report.references.map((r) => r.state)).toEqual(['found', 'missing', 'found'])
  })

  it('a damaged hardware file is an error, and an empty one too', async () => {
    const random = Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 37) & 0xff))
    const damaged = await folder({ ...workingCard(), 'rk3326-r36s-linux.dtb': random })
    expect(errors((await checkStartUpFolder(damaged, 'card')).findings)[0]!.message).toContain('not a hardware file')
    const empty = await folder({ ...workingCard(), 'rk3326-r36s-linux.dtb': '' })
    expect(errors((await checkStartUpFolder(empty, 'card')).findings)[0]!.message).toContain('empty')
  })

  it('a model folder without the kernel, as in a chosen folder, is not flagged as an error', async () => {
    const dir = await folder({ 'boot.ini': GOOD_INI, 'rk3326-r36s-linux.dtb': makeDtb('Test', ['rockchip,rk3326']) })
    const report = await checkStartUpFolder(dir, 'folder')
    expect(errors(report.findings)).toEqual([])
    expect(report.findings.filter((f) => f.severity === 'note').map((f) => f.message).join(' ')).toContain('not in this folder')
  })

  it('a boot.ini that is a folder is an error, and a folder with no start-up files is a warning', async () => {
    const dir = await folder({ 'boot.ini/readme.txt': 'x' })
    expect(errors((await checkStartUpFolder(dir, 'card')).findings)[0]!.message).toContain('is a folder')
    const bare = await folder({ 'notes.txt': 'x' })
    expect(warnings((await checkStartUpFolder(bare, 'card')).findings)[0]!.message).toContain('no boot.ini')
  })

  it('lists boot.scr and does not read it', async () => {
    const dir = await folder({ ...workingCard(), 'boot.scr': Buffer.from([0x27, 0x05, 0x19, 0x56, 0x00, 0x00]) })
    const report = await checkStartUpFolder(dir, 'card')
    expect(report.files.map((f) => [f.name, f.checked])).toContainEqual(['boot.scr', false])
    expect(report.notChecked.map((n) => n.text).join(' ')).toContain('boot.scr is a compiled script')
    expect(errors(report.findings)).toEqual([])
  })

  it('reads an extlinux.conf in an extlinux folder, with its paths beside that folder', async () => {
    const dir = await folder({
      'extlinux/extlinux.conf': 'DEFAULT arkos\nLABEL arkos\n  KERNEL /Image\n  FDT /rk3326-r36s-linux.dtb\n',
      Image: Buffer.alloc(64, 1)
    })
    const report = await checkStartUpFolder(dir, 'card')
    expect(report.files.map((f) => f.name)).toContain('extlinux/extlinux.conf')
    expect(report.references.map((r) => [r.name, r.state])).toEqual([
      ['Image', 'found'],
      ['rk3326-r36s-linux.dtb', 'missing']
    ])
    expect(errors(report.findings)[0]!.message).toContain('rk3326-r36s-linux.dtb')
  })

  it('a chosen file is checked with its folder: its own references are looked for beside it', async () => {
    const dir = await folder({ ...workingCard() })
    const report = await checkStartUpFile(join(dir, 'boot.ini'))
    expect(report.references.map((r) => r.state)).toEqual(['found', 'found', 'found'])
    expect(errors(report.findings)).toEqual([])
  })

  it('a chosen file that is not a start-up file gives a plain warning', async () => {
    const dir = await folder({ 'notes.txt': 'hello' })
    const report = await checkStartUpFile(join(dir, 'notes.txt'))
    expect(warnings(report.findings)[0]!.message).toContain('does not look like a start-up file')
  })

  it('a file too large to be a start-up script is not read', async () => {
    const dir = await folder({ 'boot.ini': Buffer.alloc(MAX_START_UP_BYTES + 1, 0x61) })
    const report = await checkStartUpFolder(dir, 'card')
    expect(report.files[0]).toMatchObject({ checked: false })
    expect(warnings(report.findings)[0]!.message).toContain('too large')
  })

  it('a link is not followed: it is a note, and nothing is read through it', async () => {
    const dir = await folder({ 'real.ini': GOOD_INI })
    try {
      await symlink(join(dir, 'real.ini'), join(dir, 'boot.ini'))
    } catch {
      return // This computer does not allow links; the rule is checked where it does.
    }
    const report = await checkStartUpFolder(dir, 'card')
    expect(report.findings).toEqual([expect.objectContaining({ severity: 'note', message: expect.stringContaining('link') })])
    expect(report.files).toEqual([expect.objectContaining({ name: 'boot.ini', checked: false })])
    expect(report.references).toEqual([])
  })

  it('leaves the card exactly as it was', async () => {
    const dir = await folder({ ...workingCard(), 'boot.scr': Buffer.from('x') })
    const before = await snapshot(dir)
    await checkStartUpFolder(dir, 'card')
    await checkStartUpFile(join(dir, 'boot.ini'))
    expect(await snapshot(dir)).toEqual(before)
  })

  it.skipIf(process.platform === 'win32' || (typeof process.getuid === 'function' && process.getuid() === 0))(
    'an unreadable boot.ini gives a plain message, not a crash',
    async () => {
      const dir = await folder({ 'boot.ini': GOOD_INI })
      await chmod(join(dir, 'boot.ini'), 0o000)
      try {
        const report = await checkStartUpFolder(dir, 'card')
        expect(errors(report.findings)[0]!.message).toContain("couldn't be read")
      } finally {
        await chmod(join(dir, 'boot.ini'), 0o644)
      }
    }
  )
})
