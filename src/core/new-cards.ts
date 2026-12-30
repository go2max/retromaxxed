/**
 * "Set up my new cards": the guided steps, as a pure state machine.
 *
 * No file, no drive, no window here. The main process reads the card, checks the copy, runs the writes, and
 * then tells this module what happened. This module decides what the page shows, which one button is there,
 * what may be skipped, and what the person sees after the app was closed.
 *
 * Rules that hold in every state:
 * - A card is judged by its size and layout at the moment it is put in, never by a remembered disk number.
 * - The old card is never accepted as a new one. If we cannot tell, we refuse: "couldn't tell" is not "fine".
 * - ERASE is typed once per card, and that consent lives only in the running app. A card pulled out, a stop,
 *   a declined password and an app restart all ask for ERASE again.
 * - Nothing is written unless a card has been accepted in the same state and ERASE is typed for it.
 */

import { NOT_PERMITTED_TEXT } from './flash/mac-access-words'
import { touchedSentence, type Touched } from './touched'

/**
 * The switch for real writes in this flow (copy, system card, games card, eject). On: the start page leads to the
 * guided steps. Off: the flow runs only as "Try it with practice cards". The main process checks this too, not only the
 * window. Real cards are new in this version and have been tried on few of them: the page says so.
 */
export const NEW_CARDS_WRITES_ENABLED = true

export const NEW_CARD_STEPS = ['old-card', 'system-card', 'games-card', 'into-handheld', 'compare'] as const
export type NewCardStep = (typeof NEW_CARD_STEPS)[number]
/** The steps with a number. The last page, 'compare', is the end: the cards are ready. */
export const NUMBERED_STEPS: readonly NewCardStep[] = NEW_CARD_STEPS.filter((s) => s !== 'compare')

/** Where the person is inside one step. */
export type Phase =
  | 'waiting-for-card' // asks for a card to be put in
  | 'card-refused' // a card was put in and turned away; the reason is shown
  | 'ready' // old card: the card is accepted and there is room; the Copy button is there
  | 'needs-erase' // system or games card: accepted, ERASE not typed yet
  | 'working' // copy, write, fill or eject is running
  | 'stopped' // stopped by the person, or the app was closed while working
  | 'pulled' // the card was taken out while working
  | 'declined' // the computer's password window was closed without a password
  | 'no-room' // the copy folder or the card is too small
  | 'failed' // a write, copy or read-back failed
  | 'eject-failed' // the card is ready but could not be ejected
  | 'done' // this step is finished
  | 'skipped' // an optional step was left out on purpose

/** What the app read from the card put in. Filled in by the main process. */
export interface CardSeen {
  /** The card's size in bytes, from the drive. 0 when unknown. */
  sizeBytes: number
  /** The layout as the app's own scan reads it (see layoutFromScan). 'unknown' when the scan can't tell. */
  layout: 'system' | 'games' | 'empty' | 'unknown'
  /** Is it the old card (same content at the start as the copy)? 'unknown' when that could not be checked. */
  isOldCard: boolean | 'unknown'
  /** Is it the card already accepted as the system card in this run? Only relevant for the games card. */
  isSystemCardOfThisRun: boolean | 'unknown'
  /** True when this is the games card the run formatted (its partitions as printed after the format). Optional: absent means not known. */
  isGamesCardOfThisRun?: boolean | 'unknown'
  /** False when the card could not be read at all. */
  readable: boolean
  /**
   * True only when the main process has matched this card to the one accepted earlier in this run (same size,
   * same start). Lets a stop, a declined password or a failed write go on without a second ERASE on that card.
   */
  isAcceptedCard?: boolean
  /** True when the card has no partition table at all (a blank card). Only changes the words of the "can't tell" refusal. */
  noPartitions?: boolean
}

export interface NewCardsContext {
  /** The smallest card the system image fits on (from data/systems.json for the system being set up). */
  minSystemBytes: number
  /** The smallest games card we accept. */
  minGamesBytes: number
  /** True when the system card is written but its look is not copied yet: the step resumes with the look only. */
  lookPending?: boolean
  /** True when the games card is formatted but its games are not all copied yet: going on fills it, never formats it again. */
  gamesPending?: boolean
}

export interface CopyProgress {
  stage: 'reading' | 'checking' | 'writing' | 'erasing' | 'reading-back' | 'look' | 'ejecting'
  done: number
  total: number
}

export interface NewCardsState {
  step: NewCardStep
  phase: Phase
  /** The card accepted for this step, as seen. Null when none. */
  card: CardSeen | null
  /** ERASE was typed for the accepted card in this run. Never saved to disk. */
  eraseTyped: boolean
  /** The old card copy exists and its record was checked. */
  oldCopyReady: boolean
  /** The system card is written, read back, and ejected. */
  systemDone: boolean
  /** The games card is written, read back, and ejected. */
  gamesDone: boolean
  /** The reason shown on the page, in plain words. Empty when none. */
  reason: string
  progress: CopyProgress | null
  /** Room in bytes, for 'no-room'. */
  roomNeeded: number | null
  roomFree: number | null
}

export type NewCardsEvent =
  | { type: 'card-seen'; card: CardSeen }
  | { type: 'use-copy'; recordOk: boolean; own?: boolean }
  | { type: 'room'; ok: boolean; needed: number; free: number }
  | { type: 'type-erase'; text: string }
  | { type: 'start' }
  | { type: 'progress'; progress: CopyProgress }
  | { type: 'finished'; checked: boolean }
  | { type: 'failed'; reason: 'read-error' | 'write-error' | 'check-mismatch' | 'no-room' | 'not-available' | 'look-missing' | 'source-card' | 'not-permitted' | 'other'; touched: Touched }
  | { type: 'stop'; touched?: Touched }
  | { type: 'card-removed'; touched?: Touched }
  | { type: 'password-declined' }
  | { type: 'eject'; ok: boolean }
  | { type: 'skip' }
  | { type: 'next' }
  | { type: 'app-restarted' }

/** After a stop. A card that was being written may be half done, so the page never says that nothing changed on it. */
const STOPPED: Partial<Record<NewCardStep, string>> = {
  'old-card': 'Stopped. Nothing on the old card was changed.',
  'system-card': "Stopped. This card isn't finished, so don't use it in the handheld yet.",
  'games-card': "Stopped. This card isn't finished yet. What was copied so far stays on it."
}

/**
 * True when the steps were started and are not at their beginning: a copy made, a card written, or a later step reached.
 * The start page offers "Go on with my new cards" and "Start over" only then.
 */
export function startedBefore(s: NewCardsState): boolean {
  return s.step !== 'old-card' || s.oldCopyReady || s.systemDone || s.gamesDone
}

/** What to say while the typed word isn't there yet. The word stays exact, so nobody confirms by accident. Null: nothing to say. */
export function eraseHint(text: string): string | null {
  const typed = text.trim()
  if (typed === '' || typed === 'ERASE' || 'ERASE'.startsWith(typed)) return null
  return typed.toUpperCase() === 'ERASE' ? 'Almost: use capital letters, ERASE.' : 'Type the word ERASE, in capital letters.'
}

export function initialState(): NewCardsState {
  return {
    step: 'old-card',
    phase: 'waiting-for-card',
    card: null,
    eraseTyped: false,
    oldCopyReady: false,
    systemDone: false,
    gamesDone: false,
    reason: '',
    progress: null,
    roomNeeded: null,
    roomFree: null
  }
}

/** Button names. The page and every text that names a button use these, so they can't drift apart. */
export const LABEL = {
  copy: 'Copy the old card',
  use: 'Use a copy I already have',
  chooseAnother: 'Choose another copy',
  write: 'Write this card',
  start: 'Start again',
  goOn: 'Go on',
  stop: 'Stop',
  eject: 'Try eject again',
  tookOut: 'I took it out',
  finish: 'Finish',
  leave: 'Leave for now',
  skip: 'Skip this step'
} as const


/** Plain size, for the page, counted like card packages and macOS do (a "125 GB" card says 125 GB). "7.2 GB", "512 MB". */
export function sizeText(bytes: number): string {
  if (bytes >= 1e9) return `${trimNumber(bytes / 1e9)} GB`
  return `${Math.max(1, Math.round(bytes / 1e6))} MB`
}

function trimNumber(n: number): string {
  return n >= 10 ? String(Math.round(n)) : String(Math.round(n * 10) / 10)
}

/** The refusal for a card whose layout can't be told. A blank card (no partitions) is told what to do; nothing is loosened. */
function unknownCardWhy(card: CardSeen): string {
  const base = "I can't tell what is on this card, so I won't use it as a new card. Nothing was changed on it."
  if (card.noPartitions !== true) return base
  return `${base} This card has no partitions yet. Format it as exFAT with your computer's own tool, then put it in again.`
}

/**
 * Decides whether a card put in is the right card for this step, and says why in plain words.
 * Pure: the caller supplies every fact.
 */
export function judgeCard(step: NewCardStep, card: CardSeen, ctx: NewCardsContext): { ok: true; why: string } | { ok: false; why: string } {
  if (!card.readable) {
    // Not "nothing was changed": a write may have started before the card went unreadable.
    return { ok: false, why: "I couldn't read this card. Take it out and put it in again." }
  }
  if (card.isOldCard === 'unknown') {
    return { ok: false, why: "I couldn't tell whether this is your old card, so I won't use it. Nothing was changed on it." }
  }
  if (card.isOldCard === true && step !== 'old-card') {
    return { ok: false, why: 'This is your old card. Keep it safe and put in a new card.' }
  }
  if (step === 'old-card') {
    if (card.layout === 'empty') return { ok: false, why: 'This card is empty, so it is not your old card. Put in the card from your handheld.' }
    if (card.layout === 'games') return { ok: false, why: 'This card has games but no system. Put in the card your handheld starts from.' }
    if (card.layout === 'unknown') return { ok: true, why: `I see a card of ${sizeText(card.sizeBytes)}. I can't tell what is on it. Go on only if it is the card from your handheld.` }
    return { ok: true, why: `I see a card of ${sizeText(card.sizeBytes)} with a handheld's system on it. I think it is your old card.` }
  }
  if (step === 'system-card') {
    // Our own written card, whose look is still to be copied: it is the card to go on with, not a new one.
    if (ctx.lookPending === true && card.isSystemCardOfThisRun === true && card.layout === 'system') {
      return { ok: true, why: 'This is the system card we wrote. I will finish copying its look.' }
    }
    if (card.layout === 'unknown') return { ok: false, why: unknownCardWhy(card) }
    if (card.layout !== 'empty') return { ok: false, why: 'This card has files on it, so it may be a system card. Put in an empty card for the system.' }
    if (card.sizeBytes < ctx.minSystemBytes) {
      return { ok: false, why: `This card is ${sizeText(card.sizeBytes)}. The system needs at least ${sizeText(ctx.minSystemBytes)}. Put in a bigger card.` }
    }
    return { ok: true, why: `I see a card of ${sizeText(card.sizeBytes)}. I think it is a new card because it is not your old card.` }
  }
  if (step === 'games-card') {
    // The games card we formatted, with games still to copy: it is the card to go on with. It is not formatted again.
    if (ctx.gamesPending === true && card.isGamesCardOfThisRun === true) {
      return { ok: true, why: 'This is the games card we made. I will finish copying its games.' }
    }
    if (card.layout === 'unknown') return { ok: false, why: unknownCardWhy(card) }
    if (card.isSystemCardOfThisRun === 'unknown') {
      return { ok: false, why: "I couldn't tell whether this is the card we just made, so I won't use it. Nothing was changed on it." }
    }
    if (card.isSystemCardOfThisRun === true) {
      return { ok: false, why: 'This is the system card we just made. Put in the second new card for the games.' }
    }
    if (card.layout === 'system') return { ok: false, why: 'This card has a system on it. Put in an empty card, or a card with only games.' }
    if (card.sizeBytes < ctx.minGamesBytes) {
      return { ok: false, why: `This card is ${sizeText(card.sizeBytes)}. The games card needs at least ${sizeText(ctx.minGamesBytes)}. Put in a bigger card.` }
    }
    return { ok: true, why: `I see a card of ${sizeText(card.sizeBytes)}. I think it is the second new card because it is not your old card or the system card.` }
  }
  return { ok: false, why: 'Nothing to check on this step.' }
}

/**
 * The layout the app's own scan gives (src/core/scan.ts, scanCard): empty, games only, or anything with a system.
 * Anything that may hold a system is 'system', so it is never offered as a new card. "Can't tell" is 'unknown'.
 */
export function layoutFromScan(s: { layout: 'system-and-games' | 'system-only' | 'games-only' | 'unknown'; empty: boolean | null | undefined; family: 'arkos-family' | 'emuelec-family' | 'unknown' }): CardSeen['layout'] {
  if (s.layout === 'system-and-games' || s.layout === 'system-only' || s.family !== 'unknown') return 'system'
  if (s.empty === true) return 'empty'
  if (s.layout === 'games-only') return 'games'
  return 'unknown'
}

/** The copy folder or the card has room for what is needed. */
export function hasRoom(needed: number, free: number): boolean {
  return free >= needed
}

/**
 * The state after an event. Events that do not fit the current state change nothing: the same state comes back,
 * with the reason set where the person should see it.
 */
export function nextState(state: NewCardsState, event: NewCardsEvent, ctx: NewCardsContext): NewCardsState {
  const s: NewCardsState = { ...state }

  // Actions that stop everything on the card: the consent and the card are forgotten.
  if (event.type === 'card-removed') {
    if (s.phase === 'working') return { ...s, phase: 'pulled', eraseTyped: false, card: null, progress: null, reason: `The card was taken out while it was working. ${touchedSentence(event.touched ?? 'unknown')} Put the same card back in, then press the button on this page.` }
    return { ...s, phase: s.oldCopyReady && s.step === 'old-card' ? s.phase : 'waiting-for-card', card: null, eraseTyped: false, progress: null, reason: '' }
  }
  if (event.type === 'app-restarted') {
    // The app stopped while the step was running: nothing can be trusted, so the card is checked again.
    const wasRunning = s.phase === 'working'
    return {
      ...s,
      phase: wasRunning ? 'stopped' : s.phase === 'ready' || s.phase === 'needs-erase' || s.phase === 'card-refused' ? 'waiting-for-card' : s.phase,
      card: null,
      eraseTyped: false,
      progress: null,
      // A card's "I see a card" reason goes with the card: nothing is chosen after a restart.
      reason: wasRunning ? 'The app was closed while it was working. Nothing from before is trusted, so the card is checked again. Press the button on this page.' : s.phase === 'ready' || s.phase === 'needs-erase' || s.phase === 'card-refused' ? '' : s.reason
    }
  }

  if (event.type === 'card-seen') {
    if (s.step === 'into-handheld' || s.step === 'compare') return s
    if (s.phase === 'working') return s
    if (s.phase === 'done' || s.phase === 'skipped') return s
    // A card taken out while it worked keeps the words of how far it was written, until it is put back and read.
    if (s.phase === 'pulled' && !event.card.readable) return s
    const judged = judgeCard(s.step, event.card, ctx)
    if (!judged.ok) return { ...s, phase: 'card-refused', card: null, eraseTyped: false, reason: judged.why }
    const sameCardAgain = event.card.isAcceptedCard === true && s.card !== null && s.eraseTyped
    if (sameCardAgain && (s.phase === 'stopped' || s.phase === 'declined' || s.phase === 'failed' || s.phase === 'needs-erase' || s.phase === 'eject-failed')) {
      return { ...s, card: event.card, reason: judged.why }
    }
    if (s.step === 'old-card' || (s.step === 'system-card' && ctx.lookPending === true && event.card.isSystemCardOfThisRun === true) || (s.step === 'games-card' && ctx.gamesPending === true && event.card.isGamesCardOfThisRun === true)) {
      return { ...s, phase: 'ready', card: event.card, eraseTyped: false, reason: judged.why, progress: null }
    }
    return { ...s, phase: 'needs-erase', card: event.card, eraseTyped: false, reason: judged.why, progress: null }
  }

  if (event.type === 'use-copy') {
    if (s.step !== 'old-card' || (s.phase !== 'waiting-for-card' && s.phase !== 'card-refused')) return s
    if (!event.recordOk) return { ...s, reason: "This copy doesn't have a record that matches it. Choose another copy, or copy the old card again." }
    // A copy the person had was never made by this app, so nothing says it was checked against its card.
    const reason = event.own === true
      ? "Your copy of the old card is ready. I can't tell whether this copy was checked against its card."
      : 'Your copy of the old card is ready. Its record was checked.'
    return { ...s, phase: 'done', oldCopyReady: true, card: null, reason }
  }

  if (event.type === 'room') {
    if (s.phase !== 'ready' && s.phase !== 'no-room') return s
    // The room is kept with the state, so the page can say it before the copy starts.
    if (event.ok) {
      // Out of room before and enough now (another place chosen): the page says so instead of the old reason.
      const reason = s.phase === 'no-room' ? 'The backup place has room for the copy now.' : s.reason
      return { ...s, phase: 'ready', roomNeeded: event.needed, roomFree: event.free, reason }
    }
    const missing = Math.max(0, event.needed - event.free)
    return {
      ...s,
      phase: 'no-room',
      roomNeeded: event.needed,
      roomFree: event.free,
      reason: `There is not enough room in the backup place for the copy. It needs ${sizeText(event.needed)}, ${sizeText(event.free)} is free, so ${sizeText(missing)} more is needed. Choose another place, or make room, then check again.`
    }
  }

  if (event.type === 'type-erase') {
    if (s.phase !== 'needs-erase') return s
    if (event.text.trim() !== 'ERASE') return { ...s, reason: 'Type ERASE in capitals to confirm. Everything on this card will be removed.' }
    return { ...s, eraseTyped: true, reason: s.reason }
  }

  if (event.type === 'start') {
    if (!s.card) return s
    if (s.step === 'old-card') {
      if (s.phase === 'ready' || s.phase === 'stopped' || s.phase === 'failed' || s.phase === 'no-room') {
        return { ...s, phase: 'working', progress: { stage: 'reading', done: 0, total: 0 }, reason: '' }
      }
      return s
    }
    if (s.step !== 'system-card' && s.step !== 'games-card') return s
    if (s.step === 'system-card' && ctx.lookPending === true && s.card.isSystemCardOfThisRun === true) {
      if (s.phase === 'ready' || s.phase === 'stopped' || s.phase === 'failed') return { ...s, phase: 'working', progress: { stage: 'look', done: 0, total: 0 }, reason: '' }
      return s
    }
    if (s.step === 'games-card' && ctx.gamesPending === true && s.card.isGamesCardOfThisRun === true) {
      if (s.phase === 'ready' || s.phase === 'stopped' || s.phase === 'failed') return { ...s, phase: 'working', progress: { stage: 'writing', done: 0, total: 0 }, reason: '' }
      return s
    }
    if (s.phase === 'eject-failed') return { ...s, phase: 'working', progress: { stage: 'ejecting', done: 0, total: 0 }, reason: 'Ejecting the card.' }
    const canWrite = s.phase === 'needs-erase' || s.phase === 'declined' || s.phase === 'stopped' || s.phase === 'failed'
    if (!canWrite) return s
    if (!s.eraseTyped) return { ...s, phase: 'needs-erase', reason: 'Type ERASE once to confirm. Then the card is written without more questions.' }
    return { ...s, phase: 'working', progress: { stage: 'erasing', done: 0, total: 0 }, reason: '' }
  }

  if (event.type === 'progress') {
    if (s.phase !== 'working') return s
    return { ...s, progress: event.progress }
  }

  if (event.type === 'finished') {
    if (s.phase !== 'working') return s
    if (!event.checked) return { ...s, phase: 'failed', progress: null, reason: 'The card did not match when it was read back. Nothing is used from it. Start again.' }
    if (s.step === 'old-card') return { ...s, phase: 'done', oldCopyReady: true, progress: null, card: null, reason: 'Your copy of the old card is made and checked. The old card is not changed.' }
    // A written card is ejected before the step is finished: ejecting is the next event.
    return { ...s, phase: 'working', progress: { stage: 'ejecting', done: 0, total: 0 }, reason: 'Ejecting the card.' }
  }

  if (event.type === 'failed') {
    if (s.phase !== 'working') return s
    if (event.reason === 'no-room') return { ...s, phase: 'no-room', progress: null, reason: 'The card or the folder ran out of room. Nothing else was touched.' }
    const why = {
      'read-error': "I couldn't read the card all the way through. Nothing is used from it.",
      'write-error': 'The card could not be written.',
      'check-mismatch': 'The card did not match when it was read back.',
      'not-available': 'Writing is switched off in this version of the app.',
      'source-card': 'This is your old card, so it is not written to. Put in a new card.',
      'not-permitted': NOT_PERMITTED_TEXT,
      'look-missing': "The look of the menu didn't copy completely: the themes are missing on the new card. It is not called ready.",
      other: 'Something went wrong.'
    }[event.reason]
    // The Mac's permission text already says that nothing was written: it is shown as it is (the helper never changes the card for it).
    if (event.reason === 'not-permitted') return { ...s, phase: 'failed', progress: null, reason: why }
    return { ...s, phase: 'failed', progress: null, reason: `${why} ${touchedSentence(event.touched)}` }
  }

  if (event.type === 'stop') {
    if (s.phase !== 'working') return s
    if (event.touched) return { ...s, phase: 'stopped', progress: null, eraseTyped: s.eraseTyped, reason: `Stopped. ${touchedSentence(event.touched)}` }
    return { ...s, phase: 'stopped', progress: null, eraseTyped: s.eraseTyped, reason: STOPPED[s.step] ?? 'Stopped.' }
  }

  if (event.type === 'password-declined') {
    if (s.phase !== 'working') return s
    return { ...s, phase: 'declined', progress: null, reason: `No password was given, so nothing was written. Press "${LABEL.goOn}" to try again.` }
  }

  if (event.type === 'eject') {
    if (s.phase !== 'working' || s.progress?.stage !== 'ejecting') return s
    if (!event.ok) {
      // Written and read back, so the card is done. A computer that won't let go of it (Spotlight can take many minutes)
      // must not keep the person on this step.
      const done = s.step === 'system-card' ? { systemDone: true } : s.step === 'games-card' ? { gamesDone: true } : {}
      return { ...s, ...done, phase: 'eject-failed', progress: null, reason: 'The card is ready, but this computer is still using it, so it could not be ejected.' }
    }
    if (s.step === 'system-card') return { ...s, phase: 'done', systemDone: true, card: null, eraseTyped: false, progress: null, reason: 'The system card is ready and ejected.' }
    if (s.step === 'games-card') return { ...s, phase: 'done', gamesDone: true, card: null, eraseTyped: false, progress: null, reason: 'The games card is ready and ejected.' }
    return s
  }

  if (event.type === 'skip') {
    if (s.step !== 'into-handheld' && s.step !== 'compare') return s
    return { ...s, phase: 'skipped', reason: '' }
  }

  if (event.type === 'next') {
    // The handheld and compare steps have nothing to finish: "Go on" always moves them on.
    const informational = s.step === 'into-handheld' || s.step === 'compare'
    if (!informational && s.phase !== 'done' && s.phase !== 'skipped' && s.phase !== 'eject-failed') return s
    const index = NEW_CARD_STEPS.indexOf(s.step)
    const step = NEW_CARD_STEPS[index + 1]
    if (!step) return s
    return { ...initialState(), step, phase: 'waiting-for-card', oldCopyReady: s.oldCopyReady, systemDone: s.systemDone, gamesDone: s.gamesDone }
  }

  return s
}

export interface PageView {
  step: NewCardStep
  /** 1..5 for the short line of steps. */
  stepNumber: number
  title: string
  /** Lines to show, in order. Any button named in them is written with the same words as its button (see LABEL). */
  lines: string[]
  /** How long the step takes, and whether the person can walk away. Null when the step is over or has no timing. */
  timing: string | null
  /** The one main (green) button, or null when there is nothing to press. */
  button: { id: 'copy' | 'erase' | 'start' | 'stop' | 'next' | 'eject-again' | 'use-copy' | 'skip'; label: string; enabled: boolean } | null
  /** A quiet side route, shown as a link beside the main button. Null when none. */
  side: { id: 'use-copy' | 'choose-copy' | 'next'; label: string } | null
  /** A second quiet route, shown after side: "Choose another copy" beside "Use the copy from <date>". Absent or null when none. */
  extraSide?: { id: 'choose-copy'; label: string } | null
  /** True when the card put in was turned away: the page shows the reason beside the card that was tried. */
  refused: boolean
  /** The reason in plain words. Empty when none. */
  reason: string
  /** True when the reason is the macOS removable-volume one: the page shows the button that opens System Settings. */
  macSettings: boolean
  /** Shown only when the person chose "Let me decide": the technical steps of this part. */
  details: string[]
  /** Shown when the person may leave this step and come back later. */
  canSkip: boolean
  /** What happens if the app was closed now. Names no button. */
  afterClosed: string
  /** The two slots, as text. Only on the step that puts the cards into the handheld. */
  slots: string[]
  /** "You can leave this alone now": true only while the app works unattended on this step. */
  canLeaveAlone: boolean
  /** True while the page waits for a card to be put in and chosen. */
  needsCard: boolean
}

const TITLES: Record<NewCardStep, string> = {
  'old-card': 'Keep the old card safe',
  'system-card': 'The system card',
  'games-card': 'The games card',
  'into-handheld': 'Into the handheld',
  compare: 'Your cards are ready'
}

/** Measured on one Mac with the owner's cards. "Roughly": the time depends on the card and the computer. */
const TIMING = {
  'old-card': 'About 40 minutes for a 58 GB card, measured on one Mac. You can walk away while it runs.',
  system: 'About 5 minutes. You can walk away while it runs.'
} as const

/** Measured rate for the games copy on one Mac: 39 GB in about 25 minutes. Used with the card's own size. */
const GAMES_BYTES_PER_SECOND = 39e9 / (25 * 60)

/** The games step's time from this job's size. Without a size, no old number is shown: only that it depends on the card. */
export function gamesTiming(bytes: number | null): string {
  if (bytes === null || bytes <= 0) return 'The time depends on the size of the card. You can walk away while it runs.'
  const seconds = bytes / GAMES_BYTES_PER_SECOND
  if (seconds < 60) return 'A few seconds. You can walk away while it runs.'
  return `About ${Math.round(seconds / 60)} minutes for a ${sizeText(bytes)} card, measured on one Mac. You can walk away while it runs.`
}

/** The page for the state. Plain words only. Every quoted name is a button on this page (test/new-cards-page.test.ts). */
export function pageFor(state: NewCardsState, savedCopyMadeOn: string | null = null): PageView {
  const stepNumber = NEW_CARD_STEPS.indexOf(state.step) + 1
  const cardStep = state.step === 'old-card' || state.step === 'system-card' || state.step === 'games-card'
  // A step that was stopped, or whose card was taken out, has no card after the app was closed: the list is shown again,
  // so the card can be put back in and chosen. Without it the page would have no way on.
  const noCardYet = state.card === null && (state.phase === 'stopped' || state.phase === 'pulled' || state.phase === 'declined' || state.phase === 'failed')
  const needsCard = cardStep && (state.phase === 'waiting-for-card' || state.phase === 'card-refused' || noCardYet)
  // The Mac's removable-volume setting button shows only with the permission text on a failed step (mac-access-words.ts).
  const macSettings = state.phase === 'failed' && state.reason.startsWith(NOT_PERMITTED_TEXT)
  const base = { step: state.step, stepNumber, title: TITLES[state.step], reason: state.reason, macSettings }
  const afterClosed = afterClosedText(state)
  const refused = state.phase === 'card-refused'

  if (state.step === 'old-card') {
    return {
      ...base,
      lines: oldCardLines(state),
      timing: state.phase === 'done' ? null : TIMING['old-card'],
      button: oldCardButton(state),
      slots: slotsFor(state),
      // The copy this page made before comes first, when there is one; any other copy is chosen with the file dialog.
      side: state.phase === 'waiting-for-card'
        ? savedCopyMadeOn ? { id: 'use-copy', label: `Use the copy from ${savedCopyMadeOn}` } : { id: 'choose-copy', label: LABEL.use }
        : null,
      extraSide: state.phase === 'waiting-for-card' && savedCopyMadeOn ? { id: 'choose-copy', label: LABEL.chooseAnother } : null,
      refused,
      details: state.phase === 'done' ? [] : [
        'Reads the whole card into one copy file on this computer.',
        'Reads the card again to check the copy. The old card is only read, never changed.'
      ],
      canSkip: false,
      afterClosed,
      needsCard,
      canLeaveAlone: state.phase === 'working'
    }
  }
  if (state.step === 'system-card' || state.step === 'games-card') {
    return {
      ...base,
      lines: cardLines(state),
      timing: state.phase === 'done' ? null : state.step === 'system-card' ? TIMING.system : gamesTiming(state.card?.sizeBytes ?? null),
      button: cardButton(state),
      slots: slotsFor(state),
      side: state.phase === 'eject-failed' ? { id: 'next', label: LABEL.tookOut } : null,
      refused,
      details: cardDetails(state),
      canSkip: false,
      afterClosed,
      needsCard,
      canLeaveAlone: state.phase === 'working' && state.progress?.stage !== 'ejecting'
    }
  }
  if (state.step === 'into-handheld') {
    return {
      ...base,
      lines: [
        'Put the system card in the slot called TF1, and the games card in the slot called TF2.',
        'Then on the handheld, not on this computer: Options, Advanced, then Switch to SD2 for Roms.'
      ],
      timing: null,
      button: { id: 'next', label: LABEL.goOn, enabled: true },
      side: null,
      refused: false,
      details: [],
      slots: slotsFor(state),
      canSkip: true,
      afterClosed: 'Nothing is lost if the app is closed here.',
      needsCard: false,
      canLeaveAlone: false
    }
  }
  return {
    ...base,
    lines: [
      'Start the handheld with the new cards and try a few games and saves.',
      'Until you are sure everything is there, keep the old card and its copy on this computer. Neither was changed.'
    ],
    timing: null,
    button: { id: 'next', label: LABEL.finish, enabled: true },
    slots: [],
    side: null,
    refused: false,
    details: [],
    canSkip: false,
    afterClosed: 'Nothing is lost if the app is closed here.',
    needsCard: false,
    canLeaveAlone: false
  }
}

/**
 * The two slots, as text. A slot is named only once it means something: after the system card is written (TF1), and
 * after the games card (TF2). On the handheld step both are named, ready or not yet.
 */
function slotsFor(state: NewCardsState): string[] {
  if (state.step === 'into-handheld') {
    return [`The first slot (TF1): the system card, ${state.systemDone ? 'ready' : 'not made yet'}.`, `The second slot (TF2): the games card, ${state.gamesDone ? 'ready' : 'not made yet'}.`]
  }
  const out: string[] = []
  if (state.systemDone) out.push('The first slot (TF1): the system card, ready.')
  if (state.gamesDone) out.push('The second slot (TF2): the games card, ready.')
  return out
}

function oldCardLines(state: NewCardsState): string[] {
  switch (state.phase) {
    case 'waiting-for-card':
      return ['Put in your old card. The app makes one copy of the whole card, then checks the copy. The old card is not changed.', ...reasonLine(state)]
    case 'card-refused':
      return [state.reason, 'Choose your old card in the list below.']
    case 'ready':
      return [state.reason, `Press "${LABEL.copy}". Keep the old card in the reader until it is done.`]
    case 'no-room':
      return [state.reason, `Make room on this computer, then press "${LABEL.copy}".`]
    case 'working':
      return ['Keep the old card in the reader. Do not take it out.']
    case 'stopped':
    case 'pulled':
    case 'failed':
      return [state.reason, `Press "${LABEL.start}". The copy starts from the beginning.`]
    case 'done':
      return [state.reason, `Press "${LABEL.goOn}" for the next step.`]
    default:
      return [state.reason]
  }
}

function cardLines(state: NewCardsState): string[] {
  const second = state.step === 'games-card'
  const label = second ? 'games card' : 'system card'
  switch (state.phase) {
    case 'waiting-for-card': {
      const lines = [second ? 'Put in your second new card. Everything on it will be removed.' : 'Put in your first new card. Everything on it will be removed.']
      if (second && state.systemDone) {
        lines.unshift('The system card is ready. It has everything your handheld needs to start and look right.')
      }
      return [...lines, ...reasonLine(state)]
    }
    case 'card-refused':
      return [state.reason, 'Choose the card in the list below.']
    case 'needs-erase':
      return [state.reason || `I see the ${label}.`, `Type ERASE below, then press "${LABEL.write}". Your computer may ask for its password once; it goes to your computer, not to this app. After that you can walk away.`]
    case 'working':
      if (state.progress?.stage === 'look') return ['Copying the look of the menu, so the handheld starts and looks right.']
      if (state.progress?.stage === 'ejecting') return ['Ejecting the card. Wait until the light on the reader stops.']
      return ['Keep the card in the reader. Do not take it out.']
    case 'stopped':
    case 'pulled':
    case 'declined':
    case 'failed':
      return [state.reason, `Press "${LABEL.goOn}". The card is checked again first.`]
    case 'no-room':
      return [state.reason]
    case 'eject-failed':
      return [state.reason, `Wait a moment, then press "${LABEL.eject}". Or eject it on your computer, take it out, and press "${LABEL.tookOut}".`]
    case 'done':
      return [state.reason, second ? `Press "${LABEL.goOn}" for the next step.` : `Press "${LABEL.goOn}" for the games card.`]
    default:
      return [state.reason]
  }
}

/** The "how it works" lines for "Let me decide". Plain, and only what the step really does. */
function cardDetails(state: NewCardsState): string[] {
  if (state.phase === 'done') return []
  if (state.step === 'system-card') {
    return [
      'Writes the system part of your copy to the card.',
      'Makes the last partition fill the rest of the card, so the games have room.',
      'Reads everything back and compares it with the copy, then ejects the card.'
    ]
  }
  return [
    'Makes the card ready, copies the saves first, then the games.',
    'Reads everything back and compares it with the source. A game known to be damaged is left out.',
    'Then ejects the card.'
  ]
}

function reasonLine(state: NewCardsState): string[] {
  return state.reason ? [state.reason] : []
}

function oldCardButton(state: NewCardsState): PageView['button'] {
  switch (state.phase) {
    case 'waiting-for-card':
      // The main button is there from the start, but it copies only the card chosen in the list.
      return { id: 'copy', label: LABEL.copy, enabled: false }
    case 'card-refused':
      return { id: 'copy', label: LABEL.copy, enabled: false }
    case 'ready':
    case 'no-room':
      return { id: 'copy', label: LABEL.copy, enabled: true }
    case 'working':
      return { id: 'stop', label: LABEL.stop, enabled: true }
    case 'stopped':
    case 'pulled':
    case 'failed':
      // Start again needs the card: after the app was closed there is none until one is chosen from the list.
      return { id: 'start', label: LABEL.start, enabled: state.card !== null }
    case 'done':
      return { id: 'next', label: LABEL.goOn, enabled: true }
    default:
      return null
  }
}

function cardButton(state: NewCardsState): PageView['button'] {
  switch (state.phase) {
    case 'needs-erase':
      return { id: 'erase', label: LABEL.write, enabled: true }
    case 'working':
      return state.progress?.stage === 'ejecting' ? null : { id: 'stop', label: LABEL.stop, enabled: true }
    case 'stopped':
    case 'pulled':
    case 'declined':
    case 'failed':
      // Go on needs the card: after the app was closed there is none until one is chosen from the list.
      return { id: 'start', label: LABEL.goOn, enabled: state.card !== null }
    case 'eject-failed':
      return { id: 'eject-again', label: LABEL.eject, enabled: true }
    case 'done':
      return { id: 'next', label: LABEL.goOn, enabled: true }
    // A system card whose look, or a games card whose games, go on: ready to go on, so the button must be there.
    case 'ready':
      return state.step === 'system-card' || state.step === 'games-card' ? { id: 'start', label: LABEL.goOn, enabled: state.card !== null } : null
    default:
      return null
  }
}

function afterClosedText(state: NewCardsState): string {
  if (state.step === 'into-handheld' || state.step === 'compare') return 'Nothing is lost if the app is closed here.'
  if (state.phase === 'done') return 'This step is saved. Open the app any time, and it carries on from here.'
  if (state.phase === 'working') return 'If the app is closed now, open it again. The card is checked again before anything else happens.'
  return 'This step is saved. Open the app any time, and the card is checked again first.'
}

/** Text for the step line at the top of the page: "1 of 5 · The system card". */
export function stepLine(state: NewCardsState): string {
  const n = NEW_CARD_STEPS.indexOf(state.step) + 1
  return `${n} of ${NEW_CARD_STEPS.length} · ${TITLES[state.step]}`
}

/**
 * The made-up cards of the practice run. Files in the app's temporary folder, never a drive. The sizes are small so
 * that a practice run takes seconds. The ids are shared by the window and the main process.
 */
export const PRACTICE_CARDS = [
  { id: 'practice-old', name: 'Practice old card', bytes: 8 * 1024 * 1024 },
  { id: 'practice-new', name: 'Practice new card', bytes: 12 * 1024 * 1024 },
  { id: 'practice-second', name: 'Practice second card', bytes: 12 * 1024 * 1024 },
  { id: 'practice-small', name: 'Practice small card', bytes: 1024 * 1024 }
] as const
