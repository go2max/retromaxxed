import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as yauzl from 'yauzl'
import { redact } from '../src/core/logs'
import { bundleZip, cleanLines, DROP_MARK, gatherBundle, MAX_LOG_TOTAL_BYTES, parseSaveRequest } from '../src/core/help-bundle'
import type { Drive, Partition } from '../src/core/types'

// Fake values are built at run time, and every one is obviously made up.
const FAKE_PSK = ['not', 'a', 'key'].join('-')
const FAKE_NET = 'Fake Test Net'
const FAKE_PASS = 'pw-' + FAKE_PSK
const FAKE_TOKEN = 'tk-' + FAKE_PSK
const FAKE_USER = 'zz-test-user'
const FAKE_MAIL = 'nobody@example.invalid'
const FAKE_SERIAL = 'SN-TEST-0001'
const FAKE_IP = '192.0.2.44'
const FAKE_MAC = '00:11:22:33:44:55'

let root: string
let card: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-bundle-'))
  card = join(root, 'card')
  await mkdir(card, { recursive: true })
})
afterEach(() => rm(root, { recursive: true, force: true }))

async function write(base: string, files: Record<string, string | Buffer>) {
  for (const [rel, body] of Object.entries(files)) {
    const abs = join(base, ...rel.split('/'))
    await mkdir(join(abs, '..'), { recursive: true })
    await writeFile(abs, body)
  }
}

function part(label: string | null, mountPath: string | null): Partition {
  return { label, filesystem: 'FAT32', size: 100e6, mountPath }
}

function drive(partitions: Partition[]): Drive {
  return { id: 'test-card', name: 'Test card', size: 16e9, bus: 'sd', removable: true, system: false, partitions }
}

/** Hashes every file under a folder, so a test can show the card did not change. */
async function treeHash(dir: string): Promise<string> {
  const hash = createHash('sha256')
  const walk = async (d: string) => {
    for (const e of (await readdir(d, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(d, e.name)
      hash.update(p.slice(dir.length) + (e.isDirectory() ? '/' : e.isSymbolicLink() ? '->' : ''))
      if (e.isDirectory()) await walk(p)
      else if (e.isFile()) hash.update(await readFile(p))
    }
  }
  await walk(dir)
  return hash.digest('hex')
}

/** A card with a start-up partition, a games partition and a system partition, all with made-up content. */
async function sampleCard(options: { system?: boolean } = {}) {
  const boot = join(card, 'boot')
  const games = join(card, 'games')
  const system = join(card, 'system')
  await write(boot, {
    'boot.ini': [
      'setenv wifi_ssid "' + FAKE_NET + '"',
      'setenv wifi_psk ' + FAKE_PSK,
      'load mmc 1:1 ${kernel_loadaddr} Image',
      'load mmc 1:1 ${dtb_loadaddr} rk3326-test.dtb'
    ].join('\n') + '\n',
    Image: 'kernel bytes',
    'rk3326-test.dtb': 'dtb bytes',
    'wifikeyfile.txt': FAKE_PASS,
    'sd1p3_scan.log': 'Scan started\nScan result: clean\n'
  })
  await write(games, {
    'gba/Secret Game Title.gba': 'game bytes',
    'gba/gba_bios.bin': 'bios bytes',
    'saves/gba/Secret Game Title.srm': 'save bytes',
    'backup/arkosbackup.log': 'backup ok\n',
    'ports/app/update.log': `Ran as /home/${FAKE_USER}/ports\nmail ${FAKE_MAIL}\n`
  })
  if (options.system) {
    await write(system, { 'home/ark/.emulationstation/es_log.txt': 'Menu started\n' })
  }
  const partitions: Partition[] = [
    part('BOOT', boot),
    part('EASYROMS', games),
    ...(options.system ? [part('ARKOS', system)] : [])
  ]
  return drive(partitions)
}

const INFO = { appVersion: '0.0.0-test', computer: 'Test OS 1.0', now: new Date('2026-12-28T10:00:00Z') }

async function unzipNames(bytes: Buffer): Promise<Record<string, string>> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(bytes, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(err)
      const out: Record<string, string> = {}
      zip.readEntry()
      zip.on('entry', (entry: yauzl.Entry) => {
        zip.openReadStream(entry, (e, stream) => {
          if (e || !stream) return reject(e)
          const chunks: Buffer[] = []
          stream.on('data', (c: Buffer) => chunks.push(c))
          stream.on('end', () => {
            out[entry.fileName] = Buffer.concat(chunks).toString('utf8')
            zip.readEntry()
          })
        })
      })
      zip.on('end', () => resolve(out))
      zip.on('error', reject)
    })
  })
}

describe('cleanLines', () => {
  it('leaves an ordinary line alone', () => {
    expect(cleanLines('Loading kernel Image\n').text).toBe('Loading kernel Image\n')
  })

  it('drops Wi-Fi names and passwords, in lower and upper case', () => {
    const text = [`ssid="${FAKE_NET}"`, `psk=${FAKE_PSK}`, `PSK=${FAKE_PSK}`, `WIFI_PASSWORD=${FAKE_PASS}`].join('\n')
    const { text: out, dropped } = cleanLines(text)
    expect(dropped).toBe(4)
    expect(out).not.toContain(FAKE_NET)
    expect(out).not.toContain(FAKE_PSK)
    expect(out).not.toContain(FAKE_PASS)
  })

  it('drops RetroAchievements account names and tokens, including the cheevos keys', () => {
    const text = [
      `cheevos_username = ${FAKE_USER}`,
      `CHEEVOS_PASSWORD=${FAKE_PASS}`,
      `cheevos_token = ${FAKE_TOKEN}`
    ].join('\n')
    const out = cleanLines(text).text
    expect(out).not.toContain(FAKE_USER)
    expect(out).not.toContain(FAKE_PASS)
    expect(out).not.toContain(FAKE_TOKEN)
  })

  it('the value-removal layer alone also removes cheevos values, so one missed line is not enough', () => {
    expect(redact(`cheevos_username = ${FAKE_USER}`)).not.toContain(FAKE_USER)
    expect(redact(`CHEEVOS_PASSWORD=${FAKE_PASS}`)).not.toContain(FAKE_PASS)
    expect(redact(`cheevos_token: ${FAKE_TOKEN}`)).not.toContain(FAKE_TOKEN)
    expect(redact(`SERIAL_NUMBER=${FAKE_SERIAL}`)).not.toContain(FAKE_SERIAL)
  })

  it('drops the line when a key has its value on the next line', () => {
    const text = `before\ncheevos_password =\n${FAKE_PASS}\nafter`
    const out = cleanLines(text).text
    expect(out).not.toContain(FAKE_PASS)
    expect(out.split('\n')).toEqual(['before', DROP_MARK, DROP_MARK, 'after'])
  })

  it('removes IP addresses, MAC addresses and e-mail addresses from otherwise fine lines', () => {
    const text = `connected from ${FAKE_IP} mac ${FAKE_MAC} contact ${FAKE_MAIL}`
    const out = cleanLines(text).text
    expect(out).not.toContain(FAKE_IP)
    expect(out).not.toContain(FAKE_MAC)
    expect(out).not.toContain(FAKE_MAIL)
  })

  it('removes the computer user name from paths, but keeps the folder names that say nothing about a person', () => {
    const out = cleanLines(`open /home/${FAKE_USER}/roms and /home/ark/roms`).text
    expect(out).not.toContain(FAKE_USER)
    expect(out).toContain('/home/ark/roms')
  })

  it('removes serial numbers', () => {
    const out = cleanLines(`Serial Number: ${FAKE_SERIAL}\nSN=${FAKE_SERIAL}`).text
    expect(out).not.toContain(FAKE_SERIAL)
  })

  it('leaves out a long mixed letter-and-digit run it cannot check', () => {
    const run = 'Ab3' + 'x9'.repeat(20)
    expect(cleanLines(`see ${run} here`).text).toBe(`${DROP_MARK}`)
  })

  it('keeps a line whose key only ends with a value-like word', () => {
    expect(cleanLines(`psk=${FAKE_PSK}\nfine`).text.split('\n')).toEqual([DROP_MARK, 'fine'])
  })

  it('counts every line it leaves out', () => {
    expect(cleanLines(`psk=${FAKE_PSK}\nfine\npassword=${FAKE_PASS}`).dropped).toBe(2)
  })
})

describe('parseSaveRequest', () => {
  it('accepts a token and a list of ids', () => {
    expect(parseSaveRequest({ token: 'abc', include: ['summary', 'log-1'] })).toEqual({
      token: 'abc',
      include: ['summary', 'log-1']
    })
  })

  it('refuses anything else, including paths sent in place of ids', () => {
    expect(parseSaveRequest(null)).toBeNull()
    expect(parseSaveRequest({ token: 5, include: [] })).toBeNull()
    expect(parseSaveRequest({ token: 'a', include: 'summary' })).toBeNull()
    expect(parseSaveRequest({ token: 'a', include: [{ path: '/etc/passwd' }] })).toBeNull()
    expect(parseSaveRequest({ token: 'a'.repeat(65), include: [] })).toBeNull()
    expect(parseSaveRequest({ token: 'a', include: Array(501).fill('x') })).toBeNull()
  })
})

describe('gatherBundle', () => {
  it('lists only the allowed files, and never games, BIOS files, saves or Wi-Fi key files', async () => {
    const d = await sampleCard({ system: true })
    const gathered = await gatherBundle(d, INFO)
    const names = gathered.files.map((f) => f.name)
    expect(names).toEqual(
      expect.arrayContaining(['summary.txt', 'start-up/boot.ini.txt', 'start-up/files.txt'])
    )
    const everything = gathered.files.map((f) => f.text).join('\n')
    expect(everything).not.toContain('Secret Game Title')
    expect(everything).not.toContain('bios bytes')
    expect(everything).not.toContain('save bytes')
    expect(everything).not.toContain(FAKE_PASS)
    expect(everything).not.toContain(FAKE_PSK)
    expect(everything).not.toContain(FAKE_NET)
  })

  it('lists start-up files by name and hash, and says when one is missing', async () => {
    const d = await sampleCard()
    const { files, notes } = await gatherBundle(d, INFO)
    const list = files.find((f) => f.id === 'start-up-files')!.text
    expect(list).toContain('Image  ')
    expect(list).toContain('rk3326-test.dtb  ')
    expect(list).toContain(createHash('sha256').update('kernel bytes').digest('hex'))
    expect(notes.join('\n')).not.toContain('wifikeyfile')
  })

  it('finishes and says what is missing when the start-up partition cannot be read', async () => {
    const d = await sampleCard()
    d.partitions[0]!.mountPath = null
    const { files, notes } = await gatherBundle(d, INFO)
    expect(files.some((f) => f.id === 'boot-ini')).toBe(false)
    expect(notes.join('\n')).toContain('The start-up partition could not be read on this computer')
    expect(files.some((f) => f.name === 'summary.txt')).toBe(true)
  })

  it('says when no logs were found, instead of leaving the logs out in silence', async () => {
    const d = await sampleCard()
    await rm(join(card, 'games', 'backup'), { recursive: true })
    await rm(join(card, 'games', 'ports'), { recursive: true })
    await rm(join(card, 'boot', 'sd1p3_scan.log'))
    const { notes } = await gatherBundle(d, INFO)
    expect(notes).toContain('No logs were found on this card.')
  })

  it('says boot.ini is missing rather than calling it fine', async () => {
    const d = await sampleCard()
    await rm(join(card, 'boot', 'boot.ini'))
    const { notes } = await gatherBundle(d, INFO)
    expect(notes).toContain('No boot.ini was found on the start-up partition.')
  })

  it('leaves out a boot.ini that is not text, and says so', async () => {
    const d = await sampleCard()
    await writeFile(join(card, 'boot', 'boot.ini'), Buffer.from([0x6c, 0x00, 0x6f, 0xff]))
    const { files, notes } = await gatherBundle(d, INFO)
    expect(files.some((f) => f.id === 'boot-ini')).toBe(false)
    expect(notes).toContain('boot.ini is not text, so it is left out.')
  })

  it('cleans boot.ini line by line', async () => {
    const d = await sampleCard()
    const { files } = await gatherBundle(d, INFO)
    const ini = files.find((f) => f.id === 'boot-ini')!.text
    expect(ini).not.toContain(FAKE_PSK)
    expect(ini).not.toContain(FAKE_NET)
    expect(ini).toContain('load mmc 1:1 ${kernel_loadaddr} Image')
  })

  it('takes the cleaned logs one by one, each with its own file, and leaves out a link in place of a log', async () => {
    const d = await sampleCard({ system: true })
    await writeFile(join(root, 'outside.log'), `psk=${FAKE_PSK}\n`)
    await symlink(join(root, 'outside.log'), join(card, 'games', 'ports', 'app', 'linked.log'))
    const { files } = await gatherBundle(d, INFO)
    const logs = files.filter((f) => f.name.startsWith('logs/'))
    expect(logs.length).toBeGreaterThanOrEqual(3)
    const everything = logs.map((f) => f.text).join('\n')
    expect(everything).not.toContain(FAKE_USER)
    expect(everything).not.toContain(FAKE_MAIL)
    expect(everything).not.toContain(FAKE_PSK)
    expect(everything).not.toContain('outside')
  })

  it('leaves out a log with bytes that are not text, and says so', async () => {
    const d = await sampleCard()
    await write(join(card, 'games', 'backup'), { 'arkosbackup.log': Buffer.from([0x6f, 0x6b, 0x20, 0xff, 0x0a]) })
    const { files, notes } = await gatherBundle(d, INFO)
    expect(files.filter((f) => f.name.startsWith('logs/')).map((f) => f.text).join('')).not.toContain('\uFFFD')
    expect(notes.some((n) => n.includes('has bytes that are not text'))).toBe(true)
  })

  it('cuts a huge log and keeps the whole bundle of logs under its limit', async () => {
    const d = await sampleCard()
    const big = Array.from({ length: 300_000 }, (_, i) => `line ${i} of a very long log that keeps going`).join('\n')
    await write(join(card, 'games', 'ports', 'huge'), { 'update.log': big })
    const { files } = await gatherBundle(d, INFO)
    const total = files.filter((f) => f.name.startsWith('logs/')).reduce((n, f) => n + Buffer.byteLength(f.text), 0)
    expect(total).toBeLessThanOrEqual(MAX_LOG_TOTAL_BYTES)
    const hugeOne = files.find((f) => f.label.includes('update.log') && f.text.includes('only the newest part'))
    expect(hugeOne).toBeDefined()
  })

  it('leaves the card exactly as it was', async () => {
    const d = await sampleCard({ system: true })
    const before = await treeHash(card)
    await gatherBundle(d, INFO)
    expect(await treeHash(card)).toBe(before)
  })

  it('makes a zip holding exactly the files it is given, with / in names', async () => {
    const d = await sampleCard()
    const { files } = await gatherBundle(d, INFO)
    const chosen = files.filter((f) => f.id !== 'boot-ini')
    const zip = await unzipNames(await bundleZip(chosen, INFO.now))
    expect(Object.keys(zip).sort()).toEqual(chosen.map((f) => f.name).sort())
    for (const f of chosen) expect(zip[f.name]).toBe(f.text)
    expect(Object.keys(zip).some((n) => n.includes('\\'))).toBe(false)
  })

  it('the summary says what it could not read, and asks for a read before posting', async () => {
    const d = await sampleCard()
    d.partitions[0]!.mountPath = null
    const { files } = await gatherBundle(d, INFO)
    const summary = files.find((f) => f.name === 'summary.txt')!.text
    expect(summary).toContain('Cleaning is automatic and can miss things.')
    expect(summary).toContain('What could not be read or was left out:')
    expect(summary).toContain('The start-up partition could not be read')
  })
})
