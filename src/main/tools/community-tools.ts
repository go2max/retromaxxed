/**
 * "Community tools" (issue #162): a short list we check ourselves. Shows each entry, downloads the pinned file only after
 * a press, shows its full text before anything is copied, then copies it into the tools folder of the games card.
 * It can update only to a newer listed version, and remove only what the app added.
 *
 * The window sends ids, a plan id and a yes/no for the system warning. Computer paths and card paths are never sent
 * out. Downloads go to one fixed list address only (raw.githubusercontent.com, one commit, checked by size and SHA-256).
 */
import { randomBytes } from 'node:crypto'
import { net } from 'electron'
import { DownloadRefused, readChecked, type FetchLike } from '../../core/app-update'
import { checkCommunityList, isPinnedDownload, MAX_TOOL_BYTES, type CommunityTool } from '../../core/community-tools'
import {
  checkDownload,
  installedEntry,
  installToolFile,
  MAX_TEXT_BYTES,
  readZipEntries,
  removeToolFile,
  rowsFor,
  saveInstallState,
  systemNote,
  withInstalled,
  type CardState,
  type Installed,
  type ZipEntryView
} from '../../core/community-install'
import type { MainTool, ToolAction } from '../../core/tool-types'
import rawList from '../../../data/community-tools.json'

const LIST_HOSTS = new Set(['raw.githubusercontent.com'])
const LIMITS = { maxBytes: MAX_TOOL_BYTES, stallMs: 20_000, overallMs: 180_000 }
const PLAN_ID = /^[0-9a-f]{16}$/
const MAX_SESSIONS = 10
const TOOL_ID = /^[a-z0-9][a-z0-9-]{1,40}$/

/** Fetch with no redirects and no credentials. Tests replace it with a fake. */
let fetchFn: FetchLike = (url, init) => net.fetch(url, { redirect: init.redirect, credentials: 'omit', signal: init.signal, headers: { 'user-agent': 'RetroMaxxed' } })
export function setCommunityFetchForTests(fn: FetchLike | null): void {
  fetchFn = fn ?? ((url, init) => net.fetch(url, { redirect: init.redirect, credentials: 'omit', signal: init.signal, headers: { 'user-agent': 'RetroMaxxed' } }))
}

interface Session {
  tool: CommunityTool
  data: Buffer
  mode: 'install' | 'update'
  expectBefore: string | null
  signature: string
}
const sessions = new Map<string, Session>()

/** Tests put a made-up list here. The app never sets it. */
let listOverride: unknown = null
export function setCommunityListForTests(raw: unknown | null): void {
  listOverride = raw
}

/** The list as shipped. A list that fails its check shows the reasons and no entries: never a half list. */
function listed(): { tools: CommunityTool[]; problems: string[] } {
  const result = checkCommunityList(listOverride ?? rawList)
  if (!result.ok) return { tools: [], problems: result.problems }
  return { tools: result.list.tools, problems: [] }
}

function findTool(id: unknown): CommunityTool | null {
  if (typeof id !== 'string' || !TOOL_ID.test(id)) return null
  return listed().tools.find((t) => t.id === id) ?? null
}

/** What the window may show about an entry. Card paths and computer paths are not in here. */
function publicTool(t: CommunityTool, row: { state: CardState; installedVersion: string | null; newerListed: boolean; why: string } | undefined) {
  return {
    id: t.id,
    name: t.name,
    what: t.what,
    author: t.author,
    licence: t.licence,
    source: t.source,
    version: t.version,
    bytes: t.bytes,
    systems: t.systems,
    files: t.files,
    changes: t.changes,
    removal: t.removal,
    checks: t.checks,
    realHandheld: t.realHandheld,
    state: row?.state ?? 'unreadable',
    installedVersion: row?.installedVersion ?? null,
    newerListed: row?.newerListed ?? false,
    why: row?.why ?? "The card's state can't be read."
  }
}

const list: ToolAction = async (context) => {
  const { tools, problems } = listed()
  if (problems.length > 0) return { status: 'list-broken', problems, tools: [] }
  const { rows, blocked } = await rowsFor(context.drive, context.vault, tools)
  if (blocked) return { status: 'blocked', message: blocked, tools: [] }
  return {
    status: 'ok',
    tools: tools.map((t) => publicTool(t, rows.find((r) => r.id === t.id))),
    listedCount: tools.length
  }
}

const DOWNLOAD_WORDS: Partial<Record<string, string>> = {
  offline: "Couldn't download it. Check that Wi-Fi is on, then try again. Nothing was copied.",
  limited: 'GitHub is limiting requests from this connection for now. Try again later. Nothing was copied.',
  'not-found': "The listed file isn't there any more. Nothing was copied.",
  'too-large': 'The download is too large for a tool. Nothing was copied.',
  stalled: 'The download stopped partway. Nothing was copied.'
}

/** Downloads the pinned file. Refuses any address that is not one fixed commit on the list's host. */
async function download(tool: CommunityTool): Promise<{ ok: true; data: Buffer } | { ok: false; reason: string }> {
  if (!isPinnedDownload(tool.download)) return { ok: false, reason: "This entry's download address is not pinned. Nothing was copied." }
  try {
    const bytes = await readChecked(fetchFn, tool.download, LIMITS, LIST_HOSTS)
    return { ok: true, data: Buffer.from(bytes) }
  } catch (error) {
    const problem = error instanceof DownloadRefused ? error.problem : 'offline'
    return { ok: false, reason: DOWNLOAD_WORDS[problem] ?? "Couldn't download it. Nothing was copied." }
  }
}

/** What the window shows of the file: full text for a text file, the entries and their text for a zip, or a reason. */
export type FileView = { kind: 'text'; text: string } | { kind: 'zip'; entries: ZipEntryView[] } | { kind: 'none'; reason: string }

function readable(data: Buffer): FileView {
  if (data.length > MAX_TEXT_BYTES * 4) return { kind: 'none', reason: 'The file is too large to show here.' }
  if (data.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) {
    const zip = readZipEntries(data)
    if (zip.ok) return { kind: 'zip', entries: zip.entries }
    return { kind: 'none', reason: `The zip can't be read here: ${zip.reason}.` }
  }
  if (data.length <= MAX_TEXT_BYTES && !data.includes(0)) return { kind: 'text', text: data.toString('utf8') }
  return { kind: 'none', reason: "This file isn't text, so it can't be shown here." }
}

const check: ToolAction = async (context, args) => {
  const a = (args ?? {}) as { id?: unknown }
  const tool = findTool(a.id)
  if (!tool) return { status: 'refused', reason: 'That tool is not on the list.' }
  const { tools } = listed()
  const { rows, blocked, state } = await rowsFor(context.drive, context.vault, tools)
  if (blocked) return { status: 'refused', reason: blocked }
  const row = rows.find((r) => r.id === tool.id)
  if (!row || !state.ok) return { status: 'refused', reason: "The app's record for this card can't be read. Nothing can be changed until it is fixed." }
  let mode: Session['mode']
  let expectBefore: string | null = null
  // A record whose file is gone (Undo took it away) is copied again as a new install.
  if (row.state === 'not-installed' || row.state === 'missing') mode = 'install'
  else if (row.state === 'installed' && row.newerListed) {
    mode = 'update'
    expectBefore = state.state.installed.find((i) => i.id === tool.id)?.sha256 ?? null
  } else return { status: 'refused', reason: row.why }

  const got = await download(tool)
  if (!got.ok) return { status: 'refused', reason: got.reason }
  const problem = checkDownload(tool, got.data)
  if (problem) return { status: 'refused', reason: problem }

  const planId = randomBytes(8).toString('hex')
  const note = systemNote(tool, null)
  const signature = JSON.stringify({ id: tool.id, mode, expectBefore, sha: tool.sha256, state: row.state, installed: row.installedVersion })
  if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value!)
  sessions.set(planId, { tool, data: got.data, mode, expectBefore, signature })
  const view = readable(got.data)
  return {
    status: 'preview',
    planId,
    mode,
    tool: publicTool(tool, row),
    systemNote: note,
    fileBytes: got.data.length,
    view,
    signature
  }
}

const install: ToolAction = async (context, args) => {
  const a = (args ?? {}) as { planId?: unknown; signature?: unknown; acceptSystem?: unknown }
  if (typeof a.planId !== 'string' || !PLAN_ID.test(a.planId)) return { status: 'refused', reason: 'Check the tool again.' }
  const session = sessions.get(a.planId)
  if (!session) return { status: 'refused', reason: 'Check the tool again.' }
  if (a.signature !== session.signature) return { status: 'refused', reason: 'The card changed after the check. Nothing was copied. Check again.' }
  if (systemNote(session.tool, null) !== null && a.acceptSystem !== true) {
    return { status: 'refused', reason: 'Say yes to the system warning first. Nothing was copied.' }
  }
  const { tools } = listed()
  const { rows, blocked, state } = await rowsFor(context.drive, context.vault, tools)
  if (blocked || !state.ok) return { status: 'refused', reason: blocked ?? "The app's record for this card can't be read." }
  const row = rows.find((r) => r.id === session.tool.id)
  const sameState =
    (session.mode === 'install' && (row?.state === 'not-installed' || row?.state === 'missing')) || (session.mode === 'update' && row?.state === 'installed' && row.newerListed)
  if (!sameState) {
    sessions.delete(a.planId)
    return { status: 'refused', reason: 'The card changed after the check. Nothing was copied. Check again.' }
  }
  const verb = session.mode === 'install' ? 'Added' : 'Updated'
  const reason = `${verb} community tool ${session.tool.name} ${session.tool.version}`
  const outcome = await context.change(() =>
    installToolFile(context.drive, session.tool, session.data, session.expectBefore, reason, (done, total) => context.progress(done, total), context.signal)
  )
  if (outcome.status !== 'done') {
    await context.record({ action: 'add', title: reason, items: [{ name: session.tool.files[0]! }], result: 'failed', reason: 'The copy did not finish. Open History to see what changed.' })
    return { status: 'failed', message: 'The copy did not finish. Open History to see what changed.' }
  }
  const entry: Installed = installedEntry(session.tool, session.data)
  const next = withInstalled(state.state, entry, session.tool.id)
  try {
    await saveInstallState(context.vault, next)
  } catch {
    sessions.delete(a.planId)
    return { status: 'partly', message: 'The file is on the card, but the app could not save its record. Open History; Undo removes the file.' }
  }
  await context.record({ action: 'add', title: reason, items: [{ name: session.tool.files[0]! }], result: 'done' })
  sessions.delete(a.planId)
  return { status: 'done', message: `${session.tool.name} ${session.tool.version} is in the tools folder. Restart the handheld's menu to see it.` }
}

const remove: ToolAction = async (context, args) => {
  const tool = findTool((args as { id?: unknown } | undefined)?.id)
  if (!tool) return { status: 'refused', reason: 'That tool is not on the list.' }
  const { tools } = listed()
  const { rows, blocked, state } = await rowsFor(context.drive, context.vault, tools)
  if (blocked || !state.ok) return { status: 'refused', reason: blocked ?? "The app's record for this card can't be read." }
  const row = rows.find((r) => r.id === tool.id)
  const known = state.state.installed.find((i) => i.id === tool.id)
  if (!row || !known) return { status: 'refused', reason: 'The app did not add this tool, so it is not removed.' }
  if (row.state === 'missing') {
    // Only the app's own record goes. The file is already gone from the card.
    await saveInstallState(context.vault, withInstalled(state.state, null, tool.id))
    return { status: 'done', message: `${tool.name} was not on the card any more. The app's record for it is cleared.` }
  }
  if (row.state !== 'installed') return { status: 'refused', reason: `${row.why} Nothing was removed.` }
  const title = `Removed community tool ${tool.name}`
  const outcome = await context.change(() => removeToolFile(context.drive, tool))
  if (outcome.status !== 'done') {
    await context.record({ action: 'set-aside', title, items: [{ name: tool.files[0]!, from: `tools/${tool.files[0]!}` }], result: 'failed', reason: 'The move did not finish. Open History to see what changed.' })
    return { status: 'failed', message: 'The file could not be moved. Open History to see what changed.' }
  }
  await context.record({ action: 'set-aside', title, items: [{ name: tool.files[0]!, from: `tools/${tool.files[0]!}` }], result: 'done' })
  await saveInstallState(context.vault, withInstalled(state.state, null, tool.id))
  return {
    status: 'done',
    message: `${tool.name} is moved out of the tools folder. Undo in History brings it back. Changes it already made when it was run are not undone.`
  }
}

export const tool: MainTool = {
  id: 'community-tools',
  actions: { list, check, install, remove }
}
