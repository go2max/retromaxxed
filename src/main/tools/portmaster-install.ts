/**
 * "Add port zips to PortMaster". Copies the person's own port zips from the computer into the autoinstall folder
 * on the card, then sets aside the Mac "._" leftovers next to the copies.
 *
 * The window sends ids, checksum text it was typed, and the plan id. Computer paths are kept here and never sent out.
 * Card paths are never sent out either: the window gets names, sizes and reasons. Copies and set-asides go through
 * changes.ts, so History can undo them.
 */
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { crc32Update } from '../../core/game-import'
import {
  AUTOINSTALL,
  copyPortZips,
  MAX_PORT_BYTES,
  MAX_PORT_FILES,
  planPortCopies,
  setAsideDotFiles,
  type PickedPort,
  type PortPlan
} from '../../core/portmaster-install'
import { freeBytesOf } from '../../core/archives'
import { planFiles } from '../../core/changes'
import { gamesPartitions } from '../../core/scan'
import { checkPortMaster } from '../../core/portmaster-check'
import { gateFile } from '../safe-files-gate'
import {
  applyFullUpgrade,
  discardScratch,
  fileAt,
  planFullUpgrade,
  readInstaller,
  RELEASES_PAGE,
  type ReadArchive
} from '../../core/portmaster-full'
import type { MainTool, ToolAction } from '../../core/tool-types'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { join } from 'node:path'
import { lstat as lstatFile } from 'node:fs/promises'

const CHUNK = 1024 * 1024
const PLAN_ID = /^[0-9a-f]{16}$/
const MAX_SESSIONS = 20
const MAX_CHECK_CHARS = 100

interface Session {
  picks: (PickedPort & { abs: string })[]
  /** The last plan the window was shown, so apply can compare. */
  lastSignature: string | null
}

const sessions = new Map<string, Session>()

/** The last name part of a computer path, split on both kinds of separator. The name is untrusted text. */
function nameOf(abs: string): string {
  return abs.split(/[\\/]/).pop() ?? ''
}

async function measure(abs: string): Promise<{ bytes: number; crc32: number; md5: string; sha256: string } | null> {
  const info = await lstat(abs).catch(() => null)
  if (info === null || !info.isFile() || info.isSymbolicLink() || info.size > MAX_PORT_BYTES) return null
  const md5 = createHash('md5')
  const sha = createHash('sha256')
  let crc = 0
  let bytes = 0
  for await (const chunk of createReadStream(abs, { highWaterMark: CHUNK })) {
    const buf = chunk as Buffer
    md5.update(buf)
    sha.update(buf)
    crc = crc32Update(crc, buf)
    bytes += buf.length
  }
  return { bytes, crc32: crc, md5: md5.digest('hex'), sha256: sha.digest('hex') }
}

/** Checks the checksum texts the window sends: an object of id to text, ids within the choice. */
function parseChecks(raw: unknown, count: number): (string | null)[] | null {
  const out: (string | null)[] = Array.from({ length: count }, () => null)
  if (raw === undefined || raw === null) return out
  if (typeof raw !== 'object' || Array.isArray(raw)) return null
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d{1,3}$/.test(key)) return null
    const id = Number(key)
    if (id < 0 || id >= count) return null
    if (value === null) continue
    if (typeof value !== 'string' || value.length > MAX_CHECK_CHARS) return null
    out[id] = value
  }
  return out
}

function publicPlan(plan: PortPlan, planId: string, picks: Session['picks']) {
  return {
    planId,
    blocked: plan.blocked,
    folder: AUTOINSTALL,
    rows: plan.rows.map((r) => ({ id: r.id, name: r.name, bytes: r.bytes, state: r.state, reason: r.reason, checked: r.checked, note: r.note })),
    dotFiles: plan.dotFiles,
    freeBytes: plan.freeBytes,
    neededBytes: plan.neededBytes,
    signature: plan.signature,
    count: picks.length
  }
}

const choose: ToolAction = async (context) => {
  const picked = await context.askOpen(['zip'], { many: true })
  if (picked.length === 0) return { status: 'cancelled' }
  if (picked.length > MAX_PORT_FILES) return { status: 'refused', reason: `No more than ${MAX_PORT_FILES} zips at once.` }
  const picks: Session['picks'] = []
  const unreadable: string[] = []
  for (const abs of picked) {
    const measured = await measure(abs)
    if (measured === null) {
      unreadable.push(nameOf(abs))
      continue
    }
    // Safe Files (#362): a program. It waits for its answer; a warned zip is not copied. Only a checksum is sent.
    const safety = await gateFile(measured.sha256, 'program')
    picks.push({ name: nameOf(abs), ...measured, abs, safety })
  }
  if (picks.length === 0) return { status: 'refused', reason: "None of these files could be read. Nothing was copied." }
  const planId = randomBytes(8).toString('hex')
  if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value!)
  sessions.set(planId, { picks, lastSignature: null })
  return {
    status: 'chosen',
    planId,
    files: picks.map((p, id) => ({ id, name: p.name, bytes: p.bytes })),
    unreadable
  }
}

const preview: ToolAction = async (context, args) => {
  const a = (args ?? {}) as { planId?: unknown; checks?: unknown }
  if (typeof a.planId !== 'string' || !PLAN_ID.test(a.planId)) return { status: 'refused', reason: 'Choose the zips again.' }
  const session = sessions.get(a.planId)
  if (!session) return { status: 'refused', reason: 'Choose the zips again.' }
  const checks = parseChecks(a.checks, session.picks.length)
  if (checks === null) return { status: 'refused', reason: 'The checksum text was not in the right form. Nothing was copied.' }
  const plan = await planPortCopies(context.drive, session.picks, checks)
  session.lastSignature = plan.signature || null
  return { status: 'preview', ...publicPlan(plan, a.planId, session.picks) }
}

const apply: ToolAction = async (context, args) => {
  const a = (args ?? {}) as { planId?: unknown; checks?: unknown; signature?: unknown }
  if (typeof a.planId !== 'string' || !PLAN_ID.test(a.planId)) return { status: 'refused', reason: 'Choose the zips again.' }
  const session = sessions.get(a.planId)
  if (!session) return { status: 'refused', reason: 'Choose the zips again.' }
  const checks = parseChecks(a.checks, session.picks.length)
  if (checks === null) return { status: 'refused', reason: 'The checksum text was not in the right form. Nothing was copied.' }
  if (typeof a.signature !== 'string' || a.signature.length === 0) return { status: 'refused', reason: 'Preview again before copying.' }

  const plan = await planPortCopies(context.drive, session.picks, checks)
  if (plan.blocked) return { status: 'refused', reason: plan.blocked }
  if (plan.signature !== a.signature) {
    return { status: 'refused', reason: 'The card or the choices changed after the preview. Nothing was copied. Preview again.' }
  }
  const ready = plan.rows.filter((r) => r.state === 'ready')
  if (ready.length === 0) return { status: 'refused', reason: 'Nothing is ready to copy.' }

  const streamed = ready.map((row) => {
    const pick = session.picks[row.id]!
    return {
      path: `${AUTOINSTALL}/${pick.name}`,
      bytes: pick.bytes,
      crc32: pick.crc32,
      open: async () => {
        // Same kind and size as when it was looked at. The CRC on the card copy catches anything else.
        const info = await lstat(pick.abs)
        if (!info.isFile() || info.isSymbolicLink() || info.size !== pick.bytes) throw new Error('changed')
        return createReadStream(pick.abs, { highWaterMark: CHUNK })
      }
    }
  })
  const title = `Added ${ready.length === 1 ? '1 port zip' : `${ready.length} port zips`} to autoinstall`
  const outcome = await context.change(() =>
    copyPortZips(context.drive, streamed, title, (done, total) => context.progress(done, total), context.signal)
  )

  // Say which zips are on the card now, by size, not what the copy meant to do.
  const root = plan.partition!.mountPath!
  const copied: string[] = []
  const notCopied: string[] = []
  for (const row of ready) {
    const info = await lstat(`${root}/${AUTOINSTALL}/${row.name}`).catch(() => null)
    if (info !== null && info.isFile() && info.size === row.bytes) copied.push(row.name)
    else notCopied.push(row.name)
  }
  const items = copied.map((name) => ({ name, to: `${AUTOINSTALL}/${name}` }))
  await context.record({
    action: 'add',
    title,
    items,
    result: outcome.status === 'done' ? 'done' : copied.length === 0 ? 'failed' : 'partly',
    reason: outcome.status === 'done' ? undefined : 'The copy did not finish. Open History to see what changed.'
  })

  // Mac leftovers next to the zips just copied. Looked for now, not in the preview: macOS makes them during the copy.
  // Set aside, never deleted, and only those names.
  let dotsCleared = 0
  let dotsFailed = false
  if (copied.length > 0) {
    const dots = await context.change(() => setAsideDotFiles(context.drive, copied))
    if (dots.status === 'done') {
      dotsCleared = dots.names.length
      await context.record({
        action: 'set-aside',
        title: 'Removed Mac leftovers next to copied ports',
        items: dots.names.map((d) => ({ name: d, from: `${AUTOINSTALL}/${d}` })),
        result: 'done'
      })
    } else if (dots.status === 'failed') dotsFailed = true
  }
  sessions.delete(a.planId)

  const done = outcome.status === 'done' && notCopied.length === 0
  return {
    status: done ? 'done' : copied.length === 0 ? 'failed' : 'partly',
    copied,
    notCopied,
    dotsCleared,
    dotsFailed,
    message: done
      ? `${copied.length === 1 ? '1 zip is' : `${copied.length} zips are`} in autoinstall.`
      : 'The copy did not finish. Open History to see what changed.'
  }
}

// ---- Full offline PortMaster: one installer the person downloaded. Its own session, one at a time. ----

interface FullSession {
  planId: string
  archive: ReadArchive
}
/** The installer read for each card. A second card's installer doesn't replace the first. */
const fullSessions = new Map<string, FullSession>()

async function dropFullSession(driveId: string): Promise<void> {
  const held = fullSessions.get(driveId)
  if (held) await discardScratch(held.archive.scratch)
  fullSessions.delete(driveId)
}

/** The window's view of an installer: names, sizes and checks. Never a computer path. */
function fullFileView(archive: ReadArchive) {
  return {
    fileName: archive.fileName,
    fileBytes: archive.fileBytes,
    checks: archive.checks,
    version: archive.version,
    runtimeCount: archive.runtimeCount,
    runtimeBytes: archive.runtimeBytes,
    pmCount: archive.pmCount,
    pmBytes: archive.pmBytes
  }
}

const fullChoose: ToolAction = async (context) => {
  const picked = await context.askOpen(['sh'])
  if (picked.length !== 1) return { status: 'cancelled' }
  return fullFrom(context, picked[0]!)
}

/** The official installer name, as PortMaster publishes it. Only this exact name in Downloads is offered. */
const DOWNLOADED_INSTALLER = 'Install.Full.PortMaster.sh'

/** Looks for the official installer in this computer's Downloads folder. Returns its name and size only, never its path. */
const fullFindDownloaded: ToolAction = async () => {
  const path = join(app.getPath('downloads'), DOWNLOADED_INSTALLER)
  const info = await lstatFile(path).catch(() => null)
  if (info === null || !info.isFile() || info.isSymbolicLink()) return { status: 'absent' }
  return { status: 'found', name: DOWNLOADED_INSTALLER, bytes: info.size }
}

/** Reads the official installer from Downloads, after the person pressed "Use it". Same checks as a chosen file. */
const fullUseDownloaded: ToolAction = async (context) => {
  const path = join(app.getPath('downloads'), DOWNLOADED_INSTALLER)
  const info = await lstatFile(path).catch(() => null)
  if (info === null || !info.isFile() || info.isSymbolicLink()) return { status: 'refused', reason: 'The installer is no longer in Downloads.' }
  return fullFrom(context, path)
}

async function fullFrom(context: Parameters<ToolAction>[0], abs: string) {
  const info = await lstatFile(abs).catch(() => null)
  if (info === null || !info.isFile() || info.isSymbolicLink()) return { status: 'refused', reason: 'That file could not be read as a plain file.' }
  if (info.size > 2 * 1024 ** 3) return { status: 'refused', reason: 'This file is bigger than the installer. Choose Install.Full.PortMaster.sh.' }
  const spare = await freeBytesOf(tmpdir())
  if (spare === null || spare < info.size + 64 * 1024 * 1024) {
    return { status: 'refused', reason: 'This computer needs about as much free space again to unpack the installer. Nothing was read.' }
  }
  const name = abs.split(/[\\/]/).pop() ?? ''
  await dropFullSession(context.drive.id)
  const read = await readInstaller(abs, name, context.signal)
  if (!('adds' in read)) {
    if (read.scratch) await discardScratch(read.scratch)
    return { status: 'refused', reason: read.reason }
  }
  const made = { planId: randomBytes(8).toString('hex'), archive: read }
  fullSessions.set(context.drive.id, made)
  return { status: 'chosen', planId: made.planId, ...fullFileView(read), releasesPage: RELEASES_PAGE }
}

const fullPreview: ToolAction = async (context, args) => {
  const a = (args ?? {}) as { planId?: unknown }
  const fullSession = fullSessions.get(context.drive.id)
  if (!fullSession || typeof a.planId !== 'string' || a.planId !== fullSession.planId) {
    return { status: 'refused', reason: 'Choose the installer again.' }
  }
  const plan = await planFullUpgrade(context.drive, fullSession.archive)
  return {
    status: 'preview',
    planId: fullSession.planId,
    blocked: plan.blocked,
    cardVersion: plan.cardVersion,
    fileVersion: fullSession.archive.version,
    menuNote: plan.menuNote,
    setAside: plan.setAside,
    setAsideCount: plan.setAsidePaths.length,
    setAsideBytes: plan.setAsideBytes,
    adds: plan.adds,
    addCount: fullSession.archive.adds.length,
    addBytes: plan.addBytes,
    notInNew: plan.notInNew,
    notInNewCount: plan.notInNewCount,
    kept: plan.kept,
    keptCount: plan.keptCount,
    freeBytes: plan.freeBytes,
    neededBytes: plan.neededBytes,
    signature: plan.signature,
    partitionSeen: gamesPartitions(context.drive).length
  }
}

const fullApply: ToolAction = async (context, args) => {
  const a = (args ?? {}) as { planId?: unknown; signature?: unknown }
  const fullSession = fullSessions.get(context.drive.id)
  if (!fullSession || typeof a.planId !== 'string' || a.planId !== fullSession.planId) {
    return { status: 'refused', reason: 'Choose the installer again.' }
  }
  if (typeof a.signature !== 'string' || a.signature.length === 0) return { status: 'refused', reason: 'Preview again before installing.' }
  const archive = fullSession.archive
  const plan = await planFullUpgrade(context.drive, archive)
  if (plan.blocked) return { status: 'refused', reason: plan.blocked }
  if (plan.signature !== a.signature) {
    return { status: 'refused', reason: 'The card changed after the preview. Nothing was changed. Preview again.' }
  }
  const root = plan.partition!.mountPath!
  const setAside = plan.setAsidePaths.length > 0 ? await planFiles(context.drive, plan.setAsidePaths, 'Old PortMaster copy set aside', { refuseOccupied: true }) : null
  if (setAside && setAside.skipped.length > 0) {
    return { status: 'refused', reason: `Some old files can't be set aside: ${setAside.skipped[0]}. Nothing was changed.` }
  }

  const title = 'Installed full offline PortMaster'
  const result = await context.change(() =>
    applyFullUpgrade(context.drive, setAside, archive, (done, total) => context.progress(done, total), context.signal)
  )
  // Record what happened. The ledger never throws.
  if (setAside && setAside.steps.length > 0) {
    await context.record({
      action: 'set-aside',
      title: 'Old PortMaster copy set aside',
      items: setAside.steps.map((s) => ({ name: s.from.split('/').pop() ?? s.from, from: s.from })),
      result: result.setAsideId && !result.undone && result.status === 'done' ? 'done' : 'failed',
      reason: result.status === 'done' ? undefined : result.reason
    })
  }
  if (result.addId) {
    await context.record({
      action: 'add',
      title,
      items: archive.adds.map((a) => ({ name: a.path.split('/').pop() ?? a.path, to: a.path })),
      result: result.status === 'done' ? 'done' : 'failed',
      reason: result.status === 'done' ? undefined : result.reason
    })
  }
  if (result.status !== 'done') {
    await dropFullSession(context.drive.id)
    return { status: result.status, message: result.reason, setAsideUndone: result.undone }
  }
  // Every new file must be at its size on the card now.
  const missing: string[] = []
  for (const add of archive.adds) if (!(await fileAt(root, add.path, add.bytes))) missing.push(add.path)
  const after = await checkPortMaster(context.drive)
  const copy = after.status === 'checked' ? after.report.partitions[0]?.copies.find((c) => c.path === 'tools/PortMaster') : null
  await dropFullSession(context.drive.id)
  return {
    status: missing.length === 0 ? 'done' : 'failed',
    message: missing.length === 0 ? 'PortMaster is installed. Open History to undo it.' : 'Some new files are not where they should be. Open History.',
    missing,
    cardVersion: copy?.version ?? null,
    menuCopy: after.status === 'checked' ? after.report.partitions[0]?.menuCopy ?? null : null,
    files: archive.adds.length,
    setAsideCount: setAside?.steps.length ?? 0
  }
}

/**
 * What the card holds for PortMaster, read only: found or not, the version, what is missing, and the next step. Filled
 * in on the screen with the reason "from this card". Nothing is written. Card paths are not sent out.
 */
const cardStatus: ToolAction = async (context) => {
  const result = await checkPortMaster(context.drive)
  if (result.status !== 'checked') return { status: 'unknown', reason: 'Couldn\'t read PortMaster on this card. Nothing was changed.' }
  return {
    status: 'checked',
    partitions: result.report.partitions.map((part) => ({
      name: part.name,
      state: part.state,
      found: part.copies.length > 0,
      versions: part.copies.map((copy) => copy.version),
      menuFound: part.menuCopy !== null,
      summary: part.summary,
      next: part.next
    }))
  }
}

export const tool: MainTool = {
  id: 'portmaster-install',
  actions: { choose, preview, apply, fullChoose, fullFindDownloaded, fullUseDownloaded, fullPreview, fullApply, cardStatus }
}
