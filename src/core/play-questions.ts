import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { PlayRead } from './play'

/*
 * "Did you like it?" for new games: one quiet question in the Play tab after a game is played for the first time.
 * The answers live in one file in the app's own data folder on this computer, never on the card. Per card, the
 * games already asked about are kept, so a game never comes twice. One switch turns the questions off for everyone.
 *
 * The first time a card is read, every game already on it is marked as seen without asking, so an old card does
 * not produce a long list. A damaged file is set aside with a dated name and the card is marked as seen from then on.
 */

const FORMAT = 1
const MAX_GAME_CHARS = 300
const CARD_PATTERN = /^[0-9a-f]{12}$/

export type QuestionChoice = 'keep' | 'close' | 'aside' | 'move'

export interface CardQuestions {
  /** True once the card has been read for questions. Until then, nothing is asked. */
  baseline: boolean
  /** Games already asked about, by their card-relative id. */
  seen: string[]
}

export interface QuestionState {
  off: boolean
  cards: Record<string, CardQuestions>
}

export function emptyState(): QuestionState {
  return { off: false, cards: {} }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A game id from the card as it is stored here. Anything odd makes the whole file count as damaged. */
function storedGame(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_GAME_CHARS && !/[\u0000-\u001f\u007f]/.test(value)
}

/** Reads the stored answers. Null when the text is damaged. Missing text is an empty state, not damage. */
export function parseQuestions(text: string | null): QuestionState | null {
  if (text === null) return emptyState()
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(raw) || raw.format !== FORMAT || typeof raw.off !== 'boolean' || !isRecord(raw.cards)) return null
  const cards: Record<string, CardQuestions> = {}
  for (const [card, value] of Object.entries(raw.cards)) {
    if (!CARD_PATTERN.test(card) || !isRecord(value) || typeof value.baseline !== 'boolean' || !Array.isArray(value.seen)) return null
    if (!value.seen.every(storedGame)) return null
    cards[card] = { baseline: value.baseline, seen: [...new Set(value.seen as string[])] }
  }
  return { off: raw.off, cards }
}

export function serialiseQuestions(state: QuestionState): string {
  return `${JSON.stringify({ format: FORMAT, off: state.off, cards: state.cards }, null, 2)}\n`
}

export interface QuestionRead {
  state: QuestionState
  /** True when the file was damaged and set aside. Its answers are lost; the card counts as seen from now on. */
  damaged: boolean
}

/** Reads the answers file. A damaged file is renamed with a dated name and never deleted. Never throws. */
export async function readQuestions(file: string, now: number = Date.now()): Promise<QuestionRead> {
  const text = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  const parsed = parseQuestions(text)
  if (parsed !== null) return { state: parsed, damaged: false }
  await rename(file, `${file}.damaged-${now}`).catch(() => undefined)
  return { state: emptyState(), damaged: true }
}

/** Saves the answers: written to a temporary name, read back, then renamed over the old file. */
export async function writeQuestions(file: string, state: QuestionState): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  const body = serialiseQuestions(state)
  await writeFile(temp, body, 'utf8')
  const back = await readFile(temp, 'utf8')
  if (back !== body) throw new Error('The answers could not be saved.')
  await rename(temp, file)
}

/** The games on the card, most recently played last. Only games with a session or a total count. */
export function playedGames(read: PlayRead): string[] {
  const last = new Map<string, number>()
  let order = 0
  for (const s of read.sessions) last.set(s.game, order++)
  for (const t of read.totals) if (!last.has(t.game)) last.set(t.game, order++)
  return [...last.entries()].sort((a, b) => a[1] - b[1]).map(([game]) => game)
}

export interface NextQuestion {
  /** The game to ask about now, or null. */
  game: string | null
  /** The card's answers after this look. The caller saves them when they changed. */
  card: CardQuestions
  changed: boolean
}

/**
 * The next question for one card. The first time, every game already there is marked as seen and nothing is asked.
 * After that, the most recently played game not yet seen is asked about, one at a time.
 */
export function nextQuestion(read: PlayRead, card: CardQuestions | undefined): NextQuestion {
  const games = playedGames(read)
  if (!card || !card.baseline) {
    return { game: null, card: { baseline: true, seen: games }, changed: true }
  }
  const seen = new Set(card.seen)
  let pick: string | null = null
  for (const game of games) if (!seen.has(game)) pick = game
  return { game: pick, card, changed: false }
}

/** Records an answer for one game on one card. Every answer, including closing, counts as asked: a game never comes twice. */
export function recordAnswer(state: QuestionState, card: string, game: string, base: CardQuestions | undefined): QuestionState {
  const current = base ?? { baseline: true, seen: [] }
  const seen = current.seen.includes(game) ? current.seen : [...current.seen, game]
  return withCard(state, card, { baseline: true, seen })
}

export function withSwitch(state: QuestionState, off: boolean): QuestionState {
  return { ...state, off }
}

export function withCard(state: QuestionState, card: string, value: CardQuestions): QuestionState {
  return { ...state, cards: { ...state.cards, [card]: value } }
}
