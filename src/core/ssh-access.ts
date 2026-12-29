/**
 * "Let this computer connect" (issue #32): the rules for the two small files that pass between this computer and
 * the handheld through the card. Both are read as untrusted text. Nothing here touches a disk or a network.
 *
 * Request file (written by this computer, read by the handheld at each start), in roms/rk3326-studio/:
 *   format=1
 *   wish=on            or wish=off, or wish=until=2027-03-31
 *   key=ssh-ed25519 <68 base64 characters>
 *
 * Answer file (written by the handheld after it has done what the request asked):
 *   format=1
 *   state=on           or state=off
 *   address=192.168.1.20
 *   port=22
 *   fingerprint=SHA256:<43 characters>
 *   day=2027-01-05
 *
 * The public key is the only key that ever goes on the card. A key with options, a comment, a second line or a
 * wrong length is refused, so a request cannot add anything but one plain key.
 */

export const REQUEST_FILE = 'ssh-request.txt'
export const ANSWER_FILE = 'ssh-answer.txt'
/** A request is a few hundred bytes. Anything bigger is refused before it is read. */
export const MAX_REQUEST_BYTES = 1024
export const MAX_ANSWER_BYTES = 1024

/** The base64 of "\0\0\0\x0bssh-ed25519" followed by the start of the next field. Every ed25519 key starts with it. */
const ED25519_PREFIX = 'AAAAC3NzaC1lZDI1NTE5'
/** An ed25519 public blob is 4 + 11 + 4 + 32 = 51 bytes, which is 68 base64 characters with no padding. */
const ED25519_BLOB_BYTES = 51
const KEY_LINE = /^ssh-ed25519 ([A-Za-z0-9+/]{68})$/

export type SshWish = { kind: 'on' } | { kind: 'off' } | { kind: 'until'; date: string }

export interface SshRequest {
  wish: SshWish
  /** The whole key line, "ssh-ed25519 <base64>". Nothing after the base64. */
  keyLine: string
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; reason: string }

export interface SshAnswer {
  state: 'on' | 'off'
  /** Null for an answer that says "off": the handheld then has no address or key to report. */
  address: string | null
  port: number | null
  fingerprint: string | null
  day: string
}

/** True for YYYY-MM-DD that names a real calendar day (2027-02-30 is not one). */
export function isCalendarDate(text: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (!m) return false
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

/** Checks one key line strictly: type ed25519, one base64 blob of the right size and type name, nothing else. */
export function checkKeyLine(line: string): ParseResult<string> {
  const m = KEY_LINE.exec(line)
  const data = m?.[1]
  if (data === undefined) return { ok: false, reason: 'the key is not one plain ssh-ed25519 public key on one line' }
  const blob = Buffer.from(data, 'base64')
  if (blob.length !== ED25519_BLOB_BYTES) return { ok: false, reason: 'the key has the wrong length' }
  if (blob.toString('base64') !== data) return { ok: false, reason: 'the key is not valid base64' }
  if (data.slice(0, ED25519_PREFIX.length) !== ED25519_PREFIX) return { ok: false, reason: 'the key is not ed25519' }
  // Bytes 0-3: length of the type name (11). Bytes 4-14: "ssh-ed25519". Bytes 15-18: length of the key (32).
  if (blob.readUInt32BE(15) !== 32) return { ok: false, reason: 'the key has the wrong inner length' }
  return { ok: true, value: line }
}

/** Reads a request file. Any other shape, size or value is refused whole. */
export function parseRequest(text: string): ParseResult<SshRequest> {
  if (Buffer.byteLength(text, 'utf8') > MAX_REQUEST_BYTES) return { ok: false, reason: 'the request is too big' }
  if (!text.endsWith('\n')) return { ok: false, reason: 'the request must end with a line break' }
  const lines = text.slice(0, -1).split('\n')
  const [formatLine = '', wishText = '', keyText = ''] = lines
  if (lines.length !== 3) return { ok: false, reason: 'the request must have exactly three lines' }
  if (formatLine !== 'format=1') return { ok: false, reason: 'the request format is not one this app reads' }

  const wishLine = /^wish=(on|off|until=(\d{4}-\d{2}-\d{2}))$/.exec(wishText)
  if (!wishLine) return { ok: false, reason: 'the wish is not on, off or until a date' }
  const [, wishWord = '', untilDate = ''] = wishLine
  let wish: SshWish
  if (wishWord === 'on') wish = { kind: 'on' }
  else if (wishWord === 'off') wish = { kind: 'off' }
  else {
    if (!isCalendarDate(untilDate)) return { ok: false, reason: 'the until date is not a real date' }
    wish = { kind: 'until', date: untilDate }
  }

  if (!keyText.startsWith('key=')) return { ok: false, reason: 'the key line is missing' }
  const key = checkKeyLine(keyText.slice('key='.length))
  if (!key.ok) return key
  return { ok: true, value: { wish, keyLine: key.value } }
}

/** Builds the request text. It is checked first, so a bad key or date never reaches the card. */
export function buildRequest(wish: SshWish, keyLine: string): ParseResult<string> {
  const key = checkKeyLine(keyLine)
  if (!key.ok) return key
  if (wish.kind === 'until' && !isCalendarDate(wish.date)) return { ok: false, reason: 'the until date is not a real date' }
  const wishText = wish.kind === 'until' ? `until=${wish.date}` : wish.kind
  return { ok: true, value: `format=1\nwish=${wishText}\nkey=${keyLine}\n` }
}

/** Whether the wish means SSH should be on on a given day (YYYY-MM-DD). An "until" date counts as on through that day. */
export function wishIsOn(wish: SshWish, today: string): boolean {
  if (wish.kind === 'on') return true
  if (wish.kind === 'off') return false
  return today <= wish.date
}

const FINGERPRINT = /^SHA256:[A-Za-z0-9+/]{43}$/
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/

/** Reads the handheld's answer. Unknown or odd text is refused, so the desktop never shows a guess as a fact. */
export function parseAnswer(text: string): ParseResult<SshAnswer> {
  if (Buffer.byteLength(text, 'utf8') > MAX_ANSWER_BYTES) return { ok: false, reason: 'the answer is too big' }
  if (!text.endsWith('\n')) return { ok: false, reason: 'the answer must end with a line break' }
  const lines = text.slice(0, -1).split('\n')
  if (lines.length !== 6) return { ok: false, reason: 'the answer must have six lines' }
  const get = (i: number, key: string): string | null => {
    const line = lines[i] ?? ''
    return line.startsWith(`${key}=`) ? line.slice(key.length + 1) : null
  }
  if (lines[0] !== 'format=1') return { ok: false, reason: 'the answer format is not one this app reads' }

  const state = get(1, 'state')
  if (state !== 'on' && state !== 'off') return { ok: false, reason: 'the answer state is not on or off' }
  const day = get(5, 'day') ?? ''
  if (!isCalendarDate(day)) return { ok: false, reason: 'the day is not a real date' }

  // An "off" answer carries dashes where an "on" answer has its address, port and fingerprint.
  if (state === 'off') {
    if (get(2, 'address') !== '-' || get(3, 'port') !== '-' || get(4, 'fingerprint') !== '-') {
      return { ok: false, reason: 'an off answer must have dashes for address, port and fingerprint' }
    }
    return { ok: true, value: { state, address: null, port: null, fingerprint: null, day } }
  }

  const address = get(2, 'address') ?? ''
  const ip = IPV4.exec(address)
  if (!ip || ip.slice(1).some((part) => Number(part) > 255 || (part.length > 1 && part.startsWith('0')))) {
    return { ok: false, reason: 'the address is not an IPv4 address' }
  }

  const port = Number(get(3, 'port'))
  if (!Number.isInteger(port) || port < 1 || port > 65535 || get(3, 'port') !== String(port)) {
    return { ok: false, reason: 'the port is not a port number' }
  }

  const fingerprint = get(4, 'fingerprint') ?? ''
  if (!FINGERPRINT.test(fingerprint)) return { ok: false, reason: 'the fingerprint is not a SHA256 fingerprint' }

  return { ok: true, value: { state, address, port, fingerprint, day } }
}

/**
 * Whether the answer matches the fingerprint this computer expects. Only a match means "Connected". Without an
 * expected fingerprint (first connection) the answer is shown as "found, not yet checked" and never as connected.
 */
export function fingerprintMatches(answer: SshAnswer, expected: string | null): boolean {
  return expected !== null && answer.state === 'on' && answer.fingerprint === expected
}
