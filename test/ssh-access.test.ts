import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  ANSWER_FILE,
  REQUEST_FILE,
  buildRequest,
  checkKeyLine,
  fingerprintMatches,
  isCalendarDate,
  parseAnswer,
  parseRequest,
  wishIsOn
} from '../src/core/ssh-access'

// Keys are made at run time, so no key text is kept in the repository. Only the public half is ever used here.
function ed25519Line(): string {
  const { publicKey } = generateKeyPairSync('ed25519')
  const raw = publicKey.export({ format: 'der', type: 'spki' }) as Buffer
  const point = raw.subarray(raw.length - 32)
  const type = Buffer.from('ssh-ed25519')
  const u32 = (n: number): Buffer => {
    const b = Buffer.alloc(4)
    b.writeUInt32BE(n)
    return b
  }
  const blob = Buffer.concat([u32(type.length), type, u32(point.length), point])
  return `ssh-ed25519 ${blob.toString('base64')}`
}

const FP = `SHA256:${'A'.repeat(43)}`

describe('the names of the two card files', () => {
  it('uses fixed names in the card folder', () => {
    expect(REQUEST_FILE).toBe('ssh-request.txt')
    expect(ANSWER_FILE).toBe('ssh-answer.txt')
  })
})

describe('calendar dates', () => {
  it('accepts real days and refuses days that do not exist', () => {
    expect(isCalendarDate('2027-03-31')).toBe(true)
    expect(isCalendarDate('2028-02-29')).toBe(true)
    expect(isCalendarDate('2027-02-29')).toBe(false)
    expect(isCalendarDate('2027-13-01')).toBe(false)
    expect(isCalendarDate('2027-3-1')).toBe(false)
    expect(isCalendarDate('27-03-31')).toBe(false)
  })
})

describe('the key line', () => {
  it('accepts one plain ed25519 key', () => {
    const line = ed25519Line()
    expect(checkKeyLine(line)).toEqual({ ok: true, value: line })
  })

  it('refuses a key with options in front', () => {
    const line = ed25519Line()
    expect(checkKeyLine(`no-pty ${line}`).ok).toBe(false)
    expect(checkKeyLine(`command="id" ${line}`).ok).toBe(false)
  })

  it('refuses a comment after the key', () => {
    expect(checkKeyLine(`${ed25519Line()} desk`).ok).toBe(false)
  })

  it('refuses another key type', () => {
    const line = ed25519Line().replace('ssh-ed25519 ', 'ssh-rsa ')
    expect(checkKeyLine(line).ok).toBe(false)
  })

  it('refuses a key with a newline or a carriage return inside it', () => {
    const line = ed25519Line()
    expect(checkKeyLine(`${line}\nssh-ed25519 AAAA`).ok).toBe(false)
    expect(checkKeyLine(`${line}\r`).ok).toBe(false)
  })

  it('refuses a key of the wrong size', () => {
    const line = ed25519Line()
    expect(checkKeyLine(line.slice(0, -4)).ok).toBe(false)
    expect(checkKeyLine(`${line}AAAA`).ok).toBe(false)
  })

  it('refuses a key whose inner length is not 32', () => {
    // A blob with the right size and type name but a different key length field.
    const bad = Buffer.alloc(51)
    bad.writeUInt32BE(11, 0)
    bad.write('ssh-ed25519', 4)
    bad.writeUInt32BE(31, 15)
    expect(checkKeyLine(`ssh-ed25519 ${bad.toString('base64')}`).ok).toBe(false)
  })

  it('refuses characters outside base64', () => {
    const line = ed25519Line()
    expect(checkKeyLine(line.replace('A', '*')).ok).toBe(false)
  })
})

describe('reading a request', () => {
  const line = ed25519Line()

  it('reads on, off and until a date', () => {
    expect(parseRequest(`format=1\nwish=on\nkey=${line}\n`)).toEqual({ ok: true, value: { wish: { kind: 'on' }, keyLine: line } })
    expect(parseRequest(`format=1\nwish=off\nkey=${line}\n`)).toEqual({ ok: true, value: { wish: { kind: 'off' }, keyLine: line } })
    expect(parseRequest(`format=1\nwish=until=2027-03-31\nkey=${line}\n`)).toEqual({
      ok: true,
      value: { wish: { kind: 'until', date: '2027-03-31' }, keyLine: line }
    })
  })

  it('refuses a version it does not know', () => {
    expect(parseRequest(`format=2\nwish=on\nkey=${line}\n`).ok).toBe(false)
  })

  it('refuses a missing final line break', () => {
    expect(parseRequest(`format=1\nwish=on\nkey=${line}`).ok).toBe(false)
  })

  it('refuses a request with extra lines, including a key smuggled in as a second line', () => {
    expect(parseRequest(`format=1\nwish=on\nkey=${line}\nkey=${line}\n`).ok).toBe(false)
    expect(parseRequest(`format=1\nwish=on\nkey=${line}\n\n`).ok).toBe(false)
  })

  it('refuses a wish it does not know, and an until date that is not real', () => {
    expect(parseRequest(`format=1\nwish=maybe\nkey=${line}\n`).ok).toBe(false)
    expect(parseRequest(`format=1\nwish=until=2027-02-30\nkey=${line}\n`).ok).toBe(false)
  })

  it('refuses a carriage return at the end of a line', () => {
    expect(parseRequest(`format=1\r\nwish=on\r\nkey=${line}\r\n`).ok).toBe(false)
  })

  it('refuses a request that is too big', () => {
    expect(parseRequest(`format=1\nwish=on\nkey=${line}\n${'x'.repeat(2000)}`).ok).toBe(false)
  })

  it('refuses a key with options, even when the rest is right', () => {
    expect(parseRequest(`format=1\nwish=on\nkey=command="id" ${line}\n`).ok).toBe(false)
  })

  it('refuses a key line that does not start with key=', () => {
    expect(parseRequest(`format=1\nwish=on\nnotkey=${line}\n`).ok).toBe(false)
  })
})

describe('building a request', () => {
  const line = ed25519Line()

  it('writes text that reads back to the same wish and key', () => {
    const built = buildRequest({ kind: 'until', date: '2027-03-31' }, line)
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(parseRequest(built.value)).toEqual({ ok: true, value: { wish: { kind: 'until', date: '2027-03-31' }, keyLine: line } })
  })

  it('refuses a key that is not plain ed25519, so nothing bad reaches the card', () => {
    expect(buildRequest({ kind: 'on' }, `no-pty ${line}`).ok).toBe(false)
  })
})

describe('whether the wish is on today', () => {
  it('is on for on, off for off, and until a date through that day', () => {
    expect(wishIsOn({ kind: 'on' }, '2027-01-05')).toBe(true)
    expect(wishIsOn({ kind: 'off' }, '2027-01-05')).toBe(false)
    expect(wishIsOn({ kind: 'until', date: '2027-01-05' }, '2027-01-05')).toBe(true)
    expect(wishIsOn({ kind: 'until', date: '2027-01-05' }, '2027-01-06')).toBe(false)
  })
})

describe('reading the answer', () => {
  const good = `format=1\nstate=on\naddress=192.168.1.20\nport=22\nfingerprint=${FP}\nday=2027-01-05\n`

  it('reads a sound answer', () => {
    expect(parseAnswer(good)).toEqual({
      ok: true,
      value: { state: 'on', address: '192.168.1.20', port: 22, fingerprint: FP, day: '2027-01-05' }
    })
  })

  it('refuses a bad address, port, fingerprint or day', () => {
    expect(parseAnswer(good.replace('192.168.1.20', '192.168.1.300')).ok).toBe(false)
    expect(parseAnswer(good.replace('192.168.1.20', '192.168.01.20')).ok).toBe(false)
    expect(parseAnswer(good.replace('port=22', 'port=022')).ok).toBe(false)
    expect(parseAnswer(good.replace('port=22', 'port=0')).ok).toBe(false)
    expect(parseAnswer(good.replace(FP, 'MD5:abc')).ok).toBe(false)
    expect(parseAnswer(good.replace('2027-01-05', '2027-02-30')).ok).toBe(false)
  })

  it('reads an off answer with dashes for the parts it does not have', () => {
    expect(parseAnswer('format=1\nstate=off\naddress=-\nport=-\nfingerprint=-\nday=2027-01-05\n')).toEqual({
      ok: true,
      value: { state: 'off', address: null, port: null, fingerprint: null, day: '2027-01-05' }
    })
    expect(parseAnswer('format=1\nstate=off\naddress=192.168.1.20\nport=-\nfingerprint=-\nday=2027-01-05\n').ok).toBe(false)
  })

  it('refuses an answer with a state it does not know', () => {
    expect(parseAnswer(good.replace('state=on', 'state=maybe')).ok).toBe(false)
  })

  it('refuses an answer with too few or too many lines', () => {
    expect(parseAnswer(good.split('\n').slice(0, 5).join('\n') + '\n').ok).toBe(false)
    expect(parseAnswer(good + 'extra=1\n').ok).toBe(false)
  })
})

describe('matching the fingerprint', () => {
  const answer = { state: 'on' as const, address: '192.168.1.20', port: 22, fingerprint: FP, day: '2027-01-05' }

  it('is connected only when the fingerprint is the one expected', () => {
    expect(fingerprintMatches(answer, FP)).toBe(true)
    expect(fingerprintMatches(answer, `SHA256:${'B'.repeat(43)}`)).toBe(false)
  })

  it('is never connected when no fingerprint is known yet', () => {
    expect(fingerprintMatches(answer, null)).toBe(false)
  })
})
