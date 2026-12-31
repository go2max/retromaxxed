/**
 * The short list of community tools this project checks itself (issue #162). The list lives in data/community-tools.json
 * and changes only by reviewed pull request. This file says what one entry must look like, and refuses anything that
 * does not match. It reads nothing from a card and makes no network call.
 *
 * Every entry needs a fixed version, a download pinned to one commit, a size and a SHA-256 that were computed from that
 * download, the files it puts on the card, what it changes, how to remove it, and who checked it and when.
 */

export const COMMUNITY_FORMAT = 1
/** Largest download a listed tool may have, in bytes. Tools are small scripts and small programs. */
export const MAX_TOOL_BYTES = 20 * 1024 * 1024
/** Most files one tool may put in the tools folder. Matches MAX_TOOL_FILES in changes.ts. */
export const MAX_TOOL_FILES = 8
export const SYSTEMS = ['arkos', 'darkos'] as const
export type SystemName = (typeof SYSTEMS)[number]
export const REAL_HANDHELD_NOTE = 'not-tried'

export interface ToolCheck {
  /** Who checked it, in plain words (a name or a role). */
  by: string
  /** The day it was checked, YYYY-MM-DD. */
  when: string
  /** One plain sentence: what was looked at. */
  what: string
}

export interface CommunityTool {
  id: string
  name: string
  what: string
  author: string
  licence: string
  /** Where the project is published. https only. */
  source: string
  version: string
  /** Where the fixed file is downloaded. Must point at one commit on raw.githubusercontent.com. */
  download: string
  bytes: number
  sha256: string
  systems: (typeof SYSTEMS)[number][]
  /** File names the tool puts in the tools folder of the games card. Plain names only. */
  files: string[]
  /** What it changes on the handheld, beyond the files above. */
  changes: string
  /** How to remove it. */
  removal: string
  checks: ToolCheck[]
  /** Always "not-tried" until someone has run it on a real handheld and says so. */
  realHandheld: typeof REAL_HANDHELD_NOTE
}

export interface CommunityList {
  format: typeof COMMUNITY_FORMAT
  tools: CommunityTool[]
}

const TOP_KEYS = ['format', 'tools'] as const
const TOOL_KEYS = [
  'id',
  'name',
  'what',
  'author',
  'licence',
  'source',
  'version',
  'download',
  'bytes',
  'sha256',
  'systems',
  'files',
  'changes',
  'removal',
  'checks',
  'realHandheld'
] as const
const CHECK_KEYS = ['by', 'when', 'what'] as const

const ID = /^[a-z0-9][a-z0-9-]{1,40}$/
const HEX64 = /^[0-9a-f]{64}$/
const HEX40 = /^[0-9a-f]{40}$/
const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/
const DAY = /^\d{4}-\d{2}-\d{2}$/
/** A file name a Windows card accepts: no reserved characters, no leading dot, no trailing dot or space. */
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._()+-]{0,79}$/
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i
const CONTROL = /[\u0000-\u001f\u007f]/
/** Only this host may serve a listed download, and only at a path that names one commit. */
const DOWNLOAD_HOST = 'raw.githubusercontent.com'

export type CheckResult = { ok: true; list: CommunityList } | { ok: false; problems: string[] }

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim() !== '' && value.length <= max && !CONTROL.test(value)
}

function httpsUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 500) return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.username === '' && url.password === '' && url.port === '' && url.search === '' && url.hash === ''
  } catch {
    return false
  }
}

/** True when the address is a raw file on GitHub at one commit (a 40-character hex id), not at a branch name. */
export function isPinnedDownload(value: string): boolean {
  if (!httpsUrl(value)) return false
  const url = new URL(value)
  if (url.hostname !== DOWNLOAD_HOST) return false
  const parts = url.pathname.split('/').filter((p) => p !== '')
  return parts.length >= 4 && HEX40.test(parts[2] ?? '')
}

/** A file name the tools folder may hold. Refuses names Windows can't keep and names that could leave the folder. */
export function isSafeToolFileName(name: string): boolean {
  if (!FILE_NAME.test(name)) return false
  if (name.endsWith('.') || name.endsWith(' ')) return false
  const stem = name.split('.')[0] ?? ''
  return !RESERVED.test(stem)
}

function checkTool(raw: unknown, where: string, problems: string[], seen: Set<string>): void {
  if (!isObject(raw)) {
    problems.push(`${where}: must be an object`)
    return
  }
  for (const key of Object.keys(raw)) {
    if (!(TOOL_KEYS as readonly string[]).includes(key)) problems.push(`${where}: unknown field "${key}"`)
  }
  const id = raw.id
  if (typeof id !== 'string' || !ID.test(id)) problems.push(`${where}: id must be 2-41 lower-case letters, digits or dashes`)
  else if (seen.has(id)) problems.push(`${where}: id "${id}" is listed twice`)
  else seen.add(id)
  const label = typeof id === 'string' ? id : where
  if (!text(raw.name, 80)) problems.push(`${label}: name is missing or too long`)
  if (!text(raw.what, 400)) problems.push(`${label}: "what" is missing or too long`)
  if (!text(raw.author, 120)) problems.push(`${label}: author is missing`)
  if (!text(raw.licence, 120)) problems.push(`${label}: licence is missing`)
  if (!httpsUrl(raw.source)) problems.push(`${label}: source must be an https address`)
  if (typeof raw.version !== 'string' || !VERSION.test(raw.version)) problems.push(`${label}: version must be a fixed number like 1.2.3`)
  if (!httpsUrl(raw.download) || !isPinnedDownload(raw.download as string)) {
    problems.push(`${label}: download must be a raw.githubusercontent.com address at one commit (40 hex characters)`)
  }
  if (typeof raw.bytes !== 'number' || !Number.isSafeInteger(raw.bytes) || raw.bytes < 1 || raw.bytes > MAX_TOOL_BYTES) {
    problems.push(`${label}: bytes must be a whole number from 1 to ${MAX_TOOL_BYTES}`)
  }
  if (typeof raw.sha256 !== 'string' || !HEX64.test(raw.sha256)) problems.push(`${label}: sha256 must be 64 lower-case hex characters`)
  if (!Array.isArray(raw.systems) || raw.systems.length === 0 || !raw.systems.every((s) => (SYSTEMS as readonly unknown[]).includes(s))) {
    problems.push(`${label}: systems must list arkos and/or darkos`)
  }
  if (!Array.isArray(raw.files) || raw.files.length === 0 || raw.files.length > MAX_TOOL_FILES) {
    problems.push(`${label}: files must list 1 to ${MAX_TOOL_FILES} names`)
  } else {
    const names = new Set<string>()
    for (const name of raw.files) {
      if (typeof name !== 'string' || !isSafeToolFileName(name)) problems.push(`${label}: file name "${String(name)}" is not allowed`)
      else if (names.has(name.toLowerCase())) problems.push(`${label}: file "${name}" is listed twice`)
      else names.add(name.toLowerCase())
    }
  }
  if (!text(raw.changes, 500)) problems.push(`${label}: "changes" is missing or too long`)
  if (!text(raw.removal, 500)) problems.push(`${label}: "removal" is missing or too long`)
  if (!Array.isArray(raw.checks) || raw.checks.length === 0) {
    problems.push(`${label}: checks must list at least one check`)
  } else {
    raw.checks.forEach((check, i) => {
      if (!isObject(check)) return problems.push(`${label}: check ${i + 1} must be an object`)
      for (const key of Object.keys(check)) {
        if (!(CHECK_KEYS as readonly string[]).includes(key)) problems.push(`${label}: check ${i + 1} has unknown field "${key}"`)
      }
      if (!text(check.by, 120)) problems.push(`${label}: check ${i + 1} needs "by"`)
      if (typeof check.when !== 'string' || !DAY.test(check.when)) problems.push(`${label}: check ${i + 1} needs "when" as YYYY-MM-DD`)
      if (!text(check.what, 400)) problems.push(`${label}: check ${i + 1} needs "what"`)
    })
  }
  if (raw.realHandheld !== REAL_HANDHELD_NOTE) problems.push(`${label}: realHandheld must be "not-tried" until a real handheld has run it`)
}

/**
 * Checks the whole list. Reads every entry before it answers, and returns every problem it finds. Anything it can't
 * read is a problem, never silently skipped.
 */
export function checkCommunityList(raw: unknown): CheckResult {
  const problems: string[] = []
  if (!isObject(raw)) return { ok: false, problems: ['the list must be an object'] }
  for (const key of Object.keys(raw)) {
    if (!(TOP_KEYS as readonly string[]).includes(key)) problems.push(`unknown top-level field "${key}"`)
  }
  if (raw.format !== COMMUNITY_FORMAT) problems.push(`format must be ${COMMUNITY_FORMAT}`)
  if (!Array.isArray(raw.tools)) {
    problems.push('tools must be a list (it may be empty)')
    return { ok: false, problems }
  }
  const seen = new Set<string>()
  raw.tools.forEach((tool, i) => checkTool(tool, `entry ${i + 1}`, problems, seen))
  if (problems.length > 0) return { ok: false, problems }
  return { ok: true, list: raw as unknown as CommunityList }
}

/** The Community tools page id (its help and guide pages use it too). */
export const COMMUNITY_PAGE_ID = 'community-tools'

/**
 * Whether the Community tools page, its help and its guide page are shown: only when the list has at least one entry
 * and passes the check. Pure: the caller passes the list it reads, so the window, the guide builder and the tests share one rule.
 */
export function communityPageShown(raw: unknown): boolean {
  const result = checkCommunityList(raw)
  return result.ok && result.list.tools.length > 0
}
