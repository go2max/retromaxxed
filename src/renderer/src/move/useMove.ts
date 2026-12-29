import { useCallback, useEffect, useState } from 'react'
import type { MoveView } from '../../../main/move-state'
import type { FlashPlan } from '../../../core/flash'
import type { FlashOutcome, FlashRefusal } from '../../../core/move-types'
import type { HashOutcome } from '../../../core/os-image'
import type { ReadyState } from '../../../core/bring-over'
import type { CheckResult } from '../../../core/computer-check'
import type { BackupOutcome, Partition, EjectOutcome } from '../../../core/types'
import type { Sample } from './text'

export type { MoveView }

export interface MoveCard {
  id: string
  name: string
  size: number | null
  isOld: boolean
  verdict: { ok: true } | { ok: false; reason: string } | null
  partitions: { label: string | null; filesystem: string | null; size: number | null; mounted: boolean; files: number | null }[]
}

/** A system the flow may offer, as data/systems.json gives it plus this board's match. */
export interface SystemOption {
  system: {
    id: string
    name: string
    summary: string
    releases: string
    guide: string
    publishedHash: { kind: 'sha1' | 'sha256' | 'md5'; of: 'image' | 'download' } | null
    minCardBytes: number
    writeWith?: 'rufus'
    warnings: string[]
  }
  reason: string
  confirmed: boolean
  boards: { board: string; group: string; status: 'tested' | 'beta' | 'untested' }[]
}

export interface ModelRow {
  folder: string
  board: string
  group: string | null
  sameScreen: boolean
  refusal: string | null
  tried: boolean
}

export interface ModelGroupView {
  kinds: string[]
  folders: { folder: string; board: string; kinds: string[]; partial: boolean; likeOldCard: { matches: number; compared: number } | null }[]
}

export type ImageResult =
  | { status: 'checked'; view: MoveView | null }
  | { status: 'refused'; reason: string }
  | { status: 'failed'; reason: 'tool' | 'other' }
  | { status: 'cancelled' }

export type WriteResult = { status: 'blocked'; why: string; found?: string | null } | { status: 'outcome'; outcome: FlashOutcome }

/** A step that can't go ahead for a reason the person can act on. The words are for the screen. */
export type Refused = { status: 'refused'; text: string }

/** What the copy takes, as the window sends it. The main process checks it against the card. */
export type CopyChoiceArg = { mode: 'all' } | { mode: 'saves' } | { mode: 'consoles'; consoles: string[] }

export type ProgressKind = 'copy' | 'bring' | 'backup' | 'image' | 'write'
export interface Progress {
  kind: ProgressKind
  stage: string | null
  done: number
  total: number
  samples: Sample[]
}

/** Typed wrapper over the bridge. Every call goes to the main process, which checks again. */
export const move = {
  view: (id: string) => window.studio.move.view(id) as Promise<MoveView | null>,
  begin: (id: string) => window.studio.move.begin(id) as Promise<{ status: 'ok'; view: MoveView } | { status: 'not-arkos' } | { status: 'gone' }>,
  startOver: (id: string) => window.studio.move.startOver(id),
  go: (id: string, step: number) => window.studio.move.go(id, step) as Promise<MoveView | null>,
  copyChoose: (id: string) => window.studio.move.copyChoose(id) as Promise<MoveView | Refused | null>,
  copyConsoles: (id: string) => window.studio.move.copyConsoles(id) as Promise<string[] | null>,
  copyChoice: (id: string, choice: CopyChoiceArg) => window.studio.move.copyChoice(id, choice) as Promise<MoveView | Refused | { status: 'failed'; why: string } | null>,
  copyPlan: (id: string) => window.studio.move.copyPlan(id) as Promise<CopyPlanView | null>,
  copyStart: (id: string) => window.studio.move.copyStart(id) as Promise<MoveView | Refused | { status: 'failed'; why: string }>,
  copySkip: (id: string) => window.studio.move.copySkip(id) as Promise<MoveView | null>,
  backup: (id: string) => window.studio.move.backup(id) as Promise<BackupOutcome | { status: 'failed'; why: string } | null>,
  pause: () => window.studio.move.pause(),
  systems: (id: string) => window.studio.move.systems(id) as Promise<{ board: string | null; systems: SystemOption[] } | null>,
  chooseSystem: (id: string, systemId: string) => window.studio.move.chooseSystem(id, systemId) as Promise<MoveView | null>,
  /** "Do it for me" only: the app fills in the system when it can tell. The main process decides; the window sends the id only. */
  fillSystem: (id: string) => window.studio.move.fillSystem(id) as Promise<MoveView | null>,
  openLink: (systemId: string, which: 'releases' | 'guide') => window.studio.move.openLink(systemId, which),
  openRufus: () => window.studio.move.openRufus(),
  pickImage: (id: string) => window.studio.move.pickImage(id) as Promise<ImageResult>,
  practiceImage: (id: string) => window.studio.move.practiceImage(id) as Promise<ImageResult>,
  cancelCheck: () => window.studio.move.cancelCheck(),
  hashCheck: (id: string, typed: string) => window.studio.move.hashCheck(id, typed) as Promise<HashOutcome | null>,
  acknowledgeUnchecked: (id: string, on: boolean) => window.studio.move.acknowledgeUnchecked(id, on) as Promise<MoveView | null>,
  allowWriting: (on: boolean) => window.studio.move.allowWriting(on),
  cards: (id: string) => window.studio.move.cards(id) as Promise<{ cards: MoveCard[] } | null>,
  practiceRun: (id: string, cardId: string) => window.studio.move.practiceRun(id, cardId) as Promise<FlashPlan | { status: 'failed'; why: string } | null>,
  write: (id: string, cardId: string, typed: string, anyway = false, acceptUnknown = false, skipCheck = false) =>
    window.studio.move.write(id, cardId, typed, anyway, acceptUnknown, skipCheck) as Promise<WriteResult>,
  computerCheck: (id: string, fresh = false) => window.studio.move.computerCheck(id, fresh) as Promise<CheckResult | null>,
  cancelWrite: () => window.studio.move.cancelWrite(),
  rufusCard: (id: string, cardId: string) => window.studio.move.rufusCard(id, cardId) as Promise<MoveView | { status: 'failed'; why: string }>,
  models: (id: string) => window.studio.move.models(id) as Promise<ModelsView | null>,
  modelPlan: (id: string, folder: string) => window.studio.move.modelPlan(id, folder) as Promise<ModelPlanView | null>,
  modelApply: (id: string, folder: string) => window.studio.move.modelApply(id, folder) as Promise<ModelApplyView>,
  backups: (id: string) => window.studio.move.backups(id) as Promise<BackupsView>,
  backupPlan: (id: string, name: string) => window.studio.move.backupPlan(id, name) as Promise<BackupPreviewView | null>,
  backupApply: (id: string, planId: string, sure: boolean) => window.studio.move.backupApply(id, planId, sure) as Promise<BackupOutcomeView | null>,
  started: (id: string, value: boolean) => window.studio.move.started(id, value) as Promise<MoveView | null>,
  ejectNew: (id: string) => window.studio.move.ejectNew(id) as Promise<EjectOutcome>,
  ready: (id: string) => window.studio.move.ready(id) as Promise<ReadyState | null>,
  bringPlan: (id: string) => window.studio.move.bringPlan(id) as Promise<BringPlanView | null>,
  bringStart: (id: string) => window.studio.move.bringStart(id) as Promise<MoveView | { status: 'failed'; why: string } | { status: 'not-ready'; ready: ReadyState } | { status: 'blocked'; text: string }>,
  gamesCards: (id: string) => window.studio.move.gamesCards(id) as Promise<{ cards: GamesCardRow[] } | null>,
  gamesChoice: (id: string, choice: 'same' | 'separate' | 'ask', cardId?: string) =>
    window.studio.move.gamesChoice(id, choice, cardId) as Promise<MoveView | { status: 'refused'; text: string } | { status: 'failed'; why: string } | null>
}

/** One plugged-in card for the games choice: a verdict in plain words, and the notes for an accepted card. */
export interface GamesCardRow {
  id: string
  name: string
  size: number | null
  partitions: { label: string | null; filesystem: string | null }[]
  verdict: { ok: true; notes: string[] } | { ok: false; text: string }
}

export interface CopyPlanView {
  status: 'ok' | 'old-missing'
  files?: number
  bytes?: number
  existing?: number
  freeBytes?: number | null
  tooBig?: string[]
  refusal?: string | null
  notes?: string[]
}

export interface ModelsView {
  status: 'ok' | 'no-card' | 'no-start-part'
  folders?: ModelRow[]
  picked?: string | null
  groups?: { reference: string | null; groups: ModelGroupView[] }
  applied?: string | null
}

export interface ModelPlanView {
  folder: string
  board: string
  group: string | null
  writes: string[]
  moveAside: string[]
  bytes: number
  freeBytes: number | null
  refusal: string | null
}

export type ModelApplyView =
  | { status: 'done'; copied: number; moved: string[] }
  | { status: 'failed'; reason: string; restored: boolean; problems: string[] }
  | { status: 'failed'; why: string }

export interface BringPlanView {
  status: 'ok' | 'no-card' | 'no-source' | 'not-chosen' | 'ambiguous' | 'refused'
  /** For 'no-card': which card is missing. */
  target?: 'games' | 'system' | { name: string; size: number | null } | null
  /** For 'refused': why the saved games card can't be used now. */
  text?: string
  from?: 'folder' | 'drive'
  files?: number
  bytes?: number
  existing?: number
  freeBytes?: number | null
  tooBig?: string[]
  refusal?: string | null
  leftOut?: string[]
  problems?: string[]
}

export type { Partition, FlashRefusal }

/** Keeps the progress of one job and a few recent samples, so the time left can be worked out. */
export function useProgress(): { progress: Progress | null; clear: (kind?: ProgressKind) => void } {
  const [progress, setProgress] = useState<Progress | null>(null)
  useEffect(() => {
    return window.studio.move.onProgress((event) => {
      const now = Date.now()
      setProgress((current) => {
        const same = current && current.kind === event.kind
        const samples = same && event.done >= current.done ? [...current.samples, { at: now, done: event.done, total: event.total }].slice(-30) : [{ at: now, done: event.done, total: event.total }]
        return { kind: event.kind, stage: event.stage ?? null, done: event.done, total: event.total, samples }
      })
    })
  }, [])
  const clear = useCallback((kind?: ProgressKind) => setProgress((current) => (kind && current?.kind !== kind ? current : null)), [])
  return { progress, clear }
}

/** The systems offered for this card, and the one chosen (if any). */
export function useSystemOptions(driveId: string, systemId: string | null): { systems: SystemOption[]; chosen: SystemOption | null } {
  const [systems, setSystems] = useState<SystemOption[]>([])
  useEffect(() => {
    let alive = true
    void move.systems(driveId).then((r) => alive && setSystems(r?.systems ?? []))
    return () => {
      alive = false
    }
  }, [driveId])
  return { systems, chosen: systems.find((s) => s.system.id === systemId) ?? null }
}

/** The start-up files backed up from the old card, listed for the new card. */
export interface BackupsView {
  status: 'ok' | 'no-vault'
  backups: { name: string; created: string | null }[]
}

/** A preview of putting a backup's start-up files back. Mirrors BootRestorePreview in core/boot-restore.ts. */
export interface BackupPreviewView {
  planId: string
  backupName: string
  created: string | null
  sameCard: boolean
  sameBoard: boolean | null
  blocked: string | null
  files: { name: string; action: 'add' | 'replace' | 'same'; card: { bytes: number; modified: string } | null; backup: { bytes: number; created: string | null } }[]
  refused: { name: string; reason: string }[]
  overLimit: number
  notes: string[]
}

/** What putting a backup back did. Mirrors BootRestoreOutcome in core/boot-restore.ts. */
export type BackupOutcomeView =
  | { status: 'done'; changeId: string | null; files: number; check: { complete: boolean; lines: string[] } | null }
  | { status: 'interrupted'; changeId: string; reason: string }
  | { status: 'refused'; reason: string }
  | { status: 'failed'; reason?: string; why?: string }
