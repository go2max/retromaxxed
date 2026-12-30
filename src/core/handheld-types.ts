import type { WifiView } from './wifi-check'
/** Shared by the parts that change how the handheld behaves, and that find and fix games that won't start. */

/** What the helper on the handheld reads from the card at every start. */
export interface HandheldSettings {
  /** 0 to 100, or null to leave the volume alone. */
  startupVolume: number | null
  /**
   * 20 to 100 (percent of the backlight's own maximum), or null to leave the brightness alone. Never lower than 20, so
   * the screen cannot be made unreadable. Optional so that older callers and tests need not set it.
   */
  startupBrightness?: number | null
  /** A zone name such as "Europe/London", or null to leave the handheld's own time zone alone. */
  timeZone: string | null
  backgrounds: 'off' | 'every-start' | 'every-day'
  /** Use the same pictures for the menu's screensaver. */
  screensaver: boolean
  /** Record games that start and drop back to the menu. */
  recordGames: boolean
  /**
   * Set the handheld's clock from this card at each start, to the computer's time at the last save. Only ever forward,
   * and only an estimate: the handheld cannot know how long it was off. Off by default.
   */
  setClock: boolean
  /**
   * Keep a second copy of each save on the card, in the handheld app's own folder, so a save that goes missing can be
   * brought back from the handheld. Off by default. See save-copies.ts.
   */
  saveCopies: boolean
}

/** One preset from RetroArch's shader folders on the handheld. Names only: no path and no content. */
export interface EffectOption {
  /** The preset's path inside the shader folder, such as "crt/crt-geom.glslp". Checked with isEffectName. */
  name: string
  /** The number of passes the preset itself lists. null when the file did not say. */
  passes: number | null
  /** Which RetroArch folders hold it: 64-bit, 32-bit or both. */
  builds: ('64' | '32')[]
}

export interface EffectList {
  /** How many of RetroArch's shader folders (64-bit, 32-bit) the handheld found. 0 means neither folder is there. */
  folders: number
  /** Lightest first: fewest passes, then by name. Unknown pass counts come last. */
  options: EffectOption[]
  /** Names left out because they could not be used (characters, length, or the list was full). */
  skipped: number
}

export interface HandheldStatus {
  /** "waiting": copied to the card, but not yet run on the handheld. "outdated": an older version is there. */
  helper: 'not-installed' | 'waiting' | 'ready' | 'outdated'
  settings: HandheldSettings
  /**
   * The emulator settings chosen on the card: catalogue id to value. Missing ids mean "leave it as it is". The screen
   * effects are in here too, as their preset name (see `effects`).
   */
  choices: Record<string, string>
  /** The screen effects the handheld found, from its last start. null until the handheld has written the list. */
  effects: EffectList | null
  /** Identifies the settings file as it was read. Saving needs the same value. */
  version: string | null
  backgrounds: BackgroundPicture[]
  themes: ThemeBackgrounds[]
  notes: string[]
  /** Whether the handheld has Wi-Fi, as its last start wrote it. See wifi-check.ts. */
  wifi: WifiView
}

export interface BackgroundPicture {
  id: string
  name: string
  size: number
}

export interface ThemeBackgrounds {
  theme: string
  /** How many background pictures of this theme can be swapped. 0 means it can't be used. */
  places: number
}

export type HandheldOutcome =
  | { status: 'done' }
  | { status: 'changed' }
  | {
      status: 'failed'
      reason: 'card-full' | 'card-removed' | 'not-supported' | 'invalid' | 'other' | 'settings-unreadable' | 'all-hidden' | 'games-unreadable' | 'no-kid-games' | 'effect-not-listed'
    }

export type GameProblemKind =
  | 'empty'
  | 'damaged-archive'
  | 'wrong-type'
  | 'wrong-folder'
  | 'missing-tracks'
  | 'missing-bios'
  | 'unreadable'
  /** The handheld recorded that it dropped back to the menu. */
  | 'did-not-start'

export type GameFix =
  | { id: string; kind: 'switch-emulator'; emulator: string; core: string | null; label: string }
  | { id: string; kind: 'fix-track-names'; label: string }
  | { id: string; kind: 'move-to-folder'; folder: string; label: string }
  | { id: string; kind: 'set-aside'; label: string }

export interface GameProblem {
  gameId: string
  kinds: GameProblemKind[]
  /**
   * True only when the file itself shows it is broken: 0 bytes, a damaged archive, a sheet whose file is missing,
   * or a header that says it is not a game. False for "looks odd" and for anything the card failed to read.
   */
  sure: boolean
  /** Plain sentences: what is wrong and how sure we are. */
  details: string[]
  /** From the handheld's record. */
  quickExits: number
  lastQuickExit: number | null
  /** Safest and most likely first. The app can do these. */
  fixes: GameFix[]
  /** Things only the person can do, such as copying the file again. */
  advice: string[]
}

export interface GameCheckReport {
  checked: number
  problems: GameProblem[]
  /** Whether the handheld has been recording. */
  recording: boolean
  notes: string[]
  /**
   * True when the card gave several read errors. The check stopped early and offers no "Set aside" fix,
   * because a failing card can make good games look broken.
   */
  cardFault: boolean
}

export type GameFixOutcome =
  | { status: 'done'; undoId: string | null }
  | { status: 'changed' }
  | { status: 'failed'; reason: 'card-full' | 'card-removed' | 'not-supported' | 'card-file-list' | 'other' }

/** Games the menu lists as played. Cards sold with games on them often carry someone else's history. */
export interface LastPlayedPlan {
  games: { gameId: string; title: string; console: string; lastPlayed: number | null; playCount: number; recordedHere: boolean }[]
  /** Identifies what was read. Cleaning needs the same value. */
  version: string
}

/** One finished play, from rk3326-studio/plays.jsonl on the games partition. */
export interface PlaySession {
  /** Card-relative, such as "snes/Game.sfc". */
  game: string
  /** Seconds since 1970, or null when the handheld's clock was clearly wrong. */
  start: number | null
  seconds: number
  /** "roms" or "roms2" when the game is on the other games folder of the handheld; absent for the home folder. */
  root?: GamesRoot
}

/** The handheld's two games folders. A record names the one a game is on when it is not the home folder. */
export type GamesRoot = 'roms' | 'roms2'

export interface GameStats {
  game: string
  title: string
  console: string
  seconds: number
  sessions: number
  longest: number
  first: number | null
  last: number | null
}

export interface Badge {
  id: string
  title: string
  /** What to do to earn it, in one short sentence. */
  how: string
  earned: boolean
  earnedAt: number | null
  progress: { now: number; goal: number }
}

export interface PlayReport {
  recording: boolean
  totalSeconds: number
  boards: { id: string; title: string; rows: { game: string; title: string; console: string; value: string }[] }[]
  /** Badges for the whole card. */
  badges: Badge[]
  /** Badges for each game. They appear the first time the game is played. */
  games: { stats: GameStats; badges: Badge[] }[]
  /** "trusted": days are shown. "wrong": some record had a clearly wrong time, so no days. "unknown": no timed record. */
  clock: 'trusted' | 'wrong' | 'unknown' | 'handheld'
  /** True when the handheld app is on the card, so its records are being written. */
  appOnCard: boolean
  /** Games on the card with no play line: shown as "not recorded", never as 0 minutes. Titles only, capped. */
  notRecorded: { count: number; reason: string | null; games: { title: string; console: string }[] }
  /** True when a play file couldn't be read. The totals may be short; an empty list then means "couldn't read", not "none". */
  unreadable: boolean
  notes: string[]
}
