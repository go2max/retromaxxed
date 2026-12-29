import { describe, expect, it } from 'vitest'
import { diskutilArgs, macCheck, macIdentifierOf, parseChkdsk, parseDiskutil, windowsCheck, type ToolOutcome, type ToolRunner } from '../src/core/system-check'

// Made-up volume name and folders. The shape of the lines is the one measured on a real Mac (see the work log).
const NAME = 'TESTVOL'
const DAMAGED: ToolOutcome = {
  kind: 'exited',
  code: 1,
  output: [
    `Started file system verification on disk6s3 (${NAME})`,
    'Verifying file system',
    'Volume is already unmounted',
    'Performing fsck_exfat -n -x /dev/rdisk6s3',
    'Checking volume',
    'Checking main boot region',
    'Checking system files',
    `Volume name is ${NAME}`,
    'Checking upper case translation table',
    'Checking file system hierarchy',
    'Found directory entry beyond end of directory in /saturn',
    'Found directory entry beyond end of directory in /tools/PortMaster/runtimes',
    'Checking active bitmap',
    'The bitmap needs to be repaired',
    'Rechecking main boot region',
    'Rechecking alternate boot region',
    `The volume ${NAME} was found corrupt and needs to be repaired`,
    'File system check exit code is 203',
    'Restoring the original state found as unmounted',
    'Error: -69845: File system verify or repair failed',
    'Underlying error: 203'
  ].join('\n')
}
const GOOD: ToolOutcome = {
  kind: 'exited',
  code: 0,
  output: [
    `Started file system verification on disk7s1 (${NAME})`,
    'Verifying file system',
    'Volume is already unmounted',
    'Performing fsck_exfat -n -x /dev/rdisk7s1',
    'Checking volume',
    'Checking main boot region',
    `The volume ${NAME} appears to be OK`,
    'File system check exit code is 0',
    `Finished file system verification on disk7s1 (${NAME})`
  ].join('\n')
}

describe('macOS verifyVolume: the rules', () => {
  it('damaged: corrupt line plus a non-zero check exit code = don\'t write, with the folders named', () => {
    const v = parseDiskutil(DAMAGED, NAME)
    expect(v.verdict).toBe('dont-write')
    expect(v.headline).toBe("Don't write to this card: back up first.")
    expect(v.lines.join(' ')).toContain('/saturn')
    expect(v.lines.join(' ')).toContain('/tools/PortMaster/runtimes')
  })

  it('good: appears-OK line, check exit 0 and tool exit 0 = fine', () => {
    expect(parseDiskutil(GOOD, NAME).verdict).toBe('fine')
  })

  it('a translated or unknown output is "couldn\'t check", never fine or damaged', () => {
    const translated: ToolOutcome = { kind: 'exited', code: 1, output: `Le volume ${NAME} a été trouvé corrompu\nFile system check exit code is 203` }
    expect(parseDiskutil(translated, NAME).verdict).toBe('could-not-check')
  })

  it('the corrupt sentence without a non-zero check exit code is not "don\'t write"', () => {
    const odd: ToolOutcome = { kind: 'exited', code: 1, output: `The volume ${NAME} was found corrupt and needs to be repaired\nFile system check exit code is 0` }
    expect(parseDiskutil(odd, NAME).verdict).toBe('could-not-check')
  })

  it('a folder whose name contains a verdict sentence is not read as the verdict', () => {
    const spoof: ToolOutcome = {
      kind: 'exited',
      code: 0,
      output: [
        `Found directory entry beyond end of directory in /The volume ${NAME} appears to be OK`,
        `The volume ${NAME} was found corrupt and needs to be repaired`,
        'File system check exit code is 203'
      ].join('\n')
    }
    expect(parseDiskutil(spoof, NAME).verdict).toBe('dont-write')
    const onlyInName: ToolOutcome = { kind: 'exited', code: 0, output: `Found directory entry beyond end of directory in /The volume ${NAME} appears to be OK\nFile system check exit code is 0` }
    expect(parseDiskutil(onlyInName, NAME).verdict).toBe('could-not-check')
  })

  it('a different volume name in the output is not this card', () => {
    expect(parseDiskutil(DAMAGED, 'OTHERVOL').verdict).toBe('could-not-check')
    expect(parseDiskutil(GOOD, null).verdict).toBe('could-not-check')
  })

  it('a tool that is missing, fails, is cut off by the time limit, or is cancelled is "couldn\'t check"', () => {
    for (const outcome of [{ kind: 'missing' }, { kind: 'failed' }, { kind: 'timed-out' }, { kind: 'cancelled' }] as ToolOutcome[]) {
      const v = parseDiskutil(outcome, NAME)
      expect(v.verdict).toBe('could-not-check')
      expect(v.headline).toBe("Couldn't check this card.")
    }
  })

  it('"Volume is already unmounted"-style output without a verdict is "couldn\'t check"', () => {
    expect(parseDiskutil({ kind: 'exited', code: 0, output: 'Started file system verification\nVolume is already unmounted' }, NAME).verdict).toBe('could-not-check')
  })

  it('the tool is run with verifyVolume only, and never repairVolume', () => {
    expect(diskutilArgs('disk6s3')).toEqual(['verifyVolume', 'disk6s3'])
    expect(diskutilArgs('disk6s3').join(' ')).not.toContain('repair')
  })

  it('only a partition identifier from the listing is accepted; anything else is refused before the tool runs', () => {
    expect(macIdentifierOf('/dev/disk6s3')).toBe('disk6s3')
    expect(macIdentifierOf('disk6s3')).toBe('disk6s3')
    expect(macIdentifierOf('/dev/disk6s3; rm -rf /')).toBeNull()
    expect(macIdentifierOf('/dev/rdisk6s3')).toBeNull()
    expect(macIdentifierOf(null)).toBeNull()
  })

  it('macCheck runs the tool with LANG=C and a time limit, and returns the card check', async () => {
    const calls: { file: string; args: string[]; env: Record<string, string>; timeoutMs: number }[] = []
    const run: ToolRunner = async (file, args, options) => {
      calls.push({ file, args, env: options.env, timeoutMs: options.timeoutMs })
      return DAMAGED
    }
    const check = await macCheck('/dev/disk6s3', NAME, run, '2026-12-29T00:00:00.000Z', 2, 45_000_000_000)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.args).toEqual(['verifyVolume', 'disk6s3'])
    expect(calls[0]?.env).toMatchObject({ LANG: 'C', LC_ALL: 'C' })
    expect(calls[0]?.timeoutMs).toBeGreaterThan(0)
    expect(check.verdict).toBe('dont-write')
    expect(check.direct).toBe(true)
  })

  it('macCheck never runs the tool for a device name that did not come from the listing', async () => {
    let ran = false
    const run: ToolRunner = async () => {
      ran = true
      return GOOD
    }
    const check = await macCheck('/dev/disk6s3; x', NAME, run, '2026-12-29T00:00:00.000Z', 2, 1)
    expect(ran).toBe(false)
    expect(check.verdict).toBe('could-not-check')
  })
})

describe('Windows chkdsk without a repair switch', () => {
  it('exit 0 = fine; anything else = couldn\'t check (never damaged from a tool failure)', () => {
    expect(parseChkdsk({ kind: 'exited', code: 0, output: '' }).verdict).toBe('fine')
    expect(parseChkdsk({ kind: 'exited', code: 3, output: 'Access denied' }).verdict).toBe('could-not-check')
    expect(parseChkdsk({ kind: 'exited', code: 1, output: 'Errors found' }).verdict).toBe('could-not-check')
    expect(parseChkdsk({ kind: 'missing' }).verdict).toBe('could-not-check')
  })

  it('runs chkdsk with the drive letter only, from the system folder, with no repair switch', async () => {
    const calls: string[][] = []
    const run: ToolRunner = async (_file, args) => {
      calls.push(args)
      return { kind: 'exited', code: 0, output: '' }
    }
    const check = await windowsCheck('E', run, '2026-12-29T00:00:00.000Z', 1, 'EASYROMS', 1, 'C:\\Windows')
    expect(calls).toEqual([['E:']])
    expect(check.verdict).toBe('fine')
  })

  it('a drive letter that is not one letter is never passed', async () => {
    let ran = false
    const run: ToolRunner = async () => {
      ran = true
      return { kind: 'exited', code: 0, output: '' }
    }
    const check = await windowsCheck('E:\\x', run, '2026-12-29T00:00:00.000Z', 1, 'EASYROMS', 1, 'C:\\Windows')
    expect(ran).toBe(false)
    expect(check.verdict).toBe('could-not-check')
  })
})
