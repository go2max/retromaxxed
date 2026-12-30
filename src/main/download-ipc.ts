/**
 * The window's side of "download a system image": look for the newest release, plan, start, pause, stop, continue.
 * The window sends ids only (system id, item id, drive id). Addresses and paths stay here. The app's own download
 * folder is the only folder used; the window sees its name, never its path.
 */
import { app, ipcMain, type WebContents } from 'electron'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ImageCheck } from '../core/move-types'
import { checksumFor, lookupLatest, readLimited, MAX_CHECKSUM_BYTES, LOOKUP_TEXT, type ReleaseItem, type LookupFailure } from '../core/release-lookup'
import {
  checkNewerRelease,
  httpsTransport,
  openFollowing,
  planDownload,
  runDownload,
  unfinishedDownloads,
  STOP_TEXT,
  type DownloadPlan,
  type DownloadStop,
  type Transport,
  keepFinishedParts,
  removeKeptParts
} from '../core/system-download'
import { SYSTEMS, type SystemEntry } from '../core/systems'
import { readHandheld } from '../core/handheld-match'

export const DOWNLOAD_EVENT = 'download:event'
const STATE_FILE = 'system-download.json'

/** What the window gets for a plan: names and numbers only. */
export interface PlanView {
  itemId: string
  label: string
  folderName: string
  files: number
  sizeBytes: number
  neededBytes: number
  freeBytes: number
  room: boolean
  date: string | null
  /** Whether a checksum is known for the file before the download starts. */
  checksum: 'release-digest' | 'checksum-file' | 'none'
}

export type DownloadEvent =
  | { kind: 'progress'; systemId: string; name: string; done: number; size: number }
  | { kind: 'stopped'; systemId: string; stop: DownloadStop; text: string; resumable: boolean; name: string | null; kept: number }
  | { kind: 'done'; systemId: string; view: unknown; hashNote: string; checked: boolean; partChecks: { name: string; status: string }[] }

/** Shown after a Stop that kept finished parts. Says what stays and how to remove it. */
const STOPPED_KEPT_TEXT = 'Stopped. Finished parts are kept, so it can go on later. The part in progress was removed. Remove kept parts deletes them.'

interface PendingItem {
  tag: string
  label: string
  parts: { name: string; url: string; size: number; date: string | null; sha256: string | null }[]
  sha256: string | null
  /** Where sha256 came from: GitHub's digest or the release's checksum file. Null when there is none. */
  sha256Source?: 'github' | 'checksum-file' | null
  checksumUrl: string | null
}

interface SystemState {
  lastTag: string | null
  pending: PendingItem | null
  /** Finished part files a Stop kept, by name. Only names of this system's listed files. */
  kept?: string[]
}

interface Look {
  tag: string
  items: Map<string, ReleaseItem>
}

export interface DownloadHost {
  /** Records a checked image for a drive, the same way a chosen file is recorded. Returns the move view. */
  recordImage: (driveId: string, check: Extract<ImageCheck, { ok: true }>, original: string) => Promise<unknown>
  /** Practice drives (the fake sample card) are recorded as practice. Nothing is written to a device here. */
  isPractice: (driveId: unknown) => boolean
  /** Folder for this system's downloads (the app's own folder). */
  downloadsRoot: () => string
  /** Test hook: a transport that reaches a local server. Default: https. */
  transport?: () => Transport
  /** Test hook: where the state file lives. Default: the app's data folder. */
  stateDir?: () => string
}

const looks = new Map<string, Look>()
const active = new Map<string, { ctl: AbortController; stopRequested: boolean }>()
/** The last progress of a running download, so a page opened again can show it. */
const lastProgress = new Map<string, { name: string; done: number; size: number }>()

function systemById(id: unknown): SystemEntry | null {
  if (typeof id !== 'string') return null
  return SYSTEMS.find((s) => s.id === id) ?? null
}

async function readStateFile(dir: string): Promise<Record<string, SystemState>> {
  try {
    const raw = JSON.parse(await readFile(join(dir, STATE_FILE), 'utf8')) as { systems?: Record<string, SystemState> }
    return raw.systems && typeof raw.systems === 'object' ? raw.systems : {}
  } catch {
    return {}
  }
}

async function systemState(dir: string, systemId: string): Promise<SystemState> {
  const all = await readStateFile(dir)
  const s = all[systemId]
  const kept = Array.isArray(s?.kept) ? s.kept.filter((n): n is string => typeof n === 'string') : []
  return { lastTag: typeof s?.lastTag === 'string' ? s.lastTag : null, pending: s?.pending ?? null, kept }
}

async function saveSystemState(dir: string, systemId: string, change: (s: SystemState) => void): Promise<void> {
  const all = await readStateFile(dir)
  const s = all[systemId] ?? { lastTag: null, pending: null }
  change(s)
  all[systemId] = s
  await mkdir(dir, { recursive: true })
  const tmp = join(dir, `${STATE_FILE}.tmp`)
  await writeFile(tmp, JSON.stringify({ systems: all }, null, 2), 'utf8')
  await rename(tmp, join(dir, STATE_FILE))
}

function itemToPending(tag: string, item: ReleaseItem): PendingItem {
  return {
    tag,
    label: item.label,
    parts: item.parts.map((p) => ({ name: p.name, url: p.url, size: p.size, date: p.date, sha256: p.sha256 })),
    sha256: item.sha256,
    checksumUrl: item.checksumUrl
  }
}

function pendingSystem(system: SystemEntry, pending: PendingItem): SystemEntry {
  return { ...system, downloads: pending.parts.map((p) => ({ name: p.name, url: p.url, sha256: p.sha256 })), publishedHash: null }
}

/** The checksum for a file: its release digest, or a checksum file in the release. Parts carry their own digests. */
async function checksumOf(transport: Transport, item: ReleaseItem, signal: AbortSignal): Promise<{ sha256: string | null; from: 'release-digest' | 'checksum-file' | 'none' }> {
  if (item.parts.length > 0 && item.parts.every((p) => p.sha256)) return { sha256: null, from: 'release-digest' }
  if (item.sha256) return { sha256: item.sha256, from: 'release-digest' }
  if (!item.checksumUrl) return { sha256: null, from: 'none' }
  const opened = await openFollowing(transport, item.checksumUrl, {}, signal).catch(() => null)
  if (!opened || !opened.ok) return { sha256: null, from: 'none' }
  if (opened.reply.status !== 200) {
    opened.reply.discard()
    return { sha256: null, from: 'none' }
  }
  const text = await readLimited(opened.reply, MAX_CHECKSUM_BYTES)
  if (text === null) return { sha256: null, from: 'none' }
  const names = item.parts.map((p) => p.name)
  for (const name of [...names, item.label]) {
    const found = checksumFor(text, name)
    if (found) return { sha256: found, from: 'checksum-file' }
  }
  return { sha256: null, from: 'none' }
}

/**
 * Test-only: when RK_TEST_DOWNLOAD_BASE is set in an unpacked (development) build, every address goes to that local
 * server, keeping its path. A packaged app ignores the setting. Used for screenshots and manual checks, never by users.
 */
function testTransport(): Transport | null {
  const base = process.env['RK_TEST_DOWNLOAD_BASE']
  if (!base || app.isPackaged || !/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) return null
  return async (url, init) => {
    const u = new URL(url)
    const res = await fetch(base + u.pathname + u.search, { headers: init.headers, redirect: 'manual', signal: init.signal })
    return {
      status: res.status,
      header: (name) => res.headers.get(name),
      body: (res.body ?? (async function* () {})()) as AsyncIterable<Uint8Array>,
      discard: () => void res.body?.cancel().catch(() => undefined)
    }
  }
}

export function registerDownloadHandlers(host: DownloadHost): void {
  const sendTo = (sender: WebContents, payload: DownloadEvent): void => {
    if (!sender.isDestroyed()) sender.send(DOWNLOAD_EVENT, payload)
  }
  const transport = (): Transport => (host.transport ? host.transport() : testTransport() ?? httpsTransport())
  const stateDir = (): string => (host.stateDir ? host.stateDir() : app.getPath('userData'))
  const folderFor = (systemId: string): string => join(host.downloadsRoot(), systemId)

  /** Step 1: "Look for the newest version". One request. Failures are one calm sentence. */
  ipcMain.handle('download:look', async (_e, systemId: unknown) => {
    const system = systemById(systemId)
    if (!system) return { ok: false as const, text: LOOKUP_TEXT['not-a-repo'] }
    const ctl = new AbortController()
    const result = await lookupLatest(transport(), system.releases, ctl.signal)
    if (!result.ok) return { ok: false as const, text: LOOKUP_TEXT[result.reason as LookupFailure] }
    looks.set(system.id, { tag: result.tag, items: new Map(result.items.map((i) => [i.id, i])) })
    return {
      ok: true as const,
      tag: result.tag,
      noFiles: result.noFiles,
      items: result.items.map((i) => {
        const reading = readHandheld(i.label, system.handhelds)
        return {
          id: i.id,
          label: i.label,
          size: i.size,
          date: i.date,
          parts: i.parts.length,
          broken: i.broken,
          handheld: { group: reading.group, match: reading.match, chip: reading.chip, source: reading.source }
        }
      })
    }
  })

  /** On opening the page: the state of the last download, and any partial one to continue. No request. */
  ipcMain.handle('download:status', async (_e, systemId: unknown) => {
    const system = systemById(systemId)
    if (!system) return null
    const s = await systemState(stateDir(), system.id)
    const unfinished = s.pending ? await unfinishedDownloads(folderFor(system.id), pendingSystem(system, s.pending)).catch(() => []) : []
    return {
      running: active.has(system.id),
      progress: lastProgress.get(system.id) ?? null,
      lastTag: s.lastTag,
      pending: s.pending ? { label: s.pending.label, tag: s.pending.tag, files: s.pending.parts.length } : null,
      unfinished: unfinished.map((u) => ({ name: u.name, bytes: u.bytes, size: u.size }))
    }
  })

  /** On opening the page: one request. A newer tag than the last finished download, or null (silent on failure). */
  ipcMain.handle('download:newer', async (_e, systemId: unknown) => {
    const system = systemById(systemId)
    if (!system) return null
    const s = await systemState(stateDir(), system.id)
    return checkNewerRelease(transport(), system.releases, s.lastTag, true, new AbortController().signal)
  })

  /** Planning: sizes and room, from one small request per file. Nothing is written. */
  ipcMain.handle('download:plan', async (_e, driveId: unknown, systemId: unknown, itemId: unknown) => {
    const system = systemById(systemId)
    if (!system || typeof itemId !== 'string') return { ok: false as const, text: 'Look for the newest version first.' }
    const ctl = new AbortController()
    const folder = folderFor(system.id)
    if (itemId === 'pending') {
      // After a restart: the item chosen before, kept in the app's own data.
      const s = await systemState(stateDir(), system.id)
      if (!s.pending) return { ok: false as const, text: 'Look for the newest version first.' }
      const planned = await planDownload(pendingSystem(system, s.pending), folder, transport(), { signal: ctl.signal })
      if (!planned.ok) return { ok: false as const, text: STOP_TEXT[planned.stop] }
      const item = { id: 'pending', label: s.pending.label, parts: [], size: 0, date: s.pending.parts[0]?.date ?? null, broken: false, sha256: s.pending.sha256, checksumUrl: null } as ReleaseItem
      const perPart = s.pending.parts.every((p) => p.sha256)
      return { ok: true as const, plan: planView(item, planned.plan, perPart ? 'release-digest' : s.pending.sha256 ? 'checksum-file' : 'none', folder) }
    }
    const look = looks.get(system.id)
    if (!look) return { ok: false as const, text: 'Look for the newest version first.' }
    const item = look.items.get(itemId)
    if (!item || item.broken) return { ok: false as const, text: 'This file is missing a part in the release, so it cannot be downloaded. Use the browser button.' }
    const sum = await checksumOf(transport(), item, ctl.signal)
    const planned = await planDownload(pendingSystem(system, itemToPending(look.tag, item)), folder, transport(), { signal: ctl.signal })
    if (!planned.ok) return { ok: false as const, text: STOP_TEXT[planned.stop] }
    await saveSystemState(stateDir(), system.id, (s) => {
      s.pending = {
        ...itemToPending(look.tag, item),
        sha256: sum.sha256,
        sha256Source: sum.from === 'release-digest' ? 'github' : sum.from === 'checksum-file' ? 'checksum-file' : null,
        checksumUrl: null
      }
    })
    return { ok: true as const, plan: planView({ ...item, sha256: sum.sha256 }, planned.plan, sum.from, folder) }
  })

  /** Start, or continue after a pause or a restart. The press must repeat the size and the folder shown. */
  ipcMain.handle('download:start', async (event, driveId: unknown, systemId: unknown, press: unknown) => {
    const system = systemById(systemId)
    if (!system) return { ok: false as const, text: 'Choose a file first.' }
    if (active.has(system.id)) return { ok: false as const, text: 'A download for this system is already running.' }
    const s = await systemState(stateDir(), system.id)
    if (!s.pending) return { ok: false as const, text: 'Choose a file first.' }
    const pressed = press as { totalBytes?: unknown; folderName?: unknown } | null
    if (!pressed || typeof pressed.totalBytes !== 'number' || pressed.folderName !== system.id) return { ok: false as const, text: STOP_TEXT['press-mismatch'] }

    const pending = s.pending
    const sys = pendingSystem(system, pending)
    const folder = folderFor(system.id)
    const planned = await planDownload(sys, folder, transport(), { signal: new AbortController().signal })
    if (!planned.ok) return { ok: false as const, text: STOP_TEXT[planned.stop] }
    const plan: DownloadPlan = planned.plan
    if (plan.totalBytes !== pressed.totalBytes) return { ok: false as const, text: STOP_TEXT['press-mismatch'] }
    if (!plan.room) return { ok: false as const, text: STOP_TEXT['no-room'] }

    const ctl = new AbortController()
    const run = { ctl, stopRequested: false }
    active.set(system.id, run)
    const sender = event.sender
    void (async () => {
      try {
        const result = await runDownload(sys, plan, { folder, totalBytes: plan.totalBytes }, transport(), {
          signal: ctl.signal,
          typedHash: pending.sha256 ?? undefined,
          typedSource: pending.sha256Source === 'checksum-file' ? 'checksum-file' : 'github',
          onProgress: (p) => {
            lastProgress.set(system.id, { name: p.name, done: p.done, size: p.size })
            sendTo(sender, { kind: 'progress', systemId: system.id, name: p.name, done: p.done, size: p.size })
          }
        })
        if ('check' in result) {
          const view = await host.recordImage(driveId as string, result.check, result.archive)
          await saveSystemState(stateDir(), system.id, (st) => {
            st.lastTag = pending.tag
            st.pending = null
          })
          sendTo(sender, { kind: 'done', systemId: system.id, view, hashNote: result.hashNote, checked: result.checked, partChecks: result.partChecks })
          return
        }
        if (run.stopRequested) {
          // Finished parts stay, so the next Download goes on from them. Only the part in progress is removed.
          const kept = await keepFinishedParts(folder, pending.parts)
          await saveSystemState(stateDir(), system.id, (st) => {
            st.pending = null
            st.kept = [...(st.kept ?? []), ...kept]
          })
          sendTo(sender, {
            kind: 'stopped',
            systemId: system.id,
            stop: 'paused',
            text: kept.length > 0 ? STOPPED_KEPT_TEXT : 'Stopped. The part in progress was removed. Nothing finished was kept.',
            resumable: false,
            name: null,
            kept: kept.length
          })
          return
        }
        const resumable = result.stop === 'paused' || result.stop === 'lost' || result.stop === 'incomplete'
        if (!resumable) {
          await saveSystemState(stateDir(), system.id, (st) => {
            st.pending = null
          })
        }
        sendTo(sender, { kind: 'stopped', systemId: system.id, stop: result.stop, text: STOP_TEXT[result.stop], resumable, name: result.name ?? null, kept: 0 })
      } catch {
        sendTo(sender, { kind: 'stopped', systemId: system.id, stop: 'lost', text: STOP_TEXT.lost, resumable: true, name: null, kept: 0 })
      } finally {
        active.delete(system.id)
        lastProgress.delete(system.id)
      }
    })()
    return { ok: true as const }
  })

  /** Removes the finished parts a Stop kept. Only this system's listed file names, and only inside its folder. */
  ipcMain.handle('download:remove-kept', async (_e, systemId: unknown) => {
    const system = systemById(systemId)
    if (!system || active.has(system.id)) return { ok: false as const, removed: 0 }
    const kept = (await systemState(stateDir(), system.id)).kept ?? []
    const removed = await removeKeptParts(folderFor(system.id), system.downloads.map((d) => d.name), kept)
    await saveSystemState(stateDir(), system.id, (st) => {
      st.kept = []
    })
    return { ok: true as const, removed }
  })

  /** Pause keeps what was downloaded. Leaving the page does not call this: the download goes on. */
  ipcMain.handle('download:pause', (_e, systemId: unknown) => {
    const system = systemById(systemId)
    if (!system) return false
    active.get(system.id)?.ctl.abort()
    return true
  })

  /** Stop removes the partial files of this system's download. */
  ipcMain.handle('download:stop', (_e, systemId: unknown) => {
    const system = systemById(systemId)
    if (!system) return false
    const run = active.get(system.id)
    if (run) {
      run.stopRequested = true
      run.ctl.abort()
      return true
    }
    return false
  })
}

function planView(item: ReleaseItem, p: DownloadPlan, checksum: PlanView['checksum'], folder: string): PlanView {
  return {
    itemId: item.id,
    label: item.label,
    folderName: folder.split(/[\\/]/).pop() ?? 'downloads',
    files: p.files.length,
    sizeBytes: p.totalBytes,
    neededBytes: p.neededBytes,
    freeBytes: p.freeBytes,
    room: p.room,
    date: item.date,
    checksum
  }
}
