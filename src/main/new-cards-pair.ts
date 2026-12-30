/**
 * "Set up my new cards" with two readers: the system card and the games card are prepared at the same time.
 *
 * Each card gets its own controller (createNewCards, unchanged), with a wrapped host:
 *   - only its own card is visible. The card is matched by its mark (card-mark.ts) at every look; a card that is no
 *     longer the one at its id, or that was swapped, is "gone".
 *   - its own save folder: `<data>/new-cards-pair/<side>/new-cards.json`. The single flow's file is never used here.
 *   - the app's one busy flag: the first job takes it, the last job gives it back. A refusal refuses both.
 * Events go to one side by name. A card's ERASE is typed for that card only.
 *
 * The pair starts only when src/core/two-readers.ts proves the two cards different, and neither is the old card.
 * When both sides have ended, `result()` says how each ended and gives the single flow the state to carry on with.
 *
 * The flash lock (src/core/flash/lock.ts) takes a card id. The pair's card actions run inside its permit, which names
 * exactly its two cards, so the two real helper jobs may run at once. Nothing else may.
 */
import { readSaved, createNewCards, isOldCardRefused, type CopyRef, type NewCardsController, type NewCardsHost, type NewCardsView, type NewCardsWork, type SavedNewCards, type WindowEvent, type WorkOutcome } from './new-cards'
import { initialState, type NewCardsState } from '../core/new-cards'
import { provenSeparate, SERIAL_SENTENCE, type SeparationWhy } from '../core/two-readers'
import { cardMark } from '../core/card-mark'
import { issuePairPermit, runAsPair } from '../core/flash/lock'
import type { Drive } from '../core/types'

export type PairSide = 'system' | 'games'

/** How one side ended. 'done' also covers a card written and read back whose eject did not finish. */
export type SideEnd = 'done' | 'failed' | 'stopped' | 'pulled'

export interface PairResult {
  system: SideEnd
  games: SideEnd
  /** The single flow's saved state: it carries on at the step the pair left. */
  carry: SavedNewCards
}

export interface PairChoice {
  system: Drive
  games: Drive
}

/** The host of the pair: the single flow's host, plus a listing of the drives (needed to prove the two cards different). */
export interface PairHost extends NewCardsHost {
  listDrives(): Promise<Drive[]>
}

export type PairRefusal = { ok: false; why: SeparationWhy | 'old-card'; sentence: string }

const PAIR_FOLDER = 'new-cards-pair'
const SAVED_NAME = 'new-cards.json'

const NOT_PROVEN_SENTENCE = 'These two cards are not proven to be different cards, so they are done one after the other.'
const OLD_CARD_SENTENCE = 'One of these cards is your old card. The old card is never written, so it is not used here.'

/** Ends of a side, from the phase it stopped in. Only written and read-back cards count as done. */
function endOf(state: NewCardsState): SideEnd {
  if (state.phase === 'done' || state.phase === 'eject-failed') return 'done'
  if (state.phase === 'failed') return 'failed'
  if (state.phase === 'pulled') return 'pulled'
  return 'stopped'
}

/** The state a single flow needs next, given how each side ended. Both done: the step after the games card. */
export function carryFor(copy: CopyRef | null, system: { end: SideEnd; saved: SavedNewCards }, games: { end: SideEnd; saved: SavedNewCards }): SavedNewCards {
  const systemOk = system.end === 'done'
  const gamesOk = games.end === 'done'
  const step = systemOk ? (gamesOk ? 'into-handheld' : 'games-card') : 'system-card'
  return {
    state: { ...initialState(), step, phase: 'waiting-for-card', oldCopyReady: true, systemDone: systemOk, gamesDone: gamesOk },
    copy,
    // Each side keeps its own print: the written system card, and the printed games card, so the single flow knows them again.
    systemPrint: system.saved.systemPrint,
    lookPending: system.saved.lookPending && system.saved.systemPrint !== null,
    gamesPrint: games.saved.gamesPrint,
    gamesPending: games.saved.gamesPending && games.saved.gamesPrint !== null
  }
}

export interface NewCardsPair {
  /** An event for one side: the system card's or the games card's controller. */
  event(side: PairSide, event: WindowEvent): Promise<NewCardsView>
  /** The page of one side. */
  view(side: PairSide): NewCardsView
  /** Once both sides have ended (every event has returned): how each ended, and the state to carry on with. */
  result(): Promise<PairResult>
  /** The folder where a side keeps its save file (for tests and for the single flow to keep away from). */
  saveFileOf(side: PairSide): string
}

/** Proves the two cards different and the old card is neither, then makes the two controllers. Refused: nothing is made. */
export async function createPair(host: PairHost, copy: CopyRef, choice: PairChoice): Promise<{ ok: true; pair: NewCardsPair } | PairRefusal> {
  const list = await host.listDrives()
  const verdict = provenSeparate(choice.system, choice.games, list)
  if (!verdict.ok) return { ok: false, why: verdict.why, sentence: verdict.why === 'cannot-tell-apart' ? SERIAL_SENTENCE : NOT_PROVEN_SENTENCE }
  if (isOldCardRefused(copy.source, choice.system) || isOldCardRefused(copy.source, choice.games)) {
    return { ok: false, why: 'old-card', sentence: OLD_CARD_SENTENCE }
  }

  const root = `${host.dataFolder()}/${PAIR_FOLDER}`
  // The permit for exactly these two cards. Only this pair holds it.
  const permit = issuePairPermit(choice.system.id, choice.games.id)
  const cards: Record<PairSide, Drive> = { system: choice.system, games: choice.games }
  // The mark each card has now. A look that finds another mark under the same id is "gone". Updated after a checked write only.
  const marks: Record<PairSide, string> = { system: cardMark(choice.system), games: cardMark(choice.games) }

  // The app's busy flag: taken by the first job, given back by the last one.
  let jobs = 0
  const claimBusy = (): boolean => {
    if (jobs === 0 && !host.claimBusy()) return false
    jobs++
    return true
  }
  const releaseBusy = (): void => {
    jobs--
    if (jobs === 0) host.releaseBusy()
  }

  const sideHost = (side: PairSide): NewCardsHost => {
    const own = cards[side]
    const folder = `${root}/${side}`
    // Runs one write of this side. A checked write that finished moves the mark to the card as it reads back now, but only
    // when the size is still the same: any other card under the same id is left as "gone".
    const written = async <T extends WorkOutcome>(run: () => Promise<T>): Promise<T> => {
      const out = await run()
      if (out.status === 'done' && out.checked) {
        const now = await host.findCard(own.id).catch(() => null)
        if (now && now.size === own.size) marks[side] = cardMark(now)
      }
      return out
    }
    // Every card action of the pair runs inside the pair's permit: the flash lock then accepts the two cards, and no other.
    const inPair = <T>(run: () => Promise<T>): Promise<T> => runAsPair(permit, run)
    const work: NewCardsWork = {
      layoutOf: (d) => inPair(() => host.work.layoutOf(d)),
      copyIsGood: (c) => inPair(() => host.work.copyIsGood(c)),
      // A pair never copies the old card: the copy is made before the pair starts.
      copyOld: async () => ({ status: 'not-available' }),
      writeSystem: (d, c, p, s) => written(() => inPair(() => host.work.writeSystem(d, c, p, s))),
      writeGames: (d, c, o, p, s) => written(() => inPair(() => host.work.writeGames(d, c, o, p, s))),
      copyLook: (d, c, p, s) => inPair(() => host.work.copyLook(d, c, p, s)),
      eject: (d) => inPair(() => host.work.eject(d)),
      measureCard: (d, label, p, s) => inPair(() => host.work.measureCard(d, label, p, s))
    }
    return {
      practice: host.practice,
      writesEnabled: host.writesEnabled,
      togglePulled: host.togglePulled,
      findCard: async (id) => {
        // Only this side's own card, and only while it is still the card the mark was taken from.
        if (id !== own.id) return null
        const drive = await host.findCard(id)
        if (!drive || cardMark(drive) !== marks[side]) return null
        return drive
      },
      writeBlocked: (d) => host.writeBlocked(d),
      afterWrite: host.afterWrite,
      claimBusy,
      releaseBusy,
      dataFolder: () => folder,
      copiesFolder: () => host.copiesFolder(),
      freeBytes: (f) => host.freeBytes(f),
      context: () => host.context(),
      work
    }
  }

  // Each side starts at its own step, with the finished copy. Idle states: a restart of an idle state changes nothing.
  const seeds: Record<PairSide, SavedNewCards> = {
    system: { state: { ...initialState(), step: 'system-card', oldCopyReady: true }, copy, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false },
    games: { state: { ...initialState(), step: 'games-card', oldCopyReady: true, systemDone: true }, copy, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }
  }
  const controllers: Record<PairSide, NewCardsController> = {
    system: createNewCards(sideHost('system'), seeds.system, false),
    games: createNewCards(sideHost('games'), seeds.games, false)
  }
  const saveFileOf = (side: PairSide): string => `${root}/${side}/${SAVED_NAME}`

  const pair: NewCardsPair = {
    event: (side, event) => controllers[side].event(event),
    view: (side) => controllers[side].view(),
    saveFileOf,
    async result() {
      // Waits for each side's queued saves (the one at its start included) before reading the files.
      await Promise.all([controllers.system.idle(), controllers.games.idle()])
      const [sys, games] = await Promise.all([readSaved(saveFileOf('system')), readSaved(saveFileOf('games'))])
      const system = { end: endOf(sys.saved.state), saved: sys.saved }
      const gamesEnd = { end: endOf(games.saved.state), saved: games.saved }
      return { system: system.end, games: gamesEnd.end, carry: carryFor(copy, system, gamesEnd) }
    }
  }
  return { ok: true, pair }
}
