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

/**
 * The switch for real writes in this flow (copy, system card, games card, eject). Off: the start page shows the flow
 * only as "Try it with practice cards". The main process checks this too, not only the window.
 */
export const NEW_CARDS_WRITES_ENABLED = false

export const NEW_CARD_STEPS = ['old-card', 'system-card', 'games-card', 'into-handheld', 'compare'] as const
export type NewCardStep = (typeof NEW_CARD_STEPS)[number]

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
  | { type: 'use-copy'; recordOk: boolean }
  | { type: 'room'; ok: boolean; needed: number; free: number }
  | { type: 'type-erase'; text: string }
  | { type: 'start' }
  | { type: 'progress'; progress: CopyProgress }
  | { type: 'finished'; checked: boolean }
  | { type: 'failed'; reason: 'read-error' | 'write-error' | 'check-mismatch' | 'no-room' | 'not-available' | 'look-missing' | 'source-card' | 'other' }
  | { type: 'stop' }
  | { type: 'card-removed' }
  | { type: 'password-declined' }
  | { type: 'eject'; ok: boolean }
  | { type: 'skip' }
  | { type: 'next' }
  | { type: 'app-restarted' }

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

const MB = 1024 * 1024
const GB = 1024 * MB

/** Plain size, for the page. "128 GB", "7.2 GB", "512 MB". */
export function sizeText(bytes: number): string {
  if (bytes >= GB) return `${trimNumber(bytes / GB)} GB`
  return `${Math.max(1, Math.round(bytes / MB))} MB`
}

function trimNumber(n: number): string {
  return n >= 10 ? String(Math.round(n)) : String(Math.round(n * 10) / 10)
}

/**
 * Decides whether a card put in is the right card for this step, and says why in plain words.
 * Pure: the caller supplies every fact.
 */
export function judgeCard(step: NewCardStep, card: CardSeen, ctx: NewCardsContext): { ok: true; why: string } | { ok: false; why: string } {
  if (!card.readable) {
    return { ok: false, why: "I couldn't read this card. Nothing was changed on it. Take it out and put it in again." }
  }
  if (card.isOldCard === 'unknown') {
    return { ok: false, why: "I couldn't tell whether this is your old card, so I won't use it. Nothing was changed on it." }
  }
  if (card.isOldCard === true && step !== 'old-card') {
    return { ok: false, why: 'This is your old card. Keep it safe and put in a new card.' }
  }
  if (step === 'old-card') {
    return { ok: true, why: `I see a card of ${sizeText(card.sizeBytes)}. I think it is your old card because it has our layout.` }
  }
  if (step === 'system-card') {
    // Our own written card, whose look is still to be copied: it is the card to go on with, not a new one.
    if (ctx.lookPending === true && card.isSystemCardOfThisRun === true && card.layout === 'system') {
      return { ok: true, why: 'This is the system card we wrote. I will finish copying its look.' }
    }
    if (card.layout === 'unknown') return { ok: false, why: "I can't tell what is on this card, so I won't use it as a new card. Nothing was changed on it." }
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
    if (card.layout === 'unknown') return { ok: false, why: "I can't tell what is on this card, so I won't use it as a new card. Nothing was changed on it." }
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

const SLOT_TEXT = {
  system: 'TF1 (the system card)',
  games: 'TF2 (the games card)'
} as const

/**
 * The state after an event. Events that do not fit the current state change nothing: the same state comes back,
 * with the reason set where the person should see it.
 */
export function nextState(state: NewCardsState, event: NewCardsEvent, ctx: NewCardsContext): NewCardsState {
  const s: NewCardsState = { ...state }

  // Actions that stop everything on the card: the consent and the card are forgotten.
  if (event.type === 'card-removed') {
    if (s.phase === 'working') return { ...s, phase: 'pulled', eraseTyped: false, card: null, progress: null, reason: 'The card was taken out while it was working. Nothing else was touched. Put the same card back in and press Start again.' }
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
      reason: wasRunning ? 'The app was closed while it was working. Put the card in and press Go on. The card is checked again first.' : s.reason
    }
  }

  if (event.type === 'card-seen') {
    if (s.step === 'into-handheld' || s.step === 'compare') return s
    if (s.phase === 'working') return s
    if (s.phase === 'done' || s.phase === 'skipped') return s
    const judged = judgeCard(s.step, event.card, ctx)
    if (!judged.ok) return { ...s, phase: 'card-refused', card: null, eraseTyped: false, reason: judged.why }
    const sameCardAgain = event.card.isAcceptedCard === true && s.card !== null && s.eraseTyped
    if (sameCardAgain && (s.phase === 'stopped' || s.phase === 'declined' || s.phase === 'failed' || s.phase === 'needs-erase' || s.phase === 'eject-failed')) {
      return { ...s, card: event.card, reason: judged.why }
    }
    if (s.step === 'old-card' || (s.step === 'system-card' && ctx.lookPending === true) || (s.step === 'games-card' && ctx.gamesPending === true && event.card.isGamesCardOfThisRun === true)) {
      return { ...s, phase: 'ready', card: event.card, eraseTyped: false, reason: judged.why, progress: null }
    }
    return { ...s, phase: 'needs-erase', card: event.card, eraseTyped: false, reason: judged.why, progress: null }
  }

  if (event.type === 'use-copy') {
    if (s.step !== 'old-card' || (s.phase !== 'waiting-for-card' && s.phase !== 'card-refused')) return s
    if (!event.recordOk) return { ...s, reason: "This copy doesn't have a record that matches it. Choose another copy, or copy the old card again." }
    return { ...s, phase: 'done', oldCopyReady: true, card: null, reason: 'Your copy of the old card is ready. Its record was checked.' }
  }

  if (event.type === 'room') {
    if (s.phase !== 'ready' && s.phase !== 'no-room') return s
    if (event.ok) return { ...s, phase: 'ready', roomNeeded: null, roomFree: null, reason: s.reason }
    return {
      ...s,
      phase: 'no-room',
      roomNeeded: event.needed,
      roomFree: event.free,
      reason: `There is not enough room. It needs ${sizeText(event.needed)} and ${sizeText(event.free)} is free. Choose a folder or drive with more room.`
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
      if (s.phase === 'ready' || s.phase === 'stopped' || s.phase === 'failed') {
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
      'read-error': "I couldn't read the card all the way through. Nothing is used from it. Start again.",
      'write-error': 'The card could not be written. Start again with the same card.',
      'check-mismatch': 'The card did not match when it was read back. Start again.',
      'not-available': 'Writing is switched off in this version of the app, so nothing was written. Nothing on the card was changed.',
      'source-card': 'This is your old card, so nothing was written to it. Put in a new card. Nothing on the card was changed.',
      'look-missing': "The look of the menu didn't copy completely: the themes are missing on the new card. It is not called ready. Start again with the same card.",
      other: 'Something went wrong. The card is not used. Start again.'
    }[event.reason]
    return { ...s, phase: 'failed', progress: null, reason: why }
  }

  if (event.type === 'stop') {
    if (s.phase !== 'working') return s
    return { ...s, phase: 'stopped', progress: null, eraseTyped: s.eraseTyped, reason: 'Stopped. Nothing on the card was changed.' }
  }

  if (event.type === 'password-declined') {
    if (s.phase !== 'working') return s
    return { ...s, phase: 'declined', progress: null, reason: 'No password was given, so nothing was written. Press Go on to try again.' }
  }

  if (event.type === 'eject') {
    if (s.phase !== 'working' || s.progress?.stage !== 'ejecting') return s
    if (!event.ok) return { ...s, phase: 'eject-failed', progress: null, reason: 'The card is ready, but it could not be ejected. Wait until the light on the reader stops, then take it out yourself.' }
    if (s.step === 'system-card') return { ...s, phase: 'done', systemDone: true, card: null, eraseTyped: false, progress: null, reason: 'The system card is ready and ejected.' }
    if (s.step === 'games-card') return { ...s, phase: 'done', gamesDone: true, card: null, eraseTyped: false, progress: null, reason: 'The games card is ready and ejected.' }
    return s
  }

  if (event.type === 'skip') {
    if (s.step !== 'into-handheld' && s.step !== 'compare') return s
    return { ...s, phase: 'skipped', reason: '' }
  }

  if (event.type === 'next') {
    if (s.phase !== 'done' && s.phase !== 'skipped') return s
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
  /** Lines to show, in order. */
  lines: string[]
  /** The one main button, or null when there is nothing to press. */
  button: { id: 'copy' | 'erase' | 'start' | 'stop' | 'next' | 'eject-again' | 'use-copy' | 'choose-folder' | 'skip'; label: string; enabled: boolean } | null
  /** Shown when the person may leave this step and come back later. */
  canSkip: boolean
  /** What happens if the app was closed now. */
  afterClosed: string
  /** The two slots, as text. */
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
  compare: 'Old and new compared'
}

/** The page for the state. Plain words only. */
export function pageFor(state: NewCardsState): PageView {
  const stepNumber = NEW_CARD_STEPS.indexOf(state.step) + 1
  const needsCard = (state.step === 'old-card' || state.step === 'system-card' || state.step === 'games-card') && (state.phase === 'waiting-for-card' || state.phase === 'card-refused')
  const slots = slotsFor(state)
  const base = { step: state.step, stepNumber, title: TITLES[state.step], slots }
  const afterClosed = afterClosedText(state)

  if (state.step === 'old-card') {
    return {
      ...base,
      lines: oldCardLines(state),
      button: oldCardButton(state),
      canSkip: false,
      afterClosed,
      needsCard,
      canLeaveAlone: state.phase === 'working'
    }
  }
  if (state.step === 'system-card' || state.step === 'games-card') {
    const lines = cardLines(state)
    return {
      ...base,
      lines,
      button: cardButton(state),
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
        'Put the system card in TF1, the first slot.',
        'Put the games card in TF2, the second slot.',
        'On the handheld: Options, Advanced, Switch to SD2 for Roms.'
      ],
      button: { id: 'next', label: 'Go on', enabled: true },
      canSkip: true,
      afterClosed: 'Nothing to do here. Press Go on when the cards are in the handheld.',
      needsCard,
      canLeaveAlone: false
    }
  }
  return {
    ...base,
    lines: ['Two quick speed checks, one for each card, then one simple comparison.'],
    button: { id: 'next', label: 'Finish', enabled: true },
    canSkip: true,
    afterClosed: 'Nothing to do here.',
    needsCard,
      canLeaveAlone: false
  }
}

function slotsFor(state: NewCardsState): string[] {
  return [
    `${SLOT_TEXT.system}: ${state.systemDone ? 'ready' : 'not yet'}`,
    `${SLOT_TEXT.games}: ${state.gamesDone ? 'ready' : 'not yet'}`
  ]
}

function oldCardLines(state: NewCardsState): string[] {
  switch (state.phase) {
    case 'waiting-for-card':
      return ['Put in your old card. The app makes one copy of the whole card and checks it. The old card is not changed.', state.reason].filter(Boolean)
    case 'card-refused':
      return [state.reason, 'Choose the old card in the reader, below.']
    case 'ready':
      return [state.reason, 'The copy will take a few minutes. Keep the old card in the reader until it is done.']
    case 'no-room':
      return [state.reason]
    case 'working':
      return ['Keep the old card in the reader.']
    case 'stopped':
    case 'pulled':
    case 'failed':
      return [state.reason, 'Press Start again. The copy starts from the beginning.']
    case 'done':
      return [state.reason, 'Next: the system card.']
    default:
      return [state.reason]
  }
}

function cardLines(state: NewCardsState): string[] {
  const label = state.step === 'system-card' ? 'system card' : 'games card'
  switch (state.phase) {
    case 'waiting-for-card':
      if (state.step === 'games-card' && state.systemDone) {
        return ['The system card is complete on its own: it has the system, the tools, the BIOS, the themes and the studio. You can take it out now if you want to.', 'Put in your second new card. Everything on it will be removed.']
      }
      return [
        state.step === 'system-card' ? 'Put in your first new card. Everything on it will be removed.' : 'Put in your second new card. Everything on it will be removed.',
        state.reason
      ].filter(Boolean)
    case 'card-refused':
      return [state.reason, 'Choose the card in the reader, below.']
    case 'needs-erase':
      return [state.reason || `I see the ${label}. Type ERASE to confirm. Everything on this card will be removed.`, 'Then the card is written. You will not be asked again.']
    case 'working':
      return [state.progress?.stage === 'look' ? 'Copying the look of the menu: the tools, the BIOS and the themes, from your old card.' : 'Keep the card in the reader.']
    case 'stopped':
    case 'pulled':
    case 'declined':
    case 'failed':
      return [state.reason, 'Press Go on. The card is checked again first.']
    case 'no-room':
      return [state.reason]
    case 'eject-failed':
      return [state.reason, 'Once it is out, press Go on.']
    case 'done':
      return [state.reason, state.step === 'system-card' ? 'Next: the games card.' : 'Next: put the cards into the handheld.']
    default:
      return [state.reason]
  }
}


function oldCardButton(state: NewCardsState): PageView['button'] {
  switch (state.phase) {
    case 'waiting-for-card':
      return { id: 'use-copy', label: 'Use a copy I already have', enabled: true }
    case 'ready':
      return { id: 'copy', label: 'Copy the old card', enabled: true }
    case 'no-room':
      return { id: 'choose-folder', label: 'Choose another folder', enabled: true }
    case 'working':
      return { id: 'stop', label: 'Stop', enabled: true }
    case 'stopped':
    case 'pulled':
    case 'failed':
      return { id: 'start', label: 'Start again', enabled: state.phase !== 'pulled' || state.card !== null }
    case 'done':
      return { id: 'next', label: 'Go on', enabled: true }
    default:
      return null
  }
}

function cardButton(state: NewCardsState): PageView['button'] {
  switch (state.phase) {
    case 'needs-erase':
      return { id: 'erase', label: 'Write this card', enabled: true }
    case 'working':
      return state.progress?.stage === 'ejecting' ? null : { id: 'stop', label: 'Stop', enabled: true }
    case 'stopped':
    case 'pulled':
    case 'declined':
    case 'failed':
      return { id: 'start', label: 'Go on', enabled: state.phase !== 'pulled' || state.card !== null }
    case 'eject-failed':
      return { id: 'eject-again', label: 'Try eject again', enabled: true }
    case 'done':
      return { id: 'next', label: 'Go on', enabled: true }
    default:
      return null
  }
}

function afterClosedText(state: NewCardsState): string {
  if (state.step === 'into-handheld' || state.step === 'compare') return 'Nothing is lost if the app is closed here.'
  if (state.phase === 'done') return 'This step is saved. Open the app any time and press Go on.'
  if (state.phase === 'working') return 'If the app is closed now, open it and press Go on. The card is checked again first.'
  return 'This step is saved. Open the app any time, press Go on, and the card is checked again first.'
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
