import { app, shell } from 'electron'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { gamesPartitions, withGamesPartition } from '../../core/scan'
import { listGamesIn } from '../../core/listing'
import { checkDrive } from '../../core/safety'
import { fingerprintOf } from '../../core/save-vault'
import { CHECK_KINDS, itemWords, kindOf, nextToAsk, orderItems, readRun, RUN_FILE, tally, type CheckItem, type CheckRun } from '../../core/safe-check'
import { isSha256, type FileKind } from '../../core/safe-files'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'
import type { Drive } from '../../core/types'
import { SafeFilesService } from '../safe-files-service'
import { safeFilesService, safeFilesStatus } from '../safe-files-ipc'

/*
 * "Check this card" (#362). The window sends action names and row numbers only. Paths stay here.
 * - start: lists the card's games, programs first, and reads a SHA-256 of each file on this computer. Nothing is sent.
 * - continue: asks VirusTotal, one checksum at a time, for the files not answered yet. Only a checksum is sent, and only
 *   after the person's yes and key. At the free limit it returns the time it goes on; the window asks again then.
 * - lookUp: opens a file's VirusTotal page in the browser (the way to check without a key).
 * The run is saved on this computer, one per card, so closing the app does not lose it.
 */

/** Which card this is. A different card in the same reader has another fingerprint. */
function cardKey(drive: Drive): string {
  return `${drive.id}|${fingerprintOf(drive) ?? ''}`
}

function runPath(): string {
  return join(app.getPath('userData'), RUN_FILE)
}

async function loadRun(card: string): Promise<CheckRun | null> {
  let text: string | null = null
  try {
    text = await readFile(runPath(), 'utf8')
  } catch {
    text = null
  }
  return readRun(text, card)
}

async function saveRun(run: CheckRun): Promise<void> {
  const path = runPath()
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.tmp`
  await writeFile(tmp, JSON.stringify(run), 'utf8')
  await rename(tmp, path)
}

/** The games folder on the card, after the drive guard. Never sent to the window. */
async function gamesFolder(context: ToolContext): Promise<string | null> {
  const drive = await withGamesPartition(context.drive)
  return gamesPartitions(drive)[0]?.mountPath ?? null
}

/** A file's full path on this computer. Built with "/" only, so it works on every system. */
function fileOn(root: string, rel: string): string {
  return `${root.replace(/[\\/]+$/, '')}/${rel}`
}

/** The window's view of the saved run: counts, and one row per file with words only. */
function viewOf(run: CheckRun | null, canLookUp: boolean) {
  if (!run) return null
  return {
    counts: tally(run),
    items: run.items.map((i: CheckItem) => ({
      index: i.index,
      name: i.name,
      consoleName: i.consoleName,
      kind: i.kind,
      words: itemWords(i),
      warned: i.verdict?.kind === 'warned',
      sha: i.sha,
      // Without a key, each file gets its own button to look it up in the browser.
      lookUp: canLookUp && !!i.sha && !i.unreadable,
    })),
  }
}

const status: ToolAction = async (context) => {
  const card = cardKey(context.drive)
  const run = await loadRun(card)
  const s = await safeFilesStatus()
  return { ...s, run: viewOf(run, !s.hasKey), startedAt: run?.startedAt ?? null }
}

/** Lists the card's games, reads each file's checksum here, and saves the list. Sends nothing. */
const start: ToolAction = async (context) => {
  if (!checkDrive(context.drive).ok) return { status: 'refused', reason: 'This card cannot be checked.' }
  const root = await gamesFolder(context)
  if (!root) return { status: 'refused', reason: 'No readable games partition was found on this card.' }
  const listing = await listGamesIn(root, { titles: false })
  const rows = listing.games.map((g) => ({
    kind: kindOf(g.consoleFolder, g.fileName),
    name: g.fileName,
    consoleName: g.consoleFolder.toLowerCase() === 'ports' ? 'Ports' : g.consoleName,
    rel: g.id,
    sha: null as string | null,
    unreadable: false,
    verdict: null,
    checkedAt: null,
  }))
  let unreadable = listing.unreadableFiles
  for (let done = 0; done < rows.length; done++) {
    if (context.signal.aborted) return { status: 'stopped' }
    const row = rows[done]
    if (!row) break
    try {
      row.sha = await SafeFilesService.sha256Of(fileOn(root, row.rel))
    } catch {
      row.unreadable = true
      unreadable++
    }
    if (done % 25 === 0 || done === rows.length - 1) context.progress(done + 1, rows.length)
  }
  const run: CheckRun = {
    version: 1,
    card: cardKey(context.drive),
    startedAt: new Date().toISOString(),
    items: orderItems(rows),
  }
  if (context.signal.aborted) return { status: 'stopped' }
  await saveRun(run)
  return { status: 'ready', unreadable, run: viewOf(run, !(await safeFilesStatus()).hasKey) }
}

/** Asks about the files not answered yet, in list order. Stops at the free limit and says when it goes on. */
const cont: ToolAction = async (context, args) => {
  // The kinds to ask about: all three, or the ones the window chose (never anything else).
  const raw = (args as { kinds?: unknown } | null)?.kinds
  let kinds: FileKind[] = [...CHECK_KINDS]
  if (raw !== undefined) {
    if (!Array.isArray(raw) || raw.length === 0 || !raw.every((k) => (CHECK_KINDS as readonly string[]).includes(k))) {
      return { status: 'refused', reason: 'Choose at least one kind of file.' }
    }
    kinds = CHECK_KINDS.filter((k) => (raw as string[]).includes(k))
  }
  const card = cardKey(context.drive)
  const run = await loadRun(card)
  if (!run) return { status: 'refused', reason: 'Check this card first.' }
  const s = await safeFilesStatus()
  if (!s.consent) return { status: 'refused', reason: 'Say yes first. Nothing is sent until you do.' }
  if (!s.hasKey) return { status: 'refused', reason: 'Add a free key on the Safe files page, or look each file up yourself.' }
  const svc = safeFilesService()
  const stop = () => svc.stop()
  context.signal.addEventListener('abort', stop, { once: true })
  let asked = 0
  try {
    for (;;) {
      if (context.signal.aborted) break
      const next = nextToAsk(run, kinds)
      if (!next || !next.sha) break
      const out = await svc.check(next.sha, next.kind, { waitAtLimit: false })
      const v = out.verdict
      if (v.kind === 'couldnt-ask' && v.reason === 'stopped') break
      if (v.kind === 'couldnt-ask' && v.reason === 'limit') {
        await saveRun(run)
        return { status: 'paused', resumeAt: out.resumeAt ?? null, run: viewOf(run, false) }
      }
      next.verdict = v
      next.checkedAt = new Date().toISOString()
      asked++
      await saveRun(run)
      context.progress(tally(run).total - tally(run).left, tally(run).total)
      // No internet or a refused key: stop here, say why, and let the person press Continue later.
      if (v.kind === 'couldnt-ask' && (v.reason === 'no-internet' || v.reason === 'bad-key' || v.reason === 'server' || v.reason === 'too-slow')) {
        return { status: 'stopped-reason', reason: v.reason, asked, run: viewOf(run, false) }
      }
    }
  } finally {
    context.signal.removeEventListener('abort', stop)
  }
  await saveRun(run)
  if (context.signal.aborted) return { status: 'stopped', asked, run: viewOf(run, false) }
  return { status: 'done', asked, run: viewOf(run, false) }
}

/** Opens one file's VirusTotal page in the browser. The row number is checked against the saved run. */
const lookUp: ToolAction = async (context, args) => {
  const index = (args as { index?: unknown } | null)?.index
  if (!Number.isInteger(index)) return { status: 'refused', reason: 'Choose the file again.' }
  const run = await loadRun(cardKey(context.drive))
  const item = run?.items.find((i) => i.index === index)
  if (!item || !item.sha || !isSha256(item.sha)) return { status: 'refused', reason: 'Check this card first.' }
  const url = SafeFilesService.lookupLink(item.sha)
  if (!url) return { status: 'refused', reason: 'Check this card first.' }
  await shell.openExternal(url)
  return { status: 'opened' }
}

export const tool: MainTool = {
  id: 'safe-check',
  actions: { status, start, continue: cont, lookUp },
}
