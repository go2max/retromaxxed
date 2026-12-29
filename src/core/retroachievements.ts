/**
 * RetroAchievements login (issue #37): the checks and the request text. The request is written to the games card and
 * the handheld reads it at its next start (handheld/payload/boot.sh, retro_stage). Nothing here sends anything anywhere.
 *
 * A password is kept only as long as the request needs it. It is never put in a message, a record, a preview or an
 * error: the checks below return a short reason code, and the window words it.
 */

export const RETRO_REQUEST_FILE = 'retroachievements-request.txt'
export const RETRO_REQUEST_LIMIT = 1024
const USERNAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/
/** Printable ASCII, no quote mark and no backslash, so the value sits in RetroArch's quotes unchanged. */
const PASSWORD_CHARS = /^[ -~]+$/

export type RetroReason = 'username-empty' | 'username-chars' | 'password-empty' | 'password-chars' | 'password-long'

export function checkUsername(value: unknown): RetroReason | null {
  if (typeof value !== 'string' || value.trim() === '') return 'username-empty'
  return USERNAME.test(value) ? null : 'username-chars'
}

export function checkPassword(value: unknown): RetroReason | null {
  if (typeof value !== 'string' || value === '') return 'password-empty'
  if (value.length > 256) return 'password-long'
  if (!PASSWORD_CHARS.test(value) || value.includes('"') || value.includes('\\')) return 'password-chars'
  return null
}

/** The plain sentence for each reason. It never repeats what was typed. */
export function reasonWords(reason: RetroReason): string {
  switch (reason) {
    case 'username-empty':
      return 'Type your RetroAchievements user name.'
    case 'username-chars':
      return 'The user name can use letters, numbers, dots, dashes and underscores, up to 40 characters, and must start with a letter or number.'
    case 'password-empty':
      return 'Type your RetroAchievements password.'
    case 'password-long':
      return 'The password is too long. Up to 256 characters.'
    case 'password-chars':
      return 'The password can use letters, numbers and common symbols. Quote marks and backslashes cannot be used.'
  }
}

export type RetroWish = { kind: 'on'; username: string; password: string } | { kind: 'off' }

/** Reads what the window sent: only the two fields, both checked. Returns the wish, or the reason it is refused. */
export function wishFrom(args: unknown): { ok: true; wish: RetroWish } | { ok: false; reason: RetroReason | 'shape' } {
  if (typeof args !== 'object' || args === null) return { ok: false, reason: 'shape' }
  const { wish, username, password } = args as Record<string, unknown>
  if (wish === 'off') return { ok: true, wish: { kind: 'off' } }
  if (wish !== 'on') return { ok: false, reason: 'shape' }
  const userReason = checkUsername(username)
  if (userReason) return { ok: false, reason: userReason }
  const passReason = checkPassword(password)
  if (passReason) return { ok: false, reason: passReason }
  return { ok: true, wish: { kind: 'on', username: username as string, password: password as string } }
}

/** The request file's text. The handheld checks the same shape. Returns null when the wish is not valid. */
export function requestText(wish: RetroWish): string | null {
  if (wish.kind === 'off') return 'format=1\nwish=off\n'
  if (checkUsername(wish.username) !== null || checkPassword(wish.password) !== null) return null
  return `format=1\nwish=on\nusername=${wish.username}\npassword=${wish.password}\n`
}

/** What the window shows before saving. The password is never shown: only that it is set. */
export function previewLines(wish: RetroWish): string[] {
  if (wish.kind === 'off') {
    return ['The handheld puts back the RetroArch lines it changed.', 'A password that was there before is not given back: it was not kept.']
  }
  return [
    `User name: ${wish.username}`,
    'Password: hidden',
    'The handheld writes these into both RetroArch settings files at its next start, and turns achievements on.'
  ]
}
