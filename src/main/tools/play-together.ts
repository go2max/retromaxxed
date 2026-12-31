/**
 * "Play together" (issue #128): the tool that joins the two-card readiness check to the window. Read only.
 * The window sends ids and choices (a game's system folder and name), never paths; it never receives a computer path.
 */
import { app } from 'electron'
import { listDrives } from '../../core/drives'
import { checkDrive } from '../../core/safety'
import { testCardDrives } from '../test-card'
import { readinessChecks, readinessSummary } from '../../core/play-together'
import { listGamesOnCard, choiceRefusal, readSide, type GameChoice } from '../../core/play-together-card'
import { readHandheldSide } from '../../core/play-together-remote'
import type { SideReading } from '../../core/play-together'
import { defaultEnv, pairedHandheld } from './handheld-wifi-saves'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'
import type { Drive } from '../../core/types'

/** The cards the window lists: the computer's drives that are safe to use as cards, plus a made test card (test only). */
async function allCards(): Promise<Drive[]> {
  const listed = await listDrives(process.platform)
  return [...listed, ...testCardDrives(app.isPackaged, process.env.RK3326_STUDIO_TEST_CARD)].filter((d) => checkDrive(d).ok)
}

const NOT_A_CARD = 'Pick a second card that is in the computer, and not the same one.'

/** The other card, found again in the list now. Its id must match one card in the list, and not this card. */
async function otherCard(context: ToolContext, args: unknown): Promise<{ ok: true; drive: Drive } | { ok: false; message: string }> {
  const id = typeof args === 'object' && args !== null && 'otherId' in args ? (args as { otherId: unknown }).otherId : undefined
  if (typeof id !== 'string' || id === '' || id.length > 200 || id === context.drive.id) return { ok: false, message: NOT_A_CARD }
  const found = (await allCards()).filter((d) => d.id === id)
  if (found.length !== 1) return { ok: false, message: NOT_A_CARD }
  return { ok: true, drive: found[0]! }
}

function choiceOf(args: unknown): GameChoice | string {
  const a = typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {}
  if (typeof a.system !== 'string' || typeof a.file !== 'string') return 'Pick a game first.'
  const choice = { system: a.system, file: a.file }
  return choiceRefusal(choice) ?? choice
}

const cards: ToolAction = async (context) => {
  const drives = await allCards()
  return drives
    .filter((d) => d.id !== context.drive.id && d.removable === true)
    .map((d) => ({ id: d.id, label: `${d.name}${d.size ? ` · ${Math.round(d.size / 1e9)} GB` : ''}` }))
}

const games: ToolAction = async (context) => {
  const list = await listGamesOnCard(context.drive, context.signal)
  if (!list.ok) return { status: 'failed', message: list.message, games: [], truncated: false }
  return {
    status: list.games.length === 0 ? 'none' : 'ok',
    message: list.games.length === 0 ? 'No games were found on this card.' : '',
    games: list.games,
    truncated: list.truncated
  }
}

/** The second side: another card, or the paired handheld at an address (typed, or the one the card reported). */
async function secondSide(context: ToolContext, args: unknown, choice: GameChoice): Promise<{ ok: true; side: SideReading } | { ok: false; message: string }> {
  const a = typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {}
  if (a.source === 'handheld') {
    const address = typeof a.address === 'string' ? a.address : ''
    const paired = await pairedHandheld(context, defaultEnv(), address)
    if (!paired.ok) return { ok: false, message: paired.message }
    const remote = await readHandheldSide(paired.link, choice, context.signal)
    return remote.ok ? { ok: true, side: remote.side } : { ok: false, message: remote.message }
  }
  const other = await otherCard(context, args)
  if (!other.ok) return { ok: false, message: other.message }
  return { ok: true, side: await readSide(other.drive, choice, context.signal) }
}

const readiness: ToolAction = async (context, args) => {
  const choice = choiceOf(args)
  if (typeof choice === 'string') return { status: 'refused', message: choice }
  const second = await secondSide(context, args, choice)
  if (!second.ok) return { status: 'refused', message: second.message }
  const host = await readSide(context.drive, choice, context.signal)
  const checks = readinessChecks(host, second.side)
  return { status: 'ok', checks, summary: readinessSummary(checks) }
}

export const tool: MainTool = {
  id: 'play-together',
  actions: { cards, games, readiness }
}
