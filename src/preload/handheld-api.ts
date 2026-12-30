import { ipcRenderer, type IpcRendererEvent } from 'electron'
import type { LedgerReadResult } from '../core/ledger'
import type { Badge, GameFix, GameFixOutcome, GameProblem, GameStats, HandheldOutcome, HandheldSettings, HandheldStatus, LastPlayedPlan, PlayReport, ThemeBackgrounds } from '../core/handheld-types'
import type { WifiView } from '../core/wifi-check'
import type { FactsView } from '../core/handheld-facts-view'
import type { Suggestion } from '../core/play'
import type { ChosenDuplicates } from '../core/duplicate-choices'
import type { MenuStats } from '../core/menu-counts'
import type { ConsoleMenuStatus, SortChoice } from '../core/handheld'
import type { ConsoleCoresRead, ConsoleCoresSave } from '../core/console-cores-card'
import type { ButtonLayoutsRead, ButtonLayoutsSave } from '../core/button-layouts-card'
import type { BorderContext, BorderPick, BordersRead, BorderSave } from '../core/border-card'
import type { BorderScreen } from '../core/border'
import type { LayoutLine } from '../core/button-layouts'
import type { KidGamesCount } from '../core/kid-mode'
import type { BackupProgress, UndoOutcome } from '../core/types'

/*
 * The bridge for the Problems, Handheld, Play and Repairs screens. Only ids, game ids, fix ids and settings go
 * out; every path is worked out again in the main process. Replies carry names and text, never paths.
 */

/** Another card job is running, so nothing was done. The screens say so in plain words. */
export type Busy = { status: 'busy' }

export interface ProblemRow extends GameProblem {
  /** The file's name without its extension, as the list shows it. */
  title: string
  consoleFolder: string
  consoleName: string
}

export interface ProblemsReport {
  checked: number
  problems: ProblemRow[]
  recording: boolean
  notes: string[]
}

/** 'failed' is a check that couldn't finish. 'card-removed' only when the card is no longer there. */
export type ProblemsCheck = { status: 'done'; report: ProblemsReport; stopped: boolean } | Busy | { status: 'card-removed' } | { status: 'failed' }

export type ProblemsFix = GameFixOutcome | Busy

export type PictureOutcome =
  | { status: 'added'; name: string }
  | { status: 'cancelled' }
  | Busy
  | {
      status: 'failed'
      reason: 'not-picture' | 'too-large' | 'unreadable' | 'card-full' | 'card-removed' | 'not-supported' | 'invalid' | 'other' | 'settings-unreadable' | 'all-hidden' | 'games-unreadable' | 'no-kid-games' | 'effect-not-listed' | 'card-file-list'
    }

/** The next "did you like it?" question. `game` is the card-relative id, sent back as it is. Never a path. */
export type PlayQuestion =
  | { status: 'ask'; game: string; title: string; console: string }
  | { status: 'none' }
  | { status: 'off' }

export type PlaysSync = { status: 'written' } | { status: 'skipped' } | { status: 'failed'; reason: 'card-file-list' } | Busy

export interface PictureImage {
  type: 'image/png' | 'image/jpeg'
  data: Uint8Array
}

export type { ConsoleMenuStatus, SortChoice, Badge, GameFix, GameFixOutcome, GameStats, HandheldOutcome, HandheldSettings, HandheldStatus, LastPlayedPlan, LedgerReadResult, PlayReport, Suggestion, ThemeBackgrounds, UndoOutcome }

const progressListener = (channel: string) => (callback: (progress: BackupProgress) => void) => {
  const listener = (_event: IpcRendererEvent, progress: BackupProgress) => callback(progress)
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

export type RecipeLook =
  | { status: 'unreadable' | 'differs'; reason: string }
  | { status: 'read'; size: number; biosMissing: boolean; archiveDamaged: boolean; notes: string[]; fixes?: RecipeKnownFixes; knownFix?: RecipeKnownFix }
/** The shared list of known fixes (#301), for this exact file. `report` holds the file's size and checksums, only for the "give a fix back" text. */
export type RecipeKnownFix =
  | { status: 'checked'; exact: RecipeKnownFixEntry[]; otherVersion: boolean; report: RecipeReportBase }
  | { status: 'unreadable' | 'list-unreadable'; reason: string }
export interface RecipeKnownFixEntry { title: string; breaks: string; emulator: string; core: string | null; source: string; date: string; seen: string }
export interface RecipeReportBase { console: string; system: string; size: number; sha1: string; crc32: string }
/** Known fixes for this exact file (matched by name, size and checksum). Words only: no paths or checksums. */
export interface RecipeKnownFixView { id: string; title: string; seen: string; check: string; undo: string; readOnly: boolean }
export interface RecipeKnownFixes { offer: RecipeKnownFixView[]; readOnly: RecipeKnownFixView[] }
export type RecipeOpen =
  | { status: 'ok'; token: string; title: string; system: string; why: string; brokeAt: string; emulatorVersion: string; kind: string; changedBytes: number | null }
  | { status: 'failed'; reason: string }
  | { status: 'cancelled' }
export type RecipeTry =
  | { status: 'done'; undoId: string; name: string }
  | { status: 'failed'; reason: string }
  /** Part of the copy may be on the card. History can undo it. */
  | { status: 'interrupted'; undoId: string; reason: string }
export interface RecipeOptions {
  systems: string[]
  /** The system this card seems to be, from its layout. Null when not recognised. */
  preselect: string | null
  emulators: { emulator: string; core: string | null; label: string }[]
  /** The suggested emulator with its reason, or the words that say why none is suggested (a broken disc, a PSP game). */
  suggestion: RecipeSuggestion | null
}
export type RecipeSuggestion =
  | { kind: 'filled'; value: { emulator: string; core: string | null }; label: string; reason: string }
  | { kind: 'kept'; value: { emulator: string; core: string | null }; label: string; reason: string }
  | { kind: 'problem'; text: string }
  | { kind: 'leave'; reason: string }
export type RecipeEmulatorTry = { status: 'done'; undoId: string } | { status: 'failed'; reason: string } | { status: 'busy' }
export interface RecipeSaveInput {
  why: string
  brokeAt: string
  system: string
  emulatorVersion: string
  emulator?: { emulator: string; core: string | null }
  token?: string
}
export type RecipePreview = { status: 'ok'; token: string; text: string } | { status: 'failed'; reason: string }

export const handheldApi = {
  /** Finds games that may not start. Only reads. Null when the card has gone. */
  checkProblems: (id: string, deep: boolean): Promise<ProblemsCheck | null> => ipcRenderer.invoke('problems:check', id, deep),
  /** Stops a running check. Returns false when none was running. */
  cancelProblems: (): Promise<boolean> => ipcRenderer.invoke('problems:cancel'),
  onProblemsProgress: progressListener('problems:progress'),
  /** Applies one fix the checker offered for the game. The fix is looked up again before anything changes. */
  applyProblemFix: (id: string, gameId: string, fix: GameFix, deep: boolean): Promise<ProblemsFix | null> =>
    ipcRenderer.invoke('problems:fix', id, gameId, fix, deep),
  /** Reads a game twice and says what it finds. Sends no path or checksum back. */
  recipeLook: (id: string, gameId: string): Promise<RecipeLook | null> => ipcRenderer.invoke('recipe:look', id, gameId),
  /** Picks a fix file, checks it against this exact game, and keeps it here under a token. */
  recipeOpen: (id: string, gameId: string): Promise<RecipeOpen | null> => ipcRenderer.invoke('recipe:open', id, gameId),
  /** The systems and emulators the panel offers for this game. */
  recipeOptions: (id: string, gameId: string): Promise<RecipeOptions | null> => ipcRenderer.invoke('recipe:options', id, gameId),
  /** Sets one emulator for this game (also a game the checker offers nothing for). One Undo puts it back. */
  recipeTryEmulator: (id: string, gameId: string, emulator: string, core: string | null): Promise<RecipeEmulatorTry | null> =>
    ipcRenderer.invoke('recipe:try-emulator', id, gameId, emulator, core),
  /** Tries an opened fix's patch as a new copy beside the game. One Undo puts it back. */
  recipeTryPatch: (id: string, gameId: string, token: string): Promise<RecipeTry | Busy | null> =>
    ipcRenderer.invoke('recipe:try-patch', id, gameId, token),
  /** Keeps "yes" or "no" in the card's record. "Not tried yet" is not sent. */
  recipeAnswer: (id: string, gameId: string, answer: 'yes' | 'no' | 'not-tried'): Promise<{ status: string } | null> =>
    ipcRenderer.invoke('recipe:answer', id, gameId, answer),
  /** Builds the fix's exact text for the person to read. Writes nothing. */
  recipePreviewSave: (id: string, gameId: string, input: RecipeSaveInput): Promise<RecipePreview | null> =>
    ipcRenderer.invoke('recipe:preview-save', id, gameId, input),
  /** Asks where to save the shown text, and writes it on this computer. */
  recipeSave: (id: string, token: string): Promise<{ status: string; reason?: string } | null> => ipcRenderer.invoke('recipe:save', id, token),
  /** Puts one change back. Used by the Problems, Last Played and Repairs screens. */
  putBack: (id: string, changeId: string): Promise<UndoOutcome | Busy | null> => ipcRenderer.invoke('repairs:undo', id, changeId),
  /** The games the menu lists as played. Only reads. */
  lastPlayedPlan: (id: string): Promise<LastPlayedPlan | null> => ipcRenderer.invoke('lastplayed:plan', id),
  /** Removes the menu's played history for the chosen games, or for every game not recorded here. */
  cleanLastPlayed: (id: string, gameIds: string[] | 'all-not-recorded', version: string): Promise<GameFixOutcome | Busy | null> =>
    ipcRenderer.invoke('lastplayed:clean', id, gameIds, version),
  /** The name the handheld's Tools menu shows for the handheld app. From the same file the card gets, never typed here. */
  handheldToolName: (): Promise<string> => ipcRenderer.invoke('handheld:tool-name'),
  /** What the helper and settings on the card are like now. */
  readHandheld: (id: string): Promise<HandheldStatus | Busy | null> => ipcRenderer.invoke('handheld:read', id),
  /** The facts file the handheld app wrote for the project (Facts for the project). Only reads the card. */
  readFacts: (id: string): Promise<FactsView | null> => ipcRenderer.invoke('handheld:facts', id),
  /** Whether the handheld has Wi-Fi, as its last start wrote it. Only reads. */
  readWifiCheck: (id: string): Promise<WifiView | null> => ipcRenderer.invoke('handheld:wifi', id),
  /**
   * What the clock question needs to know. Only reads the card. `remembered` is false when the card can't be told apart.
   */
  clockAskGet: (id: string): Promise<{ remembered: boolean; dontAsk: boolean; card: { helperOnCard: boolean; setClock: boolean; timeZone: string | null } } | null> => ipcRenderer.invoke('handheld:clock-ask-get', id),
  /** Turns the clock question off, or back on, for this card on this computer. Never written to the card. */
  clockAskSet: (id: string, dontAsk: boolean): Promise<true | null> => ipcRenderer.invoke('handheld:clock-ask-set', id, dontAsk),
  /** Copies the helper onto the card's Tools folder. */
  installHelper: (id: string, autosave: string | null = null): Promise<HandheldOutcome | Busy | null> =>
    ipcRenderer.invoke('handheld:install', id, autosave),
  autosaveOffer: (id: string): Promise<{ show: boolean } | null> => ipcRenderer.invoke('handheld:autosave-offer', id),
  autosaveDismiss: (id: string): Promise<true | null> => ipcRenderer.invoke('handheld:autosave-dismiss', id),
  /** Asks the helper to remove itself the next time it runs. */
  requestHelperRemoval: (id: string): Promise<HandheldOutcome | Busy | null> => ipcRenderer.invoke('handheld:remove-helper', id),
  /** Saves the settings. `version` is the one from the last read. `choices` are the emulator settings (id to value). */
  saveHandheld: (id: string, settings: HandheldSettings, version: string | null, choices: Record<string, string>, removeCopies: boolean = false, duplicates: ChosenDuplicates | null = null): Promise<HandheldOutcome | Busy | null> =>
    ipcRenderer.invoke('handheld:save', id, settings, version, choices, removeCopies, duplicates),
  /** How many games are marked for children (Kid mode). Only reads. Null when the card isn't there. */
  readKidGames: (id: string): Promise<KidGamesCount | null> => ipcRenderer.invoke('handheld:kid-count', id),
  /** The consoles with games on the card, the list the app saved, and the sort order. Only reads. */
  readConsoleMenu: (id: string): Promise<ConsoleMenuStatus | null> => ipcRenderer.invoke('handheld:consoles-read', id),
  /** Saves the folders to hide and the sort order. `version` is the one from the last read. */
  saveConsoleMenu: (id: string, hidden: string[], sort: SortChoice, version: string | null): Promise<HandheldOutcome | Busy | null> =>
    ipcRenderer.invoke('handheld:consoles-save', id, hidden, sort, version),
  /** The emulator and core per console: what the handheld reported at its last start, and the choice on the card. Only reads. */
  readConsoleCores: (id: string): Promise<ConsoleCoresRead | null> => ipcRenderer.invoke('handheld:cores-read', id),
  /** Saves one emulator and core per console. `version` is the choice file's version from the last read. */
  saveConsoleCores: (id: string, choices: { system: string; emulator: string; core: string }[], version: string | null): Promise<ConsoleCoresSave | Busy | null> =>
    ipcRenderer.invoke('handheld:cores-save', id, choices, version),
  /** The button layouts on the card. Only reads. */
  readButtonLayouts: (id: string): Promise<ButtonLayoutsRead | null> => ipcRenderer.invoke('handheld:layouts-read', id),
  /** Saves every button layout at once. `version` is the file's version from the last read. */
  saveButtonLayouts: (id: string, lines: LayoutLine[], version: string | null): Promise<ButtonLayoutsSave | Busy | null> =>
    ipcRenderer.invoke('handheld:layouts-save', id, lines, version),
  /** Borders on the card, one per console. Only reads. */
  readBorders: (id: string): Promise<BordersRead | null> => ipcRenderer.invoke('handheld:border-read', id),
  /** What the card says for one console's border: its screen and saved shape. Only reads. */
  borderContext: (id: string, core: string): Promise<BorderContext | null> => ipcRenderer.invoke('handheld:border-context', id, core),
  /** Lets the person choose a PNG for one console. Checked against the card's screen and shape; `asked` only when the card gives no screen. */
  pickBorder: (id: string, core: string, asked: BorderScreen | null): Promise<BorderPick | null> => ipcRenderer.invoke('handheld:border-pick', id, core, asked),
  /** Sets the border for a console (checked again here) or turns it off (`png` null). `version` is the list's from the last read. */
  saveBorder: (id: string, core: string, png: Uint8Array | null, version: string | null, asked: BorderScreen | null): Promise<BorderSave | { status: 'failed'; reason: 'refused'; detail: string } | Busy | null> =>
    ipcRenderer.invoke('handheld:border-save', id, core, png, version, asked),
  /** Checks the border already on the card again for the screen shape the card has now. Changes the list only when it passes. */
  recheckBorder: (id: string, core: string, version: string | null, asked: BorderScreen | null): Promise<BorderSave | { status: 'refused'; reason: string } | Busy | null> =>
    ipcRenderer.invoke('handheld:border-recheck', id, core, version, asked),
  /** Lets the person choose a picture. It is cropped and sized here, then copied onto the card. */
  pickPicture: (id: string): Promise<PictureOutcome | null> => ipcRenderer.invoke('handheld:pick-picture', id),
  /** Moves a background picture out of the helper's list. Nothing is deleted. */
  removePicture: (id: string, pictureId: string): Promise<HandheldOutcome | Busy | null> =>
    ipcRenderer.invoke('handheld:remove-picture', id, pictureId),
  /** A background picture from the card, for its thumbnail. Null when it can't be read. */
  pictureImage: (id: string, pictureId: string): Promise<PictureImage | null> => ipcRenderer.invoke('handheld:picture', id, pictureId),
  /** Play times, boards and badges from the card. Only reads. */
  readPlays: (id: string): Promise<PlayReport | null> => ipcRenderer.invoke('plays:read', id),
  lastPlayedByGame: (id: string): Promise<Record<string, number> | null> => ipcRenderer.invoke('plays:lastPlayed', id),
  /** One game to try next. Each call gives a different one while the card has games to offer. */
  suggestPlay: (id: string): Promise<Suggestion | null | Busy> => ipcRenderer.invoke('plays:suggest', id),
  /** Writes badges and suggestions for the handheld to show, when recording is on. Quiet: it does nothing while another job runs. */
  syncPlays: (id: string): Promise<PlaysSync | null> => ipcRenderer.invoke('plays:sync', id),
  /** The next new game to ask about, or none. Answers are kept on this computer, not on the card. */
  playQuestion: (id: string): Promise<PlayQuestion | null> => ipcRenderer.invoke('plays:question', id),
  /** Records an answer for a game the card has played. Returns false when the game is not one of them. */
  answerPlayQuestion: (id: string, game: string, choice: 'keep' | 'close' | 'aside' | 'move'): Promise<boolean> =>
    ipcRenderer.invoke('plays:answer', id, game, choice),
  /** Turns the new-game questions on or off, for every card. */
  setPlayQuestions: (id: string, on: boolean): Promise<boolean> => ipcRenderer.invoke('plays:questions-switch', id, on),
  /** The menu's own start counts and dates from each game list. Only reads. Kept apart from play times. */
  readMenuStats: (id: string): Promise<MenuStats | null> => ipcRenderer.invoke('menustats:read', id),
  /** Saves those counts as a CSV the person picks. The card is only read. */
  saveMenuStats: (id: string): Promise<{ status: string; reason?: string; games?: number } | null> => ipcRenderer.invoke('menustats:save', id),
  /** The repair ledger from the card or this computer, whichever has more. */
  readRepairs: (id: string): Promise<LedgerReadResult | null> => ipcRenderer.invoke('repairs:read', id),
  /** Puts the ledger text on the clipboard. Returns false if that failed. */
  copyRepairs: (id: string): Promise<boolean> => ipcRenderer.invoke('repairs:copy', id),
  /** Opens the copy kept on this computer. */
  openRepairs: (id: string): Promise<void> => ipcRenderer.invoke('repairs:open', id)
}
