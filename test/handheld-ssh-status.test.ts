import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fingerprintOf, shortCodeOf } from '../src/core/ssh-switch'
import statusScript from '../handheld/screens/50-status.sh?raw'

/** A real ed25519 public key, made at run time. Its fingerprint is used for the answer file. */
function fingerprint(): string {
  const { publicKey } = generateKeyPairSync('ed25519')
  const der = publicKey.export({ type: 'spki', format: 'der' })
  const raw = Buffer.from(der.subarray(der.length - 32))
  const name = Buffer.from('ssh-ed25519')
  const len = (n: number) => {
    const b = Buffer.alloc(4)
    b.writeUInt32BE(n)
    return b
  }
  return fingerprintOf(Buffer.concat([len(name.length), name, len(raw.length), raw]).toString('base64'))
}

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ssh-status-'))
  mkdirSync(join(dir, 'card'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** Runs the Status screen's own function, from the shipped file, with the card folder set. */
function lines(setup: (card: string) => void): string[] {
  const card = join(dir, 'card')
  setup(card)
  const script = join(dir, 'status.sh')
  writeFileSync(script, `screen_entry() { :; }\n${statusScript}\nCARD='${card}'\nssh_status_lines\n`)
  const out = spawnSync('bash', [script], { encoding: 'utf8', timeout: 10000 })
  expect(out.status).toBe(0)
  return out.stdout.split('\n').filter((l) => l !== '')
}

function answer(fp: string, over: Partial<Record<string, string>> = {}): string {
  const v: Record<string, string> = {
    format: '1', state: 'on', address: '192.168.1.20', port: '22', fingerprint: fp, day: '2027-01-05', ...over
  }
  return `format=${v.format}\nstate=${v.state}\naddress=${v.address}\nport=${v.port}\nfingerprint=${v.fingerprint}\nday=${v.day}\n`
}

// The screen runs on the handheld (Linux, bash 5) only. A Mac's own bash is older and has no mapfile.
describe.runIf(process.platform === 'linux')('the Status page and the answer file', () => {
  it('shows on, the address and the short code for a sound answer', () => {
    const fp = fingerprint()
    const out = lines((card) => writeFileSync(join(card, 'ssh-answer.txt'), answer(fp)))
    expect(out).toEqual(['This computer may connect: on', 'Address: 192.168.1.20', `Code: ${shortCodeOf(fp)}`, 'As of: 2027-01-05'])
  })

  it('shows nothing when the answer says off, or there is no answer', () => {
    expect(lines((card) => writeFileSync(join(card, 'ssh-answer.txt'), 'format=1\nstate=off\naddress=-\nport=-\nfingerprint=-\nday=2027-01-05\n'))).toEqual([])
    expect(lines(() => {})).toEqual([])
  })

  it('shows nothing for a broken answer file', () => {
    const fp = fingerprint()
    const broken = [
      answer(fp).slice(0, -1),
      answer(fp, { address: '8.8.8.8' }),
      answer(fp, { address: '192.168.1.300' }),
      answer(fp, { port: '22x' }),
      answer(fp, { fingerprint: 'SHA256:short' }),
      answer(fp, { day: '2027-13-01' }),
      answer(fp, { format: '2' }),
      answer(fp) + 'extra=1\n',
      answer(fp).replace('\n', '\r\n'),
      'not an answer at all\n'
    ]
    for (const text of broken) {
      expect(lines((card) => writeFileSync(join(card, 'ssh-answer.txt'), text))).toEqual([])
    }
  })

  it('does not follow a link for the answer file', () => {
    const fp = fingerprint()
    const real = join(dir, 'real.txt')
    writeFileSync(real, answer(fp))
    expect(lines((card) => symlinkSync(real, join(card, 'ssh-answer.txt')))).toEqual([])
  })

  it('computes the same short code as the desktop app', () => {
    const fp = fingerprint()
    const out = lines((card) => writeFileSync(join(card, 'ssh-answer.txt'), answer(fp)))
    expect(out[2]).toBe(`Code: ${shortCodeOf(fp)}`)
  })
})
