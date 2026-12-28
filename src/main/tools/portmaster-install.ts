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
import type { MainTool, ToolAction } from '../../core/tool-types'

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
    rows: plan.rows.map((r) => ({ id: r.id, name: r.name, bytes: r.bytes, state: r.state, reason: r.reason, checked: r.checked })),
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
    picks.push({ name: nameOf(abs), ...measured, abs })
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

  // Mac leftovers next to the zips just copied. Set aside, never deleted, and only those names.
  let dotsCleared = 0
  let dotsFailed = false
  if (copied.length > 0 && plan.dotFiles.length > 0) {
    const dots = await context.change(() => setAsideDotFiles(context.drive, copied))
    if (dots.status === 'done') {
      dotsCleared = plan.dotFiles.filter((d) => copied.includes(d.slice(2))).length
      await context.record({
        action: 'set-aside',
        title: 'Removed Mac leftovers next to copied ports',
        items: plan.dotFiles.filter((d) => copied.includes(d.slice(2))).map((d) => ({ name: d, from: `${AUTOINSTALL}/${d}` })),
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

export const tool: MainTool = {
  id: 'portmaster-install',
  actions: { choose, preview, apply }
}
