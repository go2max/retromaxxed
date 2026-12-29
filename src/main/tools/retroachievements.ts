/**
 * RetroAchievements login: joins the checks (src/core/retroachievements.ts) to the window, the card and the record.
 * The window sends a choice and the two typed fields. Nothing it returns or records holds the password: the record
 * names only the request file, and the answers are short plain words.
 */
import { helperOnCard, saveRetroRequest } from '../../core/handheld'
import { previewLines, reasonWords, RETRO_REQUEST_FILE, requestText, wishFrom, type RetroWish } from '../../core/retroachievements'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'

const TITLE = 'RetroAchievements login'

async function save(context: ToolContext, wish: RetroWish) {
  const text = requestText(wish)
  if (text === null) return { status: 'refused', message: 'The details are not in the form the handheld reads. Nothing was saved.' }
  if (!(await helperOnCard(context.drive))) {
    return { status: 'refused', message: 'Add the handheld app first (Handheld page). Nothing was saved.' }
  }
  const outcome = await context.change(() => saveRetroRequest(context.drive, text))
  await context.record({
    action: 'add',
    title: `${TITLE}: ${wish.kind === 'off' ? 'turn off' : 'turn on'}`,
    items: [{ name: RETRO_REQUEST_FILE, to: `rk3326-studio/${RETRO_REQUEST_FILE}` }],
    result: outcome.status === 'done' ? 'done' : 'failed',
    ...(outcome.status === 'done' ? {} : { reason: 'The request file could not be written.' })
  })
  return outcome.status === 'done'
    ? { status: 'saved', lines: previewLines(wish) }
    : { status: 'failed', message: "The request could not be written to the card. Nothing else was changed." }
}

const check: ToolAction = async (_context, args) => {
  const parsed = wishFrom(args)
  if (!parsed.ok) {
    return parsed.reason === 'shape' ? { status: 'refused', message: 'Nothing was sent. Try again.' } : { status: 'refused', message: reasonWords(parsed.reason) }
  }
  return { status: 'preview', lines: previewLines(parsed.wish) }
}

const saveOn: ToolAction = async (context, args) => {
  const parsed = wishFrom(args)
  if (!parsed.ok) {
    return parsed.reason === 'shape' ? { status: 'refused', message: 'Nothing was sent. Try again.' } : { status: 'refused', message: reasonWords(parsed.reason) }
  }
  return save(context, parsed.wish)
}

const saveOff: ToolAction = async (context) => save(context, { kind: 'off' })

export const tool: MainTool = {
  id: 'retroachievements',
  actions: { check, saveOn, saveOff }
}
