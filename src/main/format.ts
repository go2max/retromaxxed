import { testCardDrives } from './test-card'
import { FORMAT_DAMAGED_TEXT } from '../core/write-gate'
import { forgetCardCheck } from './write-gate'
import { linkAfterWrite } from '../core/save-vault'
/**
 * The games-card formatter's handlers. The window sends a card id and the typed name, never a path. Every check runs
 * again here, and again in the privileged helper. One ledger entry is written when a card was changed.
 *
 * Most people have one card reader, so the system card is often NOT plugged in. Then the card is judged by what it looks
 * like and by the remembered system cards (see format-look.ts). The system card is refused by identity when it is there.
 */
import { app, ipcMain } from 'electron'
import { readdir } from 'node:fs/promises'
import { listDrives } from '../core/drives'
import { addToLedger, type LedgerEntry } from '../core/ledger'
import { allConsoles } from '../core/consoles'
import type { Drive } from '../core/types'
import { checkDrive } from '../core/safety'
import { formatGamesCard, type FormatOutcome } from '../core/flash/format'
import { decideFormat } from '../core/flash/format-look'
import { topLevelFolders } from '../core/flash/format-plan'
import { defaultProtectedPaths } from '../core/flash/check'
import { FLASHING_ENABLED } from '../core/flash/switch'
import { loadCards, type RememberedCard } from '../core/my-cards'
import { recordFormat } from './tools/card-health'
import type { MoveHost } from './move'
import { cardDisplayName } from '../core/card-name'
import { countCardFiles, fileCountWords, type FileCount, type ListedEntry } from '../core/file-count'

type Fail = { status: 'failed'; why: string }

/** The computer's drives, plus the made test card when RK3326_STUDIO_TEST_CARD names one (test only, see test-card.ts). */
async function allCards() {
  return [...(await listDrives(process.platform)), ...testCardDrives(app.isPackaged, process.env.RK3326_STUDIO_TEST_CARD)]
}

const CARDS_DIR = (): string => `${app.getPath('userData')}/my-cards`

/** The remembered cards that were system cards. Only their fingerprints and console folders are used. */
async function rememberedSystems(): Promise<RememberedCard[]> {
  const loaded = await loadCards(CARDS_DIR()).catch(() => ({ cards: [] as RememberedCard[] }))
  return loaded.cards.filter((c) => c.snapshot.kind === 'system' || c.snapshot.kind === 'both')
}

/** Console folders remembered for the system cards when the app has them. Otherwise every folder the app knows. */
function foldersFor(systems: RememberedCard[]): string[] {
  const remembered = systems.flatMap((c) => c.snapshot.consoles.map((k) => k.folder))
  const known = allConsoles().map((c) => c.folder)
  const pick = remembered.length > 0 ? remembered : known
  return topLevelFolders(pick).folders
}

/**
 * The files on a card, counted down every folder (up to the cap). A partition the computer didn't mount is counted as
 * unreadable: on a Mac, a Linux partition of a handheld card (ext4) is never mounted, so only the mounted partitions
 * are counted. Nothing is written.
 */
async function countFiles(drive: Drive): Promise<FileCount> {
  const list = async (path: string): Promise<ListedEntry[] | null> => {
    try {
      const entries = await readdir(path, { withFileTypes: true })
      return entries.map((e) => ({ name: e.name, isDir: e.isDirectory(), isFile: e.isFile() }))
    } catch {
      return null
    }
  }
  return countCardFiles(drive.partitions.map((p) => ({ label: p.label, mountPath: p.mountPath, size: p.size })), list)
}

/** The number for the typed-name rule: null when any part couldn't be counted, so the name is always asked. */
function fileCountOrNull(count: FileCount): number | null {
  return count.unreadable.length > 0 ? null : count.files
}

export function registerFormatHandlers(host: MoveHost, helperPath: string): void {
  // The cards in the reader, each with its verdict. Only removable drives that are not the system's are listed.
  ipcMain.handle('format:view', async (_e, systemDriveId: unknown) => {
    if (typeof systemDriveId !== 'string') return null
    const system = await host.findCard(systemDriveId)
    const systems = await rememberedSystems()
    const fingerprints = systems.map((c) => c.snapshot.fingerprint).filter((f): f is string => f !== null)
    const all = await allCards()
    const systemCards = system ? [{ size: system.size, partitions: system.partitions }] : []
    const removable = all.filter((d) => d.removable === true && !d.system)
    const cards = await Promise.all(
      removable.slice(0, 16).map(async (drive) => {
        const isSystem = system !== null && drive.id === system.id
        const count = await countFiles(drive)
        let verdict: { ok: boolean; text: string }
        let needsName = false
        if (isSystem) verdict = { ok: false, text: 'This is your system card. It is never formatted here.' }
        else {
          const d = await decideFormat(
            { id: drive.id, name: drive.name, size: drive.size ?? 0, partitions: drive.partitions },
            all,
            systemCards,
            process.platform,
            fingerprints,
            defaultProtectedPaths()
          )
          verdict = { ok: d.ok, text: d.text }
          needsName = d.needsName
        }
        return {
          id: drive.id,
          name: cardDisplayName(drive),
          deviceName: drive.name,
          size: drive.size,
          isSystem,
          verdict,
          needsName,
          filesOnCard: fileCountOrNull(count),
          filesText: fileCountWords(count),
          partitions: drive.partitions.map((p) => ({ label: p.label, filesystem: p.filesystem, size: p.size, mounted: p.mountPath !== null }))
        }
      })
    )
    return { enabled: FLASHING_ENABLED, systemFound: system !== null, rememberedSystems: systems.length, cards }
  })

  // Formats one card. The label and the typed name come from the window; nothing else does.
  ipcMain.handle(
    'format:run',
    async (_e, systemDriveId: unknown, cardId: unknown, options: unknown): Promise<FormatOutcome | Fail | null> => {
      if (typeof systemDriveId !== 'string' || typeof cardId !== 'string' || !options || typeof options !== 'object') return null
      const opts = options as { label?: unknown; typedName?: unknown; backupMade?: unknown }
      if (typeof opts.label !== 'string') return { status: 'failed', why: 'no-label' }
      const typedName = typeof opts.typedName === 'string' ? opts.typedName : null
      if (!host.claimBusy()) return { status: 'failed', why: 'busy' }
      try {
        const system = await host.findCard(systemDriveId)
        const all = await allCards()
        const drive = all.find((d) => d.id === cardId)
        if (!drive) return { status: 'failed', why: 'no-card' }
        if (system && system.id === drive.id) {
          return { status: 'refused', reason: 'system-card', text: 'This is your system card. Nothing was changed.' }
        }
        if (!checkDrive(drive).ok) return { status: 'refused', reason: 'not-allowed', text: 'This card cannot be formatted here.' }
        // A new image replaces the damaged list, so it is allowed; the person must say a full backup was made first.
        if (opts.backupMade !== true && (await host.writeBlocked(drive))) {
          return { status: 'refused', reason: 'card-file-list', text: FORMAT_DAMAGED_TEXT }
        }
        const systems = await rememberedSystems()
        const began = Date.now()
        const outcome = await formatGamesCard(
          {
            target: { id: drive.id, name: drive.name, size: drive.size ?? 0, partitions: drive.partitions },
            label: opts.label,
            folders: foldersFor(systems),
            typedName,
            systemCards: system ? [{ size: system.size, partitions: system.partitions }] : [],
            rememberedFingerprints: systems.map((c) => c.snapshot.fingerprint).filter((f): f is string => f !== null)
          },
          { platform: process.platform, execPath: process.execPath, helperPath, protectedPaths: defaultProtectedPaths() }
        )
        if (outcome.status === 'ready' || outcome.status === 'not-ready' || outcome.status === 'failed') {
          // Kept under the card as it was before the format (its fingerprint may change; see My cards).
          await recordFormat(drive, outcome.status === 'ready', began)
        }
        // A made-new card has a new file list: the result stored for the old one no longer describes it.
        if (outcome.status === 'ready' || outcome.status === 'not-ready') await forgetCardCheck(drive, host.vaultFor(drive))
        // The card's new mark is linked to its copies' folder, so the saves stay with this card (see linkAfterWrite).
        if (outcome.status === 'ready' || outcome.status === 'not-ready') {
          const vault = host.vaultFor(drive)
          const after = vault ? await host.findCard(drive.id) : null
          if (vault && after) await linkAfterWrite(vault, drive, after).catch(() => 'nothing' as const)
        }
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
