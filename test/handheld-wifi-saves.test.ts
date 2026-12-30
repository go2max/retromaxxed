/**
 * Copy saves from the handheld over Wi-Fi (issue #127). Most tests use a fake link (no network). The last block runs a
 * real sshd on 127.0.0.1, with keys made in the test's own temporary folder, when OpenSSH's server is installed here.
 * It is skipped with its name shown, and the reason is written in the skip, when it can't run.
 */
import { createHash, randomBytes } from 'node:crypto'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DIFFERENT_KEY,
  LIMITS,
  NOT_PAIRED,
  buildPlan,
  findNameArgs,
  findPaired,
  isSavePath,
  keyFor,
  listingRefusal,
  pairedKey,
  parseListing,
  parseStoredIndex,
  runCopy,
  sshLink,
  type CopyOutcome,
  type Link,
  type ListResult,
  type ReadResult,
  type HashResult,
  type RemoteFile
} from '../src/core/handheld-wifi-saves'
import { configText, fingerprintOf, shortCodeOf } from '../src/core/ssh-switch'

const ROOT = '/roms'
const ROOT2 = '/roms2'

/** A well-formed ed25519 public key blob, made from a seed, as base64. The fake link serves it as the host key. */
function keyFromSeed(seed: string): string {
  const raw = createHash('sha256').update(seed).digest()
  const blob = Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519'), Buffer.from([0, 0, 0, 32]), raw])
  return blob.toString('base64')
}
const HOST_KEY = keyFromSeed('handheld-host')
const OTHER_KEY = keyFromSeed('some-other-device')

function sha(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

interface FakeFile {
  data: Buffer
  mtimeSec: number
}

/** An in-memory handheld. `files` is keyed by "<root>/<rel>". Each switch below makes one failure happen. */
class FakeLink implements Link {
  files = new Map<string, FakeFile>()
  hostKey: string | null = HOST_KEY
  reads = 0
  hashes = 0
  /** Reads made before the link "drops": the read after this many fails with 'link'. */
  dropAfterReads: number | null = null
  /** Called before each read, so a test can change the handheld or press Stop. */
  beforeRead: ((rel: string) => void) | null = null
  /** A file whose checksum the handheld reports differently. */
  badHash = new Set<string>()
  /** Size the listing reports, when it differs from the bytes (a save that changed while it was read). */
  listedSizeOverride = new Map<string, number>()

  keyscan = async (address: string) => {
    if (this.hostKey === null) return { code: 'failed' as const }
    return { code: 'ok' as const, stdout: `${address} ssh-ed25519 ${this.hostKey}\n` }
  }

  put(root: string, rel: string, data: Buffer, mtimeSec = 1_700_000_000): void {
    this.files.set(`${root}/${rel}`, { data, mtimeSec })
  }

  async list(root: string, _signal?: AbortSignal): Promise<ListResult> {
    const prefix = `${root}/`
    const records: Buffer[] = []
    for (const [full, file] of this.files) {
      if (!full.startsWith(prefix)) continue
      const size = this.listedSizeOverride.get(full) ?? file.data.length
      records.push(Buffer.from(`${size}\t${file.mtimeSec}.000000\t${full}\u0000`))
    }
    return { ok: true, data: Buffer.concat(records), partial: false }
  }

  async read(rel: string, root: string, maxBytes: number, signal: AbortSignal): Promise<ReadResult> {
    this.reads += 1
    if (signal.aborted) return { ok: false, reason: 'stopped' }
    if (this.dropAfterReads !== null && this.reads > this.dropAfterReads) return { ok: false, reason: 'link' }
    this.beforeRead?.(rel)
    if (signal.aborted) return { ok: false, reason: 'stopped' }
    const file = this.files.get(`${root}/${rel}`)
    if (!file) return { ok: false, reason: 'gone' }
    if (file.data.length > maxBytes) return { ok: false, reason: 'too-big' }
    return { ok: true, data: Buffer.from(file.data) }
  }

  async sha256(rel: string, root: string): Promise<HashResult> {
    this.hashes += 1
    const file = this.files.get(`${root}/${rel}`)
    if (!file) return { ok: false, reason: 'gone' }
    if (this.badHash.has(rel)) return { ok: true, sha256: '0'.repeat(64) }
    return { ok: true, sha256: sha(file.data) }
  }
}

function freshVault(): string {
  return mkdtempSync(join(tmpdir(), 'wifi-saves-vault-'))
}

/** Looks (lists every root, reads the index, builds the plan). Writes nothing. */
async function look(link: FakeLink, vault: string, roots: string[] = [ROOT]) {
  const indexPath = join(vault, 'handheld-wifi', 'index.json')
  const index = existsSync(indexPath) ? parseStoredIndex(JSON.parse(readFileSync(indexPath, 'utf8')), roots) : parseStoredIndex({ format: 1, saves: {} }, roots)
  const listings = []
  for (const root of roots) {
    const out = await link.list(root, new AbortController().signal)
    if (!out.ok) throw new Error(`list failed: ${out.reason}`)
    listings.push(parseListing(out.data, root))
  }
  return buildPlan(listings, index ?? parseStoredIndex({ format: 1, saves: {} })!)
}

async function copy(link: FakeLink, vault: string, plan: Awaited<ReturnType<typeof look>>, extra: { signal?: AbortSignal; roots?: string[] } = {}): Promise<CopyOutcome> {
  if ('refused' in plan) throw new Error(plan.refused)
  const result = await runCopy({ vault, plan, link, signal: extra.signal ?? new AbortController().signal, progress: () => {}, roots: extra.roots })
  if ('refused' in result) throw new Error(result.refused)
  return result
}

/** Every file under a folder, as relative paths, for checks that nothing else was written. */
function walk(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, name.name)
    if (name.isDirectory()) out.push(...walk(path).map((p) => `${name.name}/${p}`))
    else out.push(name.name)
  }
  return out.sort()
}

describe('listings from the handheld', () => {
  it('keeps saves and refuses everything else, with a count for each reason', () => {
    const text = [
      `120\t1700000000.5\t${ROOT}/gba/Zelda.srm`,
      `9\t1700000000.0\t${ROOT}/gba/readme.txt`,
      `40\t1700000000.0\t${ROOT}/psp/ppsspp/PSP/SAVEDATA/ULUS-1/PARAM.SFO`,
      `5\t1\t${ROOT}/../etc/passwd.srm`,
      `5\t1\t/etc/passwd.srm`,
      `5\t1\t${ROOT}/gba/tab\tname.srm`,
      `5\t1\t${ROOT}/gba/back\\slash.srm`,
      `x\t1\t${ROOT}/gba/bad-size.srm`,
      `not a record`
    ]
      .map((r) => `${r}\u0000`)
      .join('')
    const parsed = parseListing(Buffer.from(text, 'utf8'), ROOT)
    expect(parsed.files.map((f) => f.rel)).toEqual(['gba/Zelda.srm', 'psp/ppsspp/PSP/SAVEDATA/ULUS-1/PARAM.SFO'])
    expect(parsed.files[0]).toMatchObject({ root: ROOT, bytes: 120, mtimeSec: 1700000000 })
    expect(parsed.refused['not a save']).toBe(1)
    expect(parsed.refused['has an empty or dotted part']).toBe(1)
    expect(parsed.refused['not inside the games folder']).toBe(1)
    expect(parsed.refused['bad record']).toBeGreaterThanOrEqual(2)
  })

  it('refuses long, control-character and Windows-forbidden names, and never follows a dotted part', () => {
    expect(listingRefusal('a'.repeat(LIMITS.nameChars + 1) + '.srm')).toBe('too long')
    expect(listingRefusal('gba/bad\u0007.srm')).toMatch(/character/)
    expect(listingRefusal('gba/c:name.srm')).toMatch(/character/)
    expect(listingRefusal('gba/../../x.srm')).toMatch(/dotted/)
    expect(listingRefusal('/gba/x.srm')).toMatch(/not inside/)
    expect(listingRefusal("gba/Pokemon's Red.srm")).toBeNull()
  })

  it('treats the save endings and the PSP save folders as saves, from data/save-types.json', () => {
    expect(isSavePath('gba/Zelda.SRM')).toBe(true)
    expect(isSavePath('snes/Game.state3')).toBe(true)
    expect(isSavePath('snes/Game.state3.png')).toBe(true)
    expect(isSavePath('psp/ppsspp/PSP/PPSSPP_STATE/a.bin')).toBe(true)
    expect(isSavePath('gba/game.gba')).toBe(false)
    expect(isSavePath('bios/gba_bios.bin')).toBe(false)
  })

  it('builds the find arguments from the same list (memory cards and PSP folders included)', () => {
    const args = findNameArgs().join(' ')
    expect(args).toContain("'*.srm'")
    expect(args).toContain("'*.mcr'")
    expect(args).toContain("'*/savedata/*'")
    expect(args.endsWith('-o')).toBe(false)
  })
})

describe('finding the paired handheld', () => {
  const knownHosts = `${'192.168.1.20'} ssh-ed25519 ${HOST_KEY}\n`

  it('stops with one plain sentence when this computer was never paired', async () => {
    const link = new FakeLink()
    const result = await findPaired({ link, knownHostsText: null, address: '192.168.1.20', port: 22 })
    expect(result).toEqual({ ok: false, message: NOT_PAIRED })
  })

  it('checks the stored host key before anything else: a different key stops, nothing is listed', async () => {
    const link = new FakeLink()
    link.hostKey = OTHER_KEY
    let listed = false
    link.list = async () => {
      listed = true
      return { ok: true, data: Buffer.alloc(0), partial: false }
    }
    const result = await findPaired({ link, knownHostsText: knownHosts, address: '192.168.1.20', port: 22 })
    expect(result).toEqual({ ok: false, message: DIFFERENT_KEY })
    expect(listed).toBe(false)
    expect(DIFFERENT_KEY).not.toContain(HOST_KEY)
  })

  it('accepts the paired handheld and gives the code shown to the person', async () => {
    const link = new FakeLink()
    const result = await findPaired({ link, knownHostsText: knownHosts, address: '192.168.1.20', port: 22 })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.fingerprint).toBe(fingerprintOf(HOST_KEY))
      expect(result.shortCode).toBe(shortCodeOf(fingerprintOf(HOST_KEY)))
    }
  })

  it('says the handheld did not answer, naming the address, when the key scan fails', async () => {
    const link = new FakeLink()
    link.hostKey = null
    const result = await findPaired({ link, knownHostsText: knownHosts, address: '192.168.1.20', port: 22 })
    expect(result).toEqual({ ok: false, message: 'The handheld did not answer at 192.168.1.20. Check it is on and on the same Wi-Fi, then try again.' })
  })

  it('reads the stored key from our own known hosts line, bracketed or not', () => {
    expect(pairedKey(knownHosts)?.keyBase64).toBe(HOST_KEY)
    expect(pairedKey(`[127.0.0.1]:2222 ssh-ed25519 ${HOST_KEY}\n`)?.host).toBe('[127.0.0.1]:2222')
    expect(pairedKey('garbage\n')).toBeNull()
  })
})

describe('looking and copying', () => {
  it('looking writes nothing: the vault stays empty', async () => {
    const link = new FakeLink()
    link.put(ROOT, 'gba/Zelda.srm', Buffer.from('save-bytes-1'))
    const vault = freshVault()
    const plan = await look(link, vault)
    expect('refused' in plan).toBe(false)
    expect(walk(vault)).toEqual([])
  })

  it('copies a save whole: the bytes read back equal the handheld file, and the index names them', async () => {
    const link = new FakeLink()
    const data = randomBytes(3000)
    link.put(ROOT, 'gba/Zelda.srm', data)
    const vault = freshVault()
    const out = await copy(link, vault, await look(link, vault))
    expect(out.status).toBe('done')
    expect(out.copied).toBe(1)
    const index = JSON.parse(readFileSync(join(vault, 'handheld-wifi', 'index.json'), 'utf8'))
    const save = index.saves[keyFor(ROOT, 'gba/Zelda.srm')]
    expect(save.versions).toHaveLength(1)
    const copyBack = readFileSync(join(vault, 'handheld-wifi', 'objects', save.versions[0].sha256))
    expect(copyBack.equals(data)).toBe(true)
    expect(sha(copyBack)).toBe(save.versions[0].sha256)
  })

  it('a save that looks the same is not read again, and a changed one adds a version and keeps the older one', async () => {
    const link = new FakeLink()
    link.put(ROOT, 'gba/Zelda.srm', Buffer.from('first-version-of-the-save'))
    const vault = freshVault()
    await copy(link, vault, await look(link, vault))
    const readsAfterFirst = link.reads

    const again = await copy(link, vault, await look(link, vault))
    expect(again.copied).toBe(0)
    expect(again.unchanged).toBe(1)
    expect(link.reads).toBe(readsAfterFirst)

    link.put(ROOT, 'gba/Zelda.srm', Buffer.from('second-version-of-the-save-longer'), 1_700_000_500)
    const third = await copy(link, vault, await look(link, vault))
    expect(third.copied).toBe(1)
    const index = JSON.parse(readFileSync(join(vault, 'handheld-wifi', 'index.json'), 'utf8'))
    const versions = index.saves[keyFor(ROOT, 'gba/Zelda.srm')].versions
    expect(versions).toHaveLength(2)
    for (const v of versions) expect(sha(readFileSync(join(vault, 'handheld-wifi', 'objects', v.sha256)))).toBe(v.sha256)
  })

  it('a save that changed while it was read is not copied, and the older copy stays', async () => {
    const link = new FakeLink()
    link.put(ROOT, 'gba/Zelda.srm', Buffer.from('old-good-copy-of-the-save'))
    const vault = freshVault()
    await copy(link, vault, await look(link, vault))
    link.put(ROOT, 'gba/Zelda.srm', Buffer.from('new-bytes-that-are-longer-now'), 1_700_000_900)
    link.listedSizeOverride.set(`${ROOT}/gba/Zelda.srm`, 99)
    const out = await copy(link, vault, await look(link, vault))
    expect(out.changed).toBe(1)
    expect(out.copied).toBe(0)
    const index = JSON.parse(readFileSync(join(vault, 'handheld-wifi', 'index.json'), 'utf8'))
    expect(index.saves[keyFor(ROOT, 'gba/Zelda.srm')].versions).toHaveLength(1)
  })

  it('a copy whose checksum does not match the handheld is not kept', async () => {
    const link = new FakeLink()
    link.put(ROOT, 'gba/Zelda.srm', Buffer.from('bytes-with-a-bad-checksum'))
    link.badHash.add('gba/Zelda.srm')
    const vault = freshVault()
    const out = await copy(link, vault, await look(link, vault))
    expect(out.failed).toBe(1)
    expect(out.copied).toBe(0)
    expect(walk(join(vault, 'handheld-wifi', 'objects'))).toEqual([])
  })

  it('an empty or all-zero save is never a copy; a save that legitimately shrank is kept as a new copy marked smaller, and the bigger one stays', async () => {
    const link = new FakeLink()
    const vault = freshVault()
    link.put(ROOT, 'gba/Empty.srm', Buffer.alloc(0))
    link.put(ROOT, 'gba/Zeros.srm', Buffer.alloc(8192))
    link.put(ROOT, 'gba/Shrunk.srm', randomBytes(8192))
    await copy(link, vault, await look(link, vault))
    link.put(ROOT, 'gba/Shrunk.srm', randomBytes(100), 1_700_001_000)
    const out = await copy(link, vault, await look(link, vault))
    expect(out.smaller).toBe(1)
    expect(out.copied).toBe(1)
    // The empty file and the all-zero file are reported each run, and never kept.
    expect(out.empty).toBe(2)
    const again = await copy(link, vault, await look(link, vault))
    expect(again.copied).toBe(0)
    const index = JSON.parse(readFileSync(join(vault, 'handheld-wifi', 'index.json'), 'utf8'))
    expect(index.saves[keyFor(ROOT, 'gba/Empty.srm')]?.versions ?? []).toHaveLength(0)
    expect(index.saves[keyFor(ROOT, 'gba/Zeros.srm')]?.versions ?? []).toHaveLength(0)
    const shrunk = index.saves[keyFor(ROOT, 'gba/Shrunk.srm')].versions
    expect(shrunk).toHaveLength(2)
    // The bigger copy is still there, unmarked; the smaller one is marked.
    expect(shrunk[0].smaller).toBeUndefined()
    expect(shrunk[0].bytes).toBe(8192)
    expect(shrunk[1].smaller).toBe(true)
    expect(shrunk[1].bytes).toBe(100)
  })

  it('a dropped connection mid-run leaves the finished copies whole and the older copy of the rest as it was', async () => {
    const link = new FakeLink()
    const vault = freshVault()
    link.put(ROOT, 'gba/A.srm', Buffer.from('aaaa-complete-save'))
    link.put(ROOT, 'gba/B.srm', Buffer.from('bbbb-complete-save'))
    link.put(ROOT, 'gba/C.srm', Buffer.from('cccc-complete-save'))
    await copy(link, vault, await look(link, vault))
    // Now B changes, and the link drops on its read: its older copy must stay as the newest good copy.
    link.put(ROOT, 'gba/A.srm', Buffer.from('aaaa-new-version-now'), 1_700_002_000)
    link.put(ROOT, 'gba/B.srm', Buffer.from('bbbb-new-version-now'), 1_700_002_000)
    link.put(ROOT, 'gba/D.srm', Buffer.from('dddd-new-save'), 1_700_002_000)
    link.dropAfterReads = link.reads + 1
    const out = await copy(link, vault, await look(link, vault))
    expect(out.status).toBe('link-lost')
    expect(out.copied).toBe(1)
    expect(out.message).toMatch(/dropped/)
    const index = JSON.parse(readFileSync(join(vault, 'handheld-wifi', 'index.json'), 'utf8'))
    expect(index.saves[keyFor(ROOT, 'gba/A.srm')].versions).toHaveLength(2)
    expect(index.saves[keyFor(ROOT, 'gba/B.srm')].versions).toHaveLength(1)
    expect(index.saves[keyFor(ROOT, 'gba/D.srm')]).toBeUndefined()
    expect(walk(join(vault, 'handheld-wifi')).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  it('Stop during a copy ends the run with every finished copy whole', async () => {
    const link = new FakeLink()
    const vault = freshVault()
    for (const name of ['A', 'B', 'C', 'D']) link.put(ROOT, `gba/${name}.srm`, Buffer.from(`${name}-save-bytes-here`))
    const controller = new AbortController()
    let reads = 0
    link.beforeRead = () => {
      reads += 1
      if (reads === 3) controller.abort()
    }
    const out = await copy(link, vault, await look(link, vault), { signal: controller.signal })
    expect(out.status).toBe('stopped')
    expect(out.copied).toBe(2)
    expect(out.message).toMatch(/^Stopped\. Every copy already made is whole\./)
    const index = JSON.parse(readFileSync(join(vault, 'handheld-wifi', 'index.json'), 'utf8'))
    for (const save of Object.values<{ versions: { sha256: string }[] }>(index.saves)) {
      for (const v of save.versions) expect(sha(readFileSync(join(vault, 'handheld-wifi', 'objects', v.sha256)))).toBe(v.sha256)
    }
  })

  it('a damaged index is never written over: the copy is refused and the file is left as it was', async () => {
    const link = new FakeLink()
    link.put(ROOT, 'gba/A.srm', Buffer.from('aaaa-save-bytes'))
    const vault = freshVault()
    const folder = join(vault, 'handheld-wifi')
    const plan = await look(link, vault)
    if ('refused' in plan) throw new Error(plan.refused)
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'index.json'), '{ not json')
    const result = await runCopy({ vault, plan, link, signal: new AbortController().signal, progress: () => {} })
    expect('refused' in result).toBe(true)
    expect(readFileSync(join(folder, 'index.json'), 'utf8')).toBe('{ not json')
  })

  it('caps the number of files in one run and says how many are left for later', async () => {
    const link = new FakeLink()
    const vault = freshVault()
    for (let i = 0; i < LIMITS.copyFiles + 3; i += 1) link.put(ROOT, `gba/Game${String(i).padStart(4, '0')}.srm`, Buffer.from(`save ${i}`))
    const out = await copy(link, vault, await look(link, vault))
    expect(out.copied).toBe(LIMITS.copyFiles)
    expect(out.later).toBe(3)
    expect(out.message).toMatch(/left for another run/)
  }, 180_000)

  it('a save over the size limit is listed as too big and never read', async () => {
    const link = new FakeLink()
    const vault = freshVault()
    link.put(ROOT, 'gba/Huge.srm', Buffer.alloc(LIMITS.fileBytes + 1))
    link.put(ROOT, 'gba/Small.srm', Buffer.from('small-save'))
    const plan = await look(link, vault)
    if ('refused' in plan) throw new Error(plan.refused)
    expect(plan.counts['too-big']).toBe(1)
    const out = await copy(link, vault, plan)
    expect(out.copied).toBe(1)
    expect(link.files.has(`${ROOT}/gba/Huge.srm`)).toBe(true)
  })

  it('keeps the two games folders apart: the same name on roms and roms2 is two saves', async () => {
    const link = new FakeLink()
    const vault = freshVault()
    link.put(ROOT, 'gba/Zelda.srm', Buffer.from('card-one-save'))
    link.put(ROOT2, 'gba/Zelda.srm', Buffer.from('card-two-save'))
    const out = await copy(link, vault, await look(link, vault, [ROOT, ROOT2]), { roots: [ROOT, ROOT2] })
    expect(out.copied).toBe(2)
    const index = JSON.parse(readFileSync(join(vault, 'handheld-wifi', 'index.json'), 'utf8'))
    expect(Object.keys(index.saves).sort()).toEqual([keyFor(ROOT, 'gba/Zelda.srm'), keyFor(ROOT2, 'gba/Zelda.srm')].sort())
  })

  it('a name from the handheld that is not a save never becomes a copy', async () => {
    const text = Buffer.from(`10\t1\t${ROOT}/gba/../../../etc/shadow.srm\u0000`)
    const parsed = parseListing(text, ROOT)
    expect(parsed.files).toHaveLength(0)
  })
})

describe('the link and the real sshd on 127.0.0.1', () => {
  const haveTool = (name: string) => (spawnSync(name, [], { encoding: 'utf8' }).error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT'
  // sshd refuses to start without its privilege-separation folder. The test does not create it (that is a system folder).
  const privsepFolder = existsSync('/run/sshd')
  const canRun = process.platform !== 'win32' && existsSync('/usr/sbin/sshd') && privsepFolder && ['ssh', 'ssh-keygen', 'ssh-keyscan'].every(haveTool)
  const why =
    process.platform === 'win32'
      ? 'Windows: this real-sshd test runs on Linux and macOS only'
      : !existsSync('/usr/sbin/sshd')
        ? 'OpenSSH server (sshd) is not installed here'
        : !privsepFolder
          ? 'sshd needs its privilege-separation folder /run/sshd, which is missing here (mkdir -p /run/sshd lets it run)'
          : 'an OpenSSH client tool is missing here'

  if (!canRun) {
    it.skip(`skipped, not run: ${why}`, () => {})
    return
  }

  let dir = ''
  let server: ChildProcess | null = null
  let port = 0
  let knownLine = ''

  it('starts a local sshd, pairs with it, and copies a save over the real ssh link', async () => {
    dir = mkdtempSync(join(tmpdir(), 'wifi-saves-sshd-'))
    const hostKey = join(dir, 'host_ed25519')
    const clientKey = join(dir, 'client_ed25519')
    const keyGen = (file: string) => spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', file])
    expect(keyGen(hostKey).status).toBe(0)
    expect(keyGen(clientKey).status).toBe(0)
    writeFileSync(join(dir, 'authorized_keys'), readFileSync(`${clientKey}.pub`))
    port = 20000 + Math.floor(Math.random() * 20000)
    const sshdConfig = join(dir, 'sshd_config')
    writeFileSync(
      sshdConfig,
      [
        `Port ${port}`,
        'ListenAddress 127.0.0.1',
        `HostKey ${hostKey}`,
        `PidFile ${join(dir, 'sshd.pid')}`,
        `AuthorizedKeysFile ${join(dir, 'authorized_keys')}`,
        'StrictModes no',
        'PubkeyAuthentication yes',
        'PasswordAuthentication no',
        'KbdInteractiveAuthentication no',
        'UsePAM no',
        'PermitRootLogin yes',
        'LogLevel ERROR',
        ''
      ].join('\n')
    )
    server = spawn('/usr/sbin/sshd', ['-D', '-e', '-f', sshdConfig], { stdio: 'ignore' })
    let up = false
    for (let i = 0; i < 50 && !up; i += 1) {
      const scan = spawnSync('ssh-keyscan', ['-t', 'ed25519', '-p', String(port), '127.0.0.1'], { encoding: 'utf8' })
      up = scan.status === 0 && scan.stdout.includes('ssh-ed25519')
      if (!up) await new Promise((r) => setTimeout(r, 100))
    }
    expect(up).toBe(true)

    const hostPub = readFileSync(`${hostKey}.pub`, 'utf8').trim().split(/\s+/)
    knownLine = `[127.0.0.1]:${port} ssh-ed25519 ${hostPub[1]}\n`
    const knownHostsPath = join(dir, 'known_hosts')
    writeFileSync(knownHostsPath, knownLine)
    const configPath = join(dir, 'ssh-config')
    const made = configText({ keyPath: clientKey, knownHostsPath, address: '127.0.0.1', platform: process.platform, port, user: userInfo().username })
    expect(made.ok).toBe(true)
    if (made.ok) writeFileSync(configPath, made.text)

    const link = sshLink(configPath)
    const pair = await findPaired({ link, knownHostsText: knownLine, address: '127.0.0.1', port })
    expect(pair.ok).toBe(true)

    // The fake handheld's games folder: real files on this machine, under the test's own folder.
    const games = join(dir, 'roms')
    mkdirSync(join(games, 'gba'), { recursive: true })
    mkdirSync(join(games, 'psp', 'ppsspp', 'PSP', 'SAVEDATA', 'ULUS-1'), { recursive: true })
    writeFileSync(join(games, 'gba', "Pokemon's Red.srm"), randomBytes(2048))
    writeFileSync(join(games, 'gba', 'Name $(touch hacked) `x`.srm'), randomBytes(512))
    writeFileSync(join(games, 'psp', 'ppsspp', 'PSP', 'SAVEDATA', 'ULUS-1', 'DATA.BIN'), randomBytes(700))
    writeFileSync(join(games, 'gba', 'secret-target.srm'), randomBytes(300))
    symlinkSync(join(games, 'gba', 'secret-target.srm'), join(games, 'gba', 'link.srm'))
    writeFileSync(join(games, 'gba', 'game.gba'), randomBytes(64))

    const vault = freshVault()
    const real = await link.list(games, new AbortController().signal)
    expect(real.ok).toBe(true)
    if (!real.ok) return
    const listed = parseListing(real.data, games)
    expect(listed.files.map((f: RemoteFile) => f.rel).sort()).toEqual(['gba/Name $(touch hacked) `x`.srm', "gba/Pokemon's Red.srm", 'gba/secret-target.srm', 'psp/ppsspp/PSP/SAVEDATA/ULUS-1/DATA.BIN'].sort())

    const realPlan = buildPlan([listed], parseStoredIndex({ format: 1, saves: {} }, [games])!)
    if ('refused' in realPlan) throw new Error(realPlan.refused)
    const out = await runCopy({ vault, plan: realPlan, link, signal: new AbortController().signal, progress: () => {}, roots: [games] })
    if ('refused' in out) throw new Error(out.refused)
    expect(out.status).toBe('done')
    expect(out.copied).toBe(4)
    expect(out.failed).toBe(0)
    // The file names with shell characters were read as names, not run: nothing was made by the test's "touch".
    expect(existsSync(join(games, 'gba', 'hacked'))).toBe(false)
    const index = JSON.parse(readFileSync(join(vault, 'handheld-wifi', 'index.json'), 'utf8'))
    const pokemon = index.saves[keyFor(games, "gba/Pokemon's Red.srm")]
    expect(sha(readFileSync(join(vault, 'handheld-wifi', 'objects', pokemon.versions[0].sha256)))).toBe(pokemon.versions[0].sha256)
    expect(readFileSync(join(vault, 'handheld-wifi', 'objects', pokemon.versions[0].sha256)).equals(readFileSync(join(games, 'gba', "Pokemon's Red.srm")))).toBe(true)
    // Nothing on the handheld's side was changed by reading it.
    expect(readdirSync(join(games, 'gba')).sort()).toEqual(['Name $(touch hacked) `x`.srm', "Pokemon's Red.srm", 'game.gba', 'link.srm', 'secret-target.srm'])
  }, 120_000)

  it('a key that the handheld does not have any more stops the check with the plain sentence', async () => {
    if (!server) throw new Error('sshd did not start in the test before')
    const wrong = `[127.0.0.1]:${port} ssh-ed25519 ${OTHER_KEY}\n`
    const link = sshLink(join(dir, 'ssh-config'))
    const result = await findPaired({ link, knownHostsText: wrong, address: '127.0.0.1', port })
    expect(result).toEqual({ ok: false, message: DIFFERENT_KEY })
  }, 30_000)

  it('stops the local sshd', () => {
    if (server?.pid) server.kill()
    server = null
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true })
    expect(existsSync(dir)).toBe(false)
  })
})

describe('the check helpers', () => {
  it('the ssh config for the test file keeps the same safety lines as the handheld config', () => {
    const made = configText({ keyPath: '/k/id', knownHostsPath: '/k/known', address: '192.168.1.20', platform: 'linux' })
    expect(made.ok).toBe(true)
    if (!made.ok) return
    for (const line of ['StrictHostKeyChecking yes', 'GlobalKnownHostsFile none', 'PasswordAuthentication no', 'ForwardAgent no', 'User ark']) {
      expect(made.text).toContain(line)
    }
  })
})
