/** The contract for one tool in the Tools tab. See docs/adding-a-tool.md. */
import type { LedgerEntry } from './ledger'
import type { Drive } from './types'

export interface ToolContext {
  /** The card, looked up afresh for this call. Its games partition is labelled EASYROMS. */
  drive: Drive
  /** This card's folder on the computer, for exports and copies. */
  vault: string
  /** Stops when the person presses Cancel or the window closes. */
  signal: AbortSignal
  /** Bytes done and in total. `files` is optional: the files done and in total, for a time left from the real speed. */
  progress(done: number, total: number, files?: { done: number; total: number }): void
  /**
   * Runs something that changes the card or writes many files. Holds the app's one busy flag, so nothing else can
   * change the card at the same time. Throws ToolBusyError when something else is running.
   */
  change<T>(task: () => Promise<T>): Promise<T>
  /**
   * Adds an entry to the repair ledger. Call it after every change to the card. Never throws.
   * `onCard: false` keeps the entry on this computer only, for an action that does not change the card.
   */
  record(entry: Omit<LedgerEntry, 'when' | 'appVersion'>, options?: { onCard?: boolean }): Promise<void>
  /** Lets the person choose where to save. Null when they cancel. The window never gets the path. */
  askSave(suggestedName: string, extensions: string[]): Promise<string | null>
  askOpen(extensions: string[], options?: { many?: boolean; folder?: boolean }): Promise<string[]>
}

export class ToolBusyError extends Error {
  constructor() {
    super('Something else is using the card.')
    this.name = 'ToolBusyError'
  }
}

/** `args` comes from the window and is untrusted: check it before use. Never accept a path from it. */
export type ToolAction = (context: ToolContext, args: unknown) => Promise<unknown>

export interface MainTool {
  id: string
  actions: Record<string, ToolAction>
  /**
   * True for a tool that works with no card in: its actions get a context with no card (drive is null, so they must
   * not read one) and the computer's backup folder as the vault. Its actions may not call change() or record().
   */
  cardless?: boolean
}

/** `message` is set only when the card's check stopped the change: one plain sentence the window can show. */
export type ToolResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: 'busy' | 'card-gone' | 'cancelled' | 'failed'; message?: string; /** For busy: the card in the way, to offer opening it. */ cardId?: string }
