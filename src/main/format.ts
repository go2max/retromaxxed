/**
 * The games-card formatter's handlers. The window sends a card id and the typed name, never a path. Every check runs
 * again here, and again in the privileged helper. One ledger entry is written when a card was changed.
 */
import { app, ipcMain } from 'electron'
import { readdir } from 'node:fs/promises'
import { listDrives } from '../core/drives'
import { addToLedger, type LedgerEntry } from '../core/ledger'
import { allConsoles } from '../core/consoles'
import type { Drive, Partition } from '../core/types'
import { checkDrive } from '../core/safety'
import { checkFormatTarget, formatGamesCard, needsTypedName, type FormatOutcome } from '../core/flash/format'
import { topLevelFolders } from '../core/flash/format-plan'
import { defaultProtectedPaths } from '../core/flash/check'
import { FLASHING_ENABLED } from '../core/flash/switch'
import type { MoveHost } from './move'

type Fail = { status: 'failed'; why: string }

/** The folders to make: the system card's own console folders when it is in, else every folder the app knows. */
async function foldersFor(system: Drive | null): Promise<string[]> {
  const known = allConsoles().map((c) => c.folder)
  let names: string[] = []
  const games = system?.partitions.find((p) => (p.label ?? '') === 'EASYROMS' && p.mountPath)
  if (games?.mountPath) {
    try {
      names = (await readdir(games.mountPath, { withFileTypes: true }))
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .slice(0, 500)
    } catch {
      names = []
    }
    names = names.filter((n) => known.some((k) => k === n || k.startsWith(`${n}/`)))
  }
  if (names.length === 0) names = known
  return topLevelFolders(names).folders
}

/** Files on the card: the top-level entries of each mounted partition. Null when any partition can't be counted. */
async function filesOn(partitions: Partition[]): Promise<number | null> {
  let total = 0
  for (const p of partitions) {
    if (!p.mountPath) {
      if ((p.size ?? 0) > 0) return null
      continue
    }
    try {
      total += (await readdir(p.mountPath)).length
    } catch {
      return null
    }
  }
  return total
}

async function systemOf(host: MoveHost, systemDriveId: string): Promise<Drive | null> {
  return host.findCard(systemDriveId)
}

export function registerFormatHandlers(host: MoveHost, helperPath: string): void {
  // The cards in the reader, each with its verdict. The system card is the one the handheld came from.
  ipcMain.handle('format:view', async (_e, systemDriveId: unknown) => {
    if (typeof systemDriveId !== 'string') return null
    const system = await systemOf(host, systemDriveId)
    const all = await listDrives(process.platform)
    const systemCards = system ? [{ size: system.size, partitions: system.partitions }] : []
    // The computer's own drives never appear. Only removable drives that are not the system's are listed.
    const removable = all.filter((d) => d.removable === true && !d.system)
    const cards = await Promise.all(
      removable.slice(0, 16).map(async (drive) => {
        const isSystem = system !== null && drive.id === system.id
        let verdict: { ok: boolean; text: string } | null = null
        if (!system) verdict = { ok: false, text: 'The card your handheld came from is not plugged in, so this card cannot be told apart from it.' }
        else if (isSystem) verdict = { ok: false, text: 'This is your system card. It is never formatted here.' }
        else {
          const r = checkFormatTarget(
            { id: drive.id, name: drive.name, size: drive.size ?? 0, partitions: drive.partitions },
            all,
            systemCards,
            process.platform,
            defaultProtectedPaths()
          )
          verdict = r.ok ? { ok: true, text: '' } : { ok: false, text: r.text }
        }
        return {
          id: drive.id,
          name: drive.name,
          size: drive.size,
          isSystem,
          verdict,
          filesOnCard: await filesOn(drive.partitions),
          partitions: drive.partitions.map((p) => ({ label: p.label, filesystem: p.filesystem, size: p.size, mounted: p.mountPath !== null }))
        }
      })
    )
    return { enabled: FLASHING_ENABLED, cards }
  })

  // Formats one card. The label and the typed name come from the window; nothing else does.
  ipcMain.handle(
    'format:run',
    async (_e, systemDriveId: unknown, cardId: unknown, options: unknown): Promise<FormatOutcome | Fail | null> => {
      if (typeof systemDriveId !== 'string' || typeof cardId !== 'string' || !options || typeof options !== 'object') return null
      const opts = options as { label?: unknown; typedName?: unknown }
      if (typeof opts.label !== 'string') return { status: 'failed', why: 'no-label' }
      const typedName = typeof opts.typedName === 'string' ? opts.typedName : null
      if (!host.claimBusy()) return { status: 'failed', why: 'busy' }
      try {
        const system = await systemOf(host, systemDriveId)
        const all = await listDrives(process.platform)
        const drive = all.find((d) => d.id === cardId)
        if (!drive) return { status: 'failed', why: 'no-card' }
        if (!system || (system.id === drive.id)) {
          return { status: 'refused', reason: 'system-card', text: 'This is your system card, or the handheld is not plugged in. Nothing was changed.' }
        }
        const files = await filesOn(drive.partitions)
        if (needsTypedName(files) && typedName !== drive.name) {
          return { status: 'refused', reason: 'name-not-typed', text: "Type the card's name exactly as it is shown, to confirm." }
        }
        const check = checkDrive(drive)
        if (!check.ok) return { status: 'refused', reason: 'not-allowed', text: check.reason }
        const folders = await foldersFor(system)
        const outcome = await formatGamesCard(
          {
            target: { id: drive.id, name: drive.name, size: drive.size ?? 0, partitions: drive.partitions },
            label: opts.label,
            folders,
            filesOnCard: files,
            typedName,
            systemCards: [{ size: system.size, partitions: system.partitions }]
          },
          {
            platform: process.platform,
            execPath: process.execPath,
            helperPath,
            protectedPaths: defaultProtectedPaths()
          }
        )
        // One ledger entry when the card was changed. Nothing is written for a refusal or a declined prompt.
        if (outcome.status === 'ready' || outcome.status === 'not-ready' || outcome.status === 'failed') {
          const entry: Omit<LedgerEntry, 'when' | 'appVersion'> = {
            action: 'new-card',
            title: 'Made a card ready for games',
            items: [],
            result: outcome.status === 'ready' ? 'done' : 'failed',
            reason: outcome.status === 'ready' ? undefined : outcome.text
          }
          await addToLedger(drive, host.vaultFor(drive), { ...entry, when: new Date(), appVersion: app.getVersion() }).catch(() => undefined)
        }
        return outcome
      } finally {
        host.releaseBusy()
      }
    }
  )
}
