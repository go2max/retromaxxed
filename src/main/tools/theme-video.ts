import { applyEdits, applyPlan, undoChange, type TextEdit } from '../../core/changes'
import { chosenTheme, installHelper, readHandheld, saveTheme } from '../../core/handheld'
import type { LedgerItem } from '../../core/ledger'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'
import {
  listConsoleVideos,
  listThemes,
  planConsoleVideos,
  planThemeSetAside,
  themeReady,
  type ConsoleVideos,
  type ThemeRow
} from '../../core/theme-video'
import type { ApplyOutcome, ChangePlan } from '../../core/types'

/*
 * Themes and video previews. The window only sends item numbers from the last scan and plan ids from the last
 * preview. Card paths and names stay in this process: the window gets names as text only.
 */

interface ScanState {
  /** Theme names by item number, from the last scan of this card. */
  themes: string[]
  /** Console items by item number, from the last scan of this card. */
  consoles: { folder: string; label: string | null }[]
}

interface Preview {
  driveId: string
  kind: 'theme' | 'videos'
  plan: ChangePlan
  /** Game list edit to run first, for videos. */
  edit: TextEdit | null
  label: string | null
  title: string
}

const MAX_PREVIEWS = 20
const lastScan = new Map<string, ScanState>()
const previews = new Map<string, Preview>()

const scan: ToolAction = async (context) => {
  const themes = await listThemes(context.drive)
  // Consoles without videos have nothing to show here.
  const consoles = (await listConsoleVideos(context.drive)).filter((c) => c.status !== 'none')
  lastScan.set(context.drive.id, {
    themes: themes.themes.map((t) => t.name),
    consoles: consoles.map((c) => ({ folder: c.folder, label: c.label }))
  })
  const chosen = await chosenTheme(context.drive)
  // Only reads: the handheld app's state decides whether a choice can take effect yet.
  const handheld = await readHandheld(context.drive, { refreshThemes: false })
  return {
    helper: handheld.helper,
    themes: themes.themes.map((t, id) => ({ ...shapeTheme(t), id })),
    chosen: chosen.name,
    chosenKnown: chosen.readable,
    inUse: themes.inUse,
    inUseKnown: themes.inUse !== null,
    inUseNote: themes.inUseNote,
    themeNotes: themes.notes,
    consoles: consoles.map((c, id) => ({ ...shapeConsole(c), id }))
  }
}

const previewTheme: ToolAction = async (context, args) => {
  const state = lastScan.get(context.drive.id)
  if (!state) throw new Error('Look first')
  const name = state.themes[itemNumber(args, 'id', state.themes.length)]
  if (name === undefined) throw new Error('Bad choice')
  const chosen = await chosenTheme(context.drive)
  // The theme the handheld is set to use stays, and so does any theme when the card's settings can't be read.
  if (!chosen.readable) {
    return { planId: null, askFirst: false, files: 0, bytes: 0, skipped: ["The card's settings couldn't be read, so nothing is set aside."] }
  }
  if (chosen.name === name) {
    return { planId: null, askFirst: false, files: 0, bytes: 0, skipped: [`${name} is the theme the handheld is set to use, so it stays.`] }
  }
  const inUseKnown = (await listThemes(context.drive)).inUse !== null
  // The app can't tell which theme is in use: ask the person first.
  if (!inUseKnown && (args as { confirmed?: unknown }).confirmed !== true) {
    return {
      planId: null,
      askFirst: true,
      files: 0,
      bytes: 0,
      skipped: ["The computer can't tell which theme the menu uses. Check the menu before you set one aside."]
    }
  }
  const plan = await planThemeSetAside(context.drive, name)
  if (plan.steps.length === 0 || plan.id === '') return { planId: null, askFirst: false, files: 0, bytes: 0, skipped: plan.skipped }
  remember(plan.id, { driveId: context.drive.id, kind: 'theme', plan, edit: null, label: null, title: plan.title })
  return { planId: plan.id, askFirst: false, files: plan.steps.length, bytes: plan.bytes, skipped: plan.skipped }
}

const moveTheme: ToolAction = async (context, args) => {
  const stored = take(context, args, 'theme')
  const outcome = await context.change(() => applyPlan(context.drive, stored.plan))
  await recordOutcome(context, stored.plan.title, stored.plan.steps.map((s) => s.from), outcome)
  return outcome
}

/** Sets the theme the handheld uses at its next start. Only a theme on the card with a readable theme.xml qualifies. */
const useTheme: ToolAction = async (context, args) => {
  const state = lastScan.get(context.drive.id)
  if (!state) throw new Error('Look first')
  const name = state.themes[itemNumber(args, 'id', state.themes.length)]
  if (name === undefined) throw new Error('Bad choice')
  const ready = await themeReady(context.drive, name)
  if (!ready.ok) return { status: 'refused', reason: ready.reason }
  // Without the handheld app there is nothing to read the choice: the page asks for the app first.
  const handheld = await readHandheld(context.drive, { refreshThemes: false })
  if (handheld.helper === 'not-installed') return { status: 'refused', reason: 'The handheld app is not on the card yet.' }
  const outcome = await context.change(() => saveTheme(context.drive, name))
  if (outcome.status === 'done') {
    await context.record({
      action: 'settings',
      title: `Use theme ${name} on the handheld`,
      items: [],
      result: 'done',
      undo: 'Use the menu\'s own theme in this tool, or change it back here'
    })
  }
  return outcome
}

/** Puts the handheld app on the card, using the same install as the Handheld page. Nothing else changes. */
const addHandheld: ToolAction = async (context) => {
  const outcome = await context.change(() => installHelper(context.drive))
  if (outcome.status === 'done') {
    await context.record({ action: 'helper', title: 'Add the handheld app for theme choices', items: [], result: 'done', undo: 'Remove the handheld app on the Handheld page' })
  }
  return outcome
}

/** Gives back the menu's own theme at the next start, as it was before. */
const useMenuTheme: ToolAction = async (context) => {
  const outcome = await context.change(() => saveTheme(context.drive, null))
  if (outcome.status === 'done') {
    await context.record({
      action: 'settings',
      title: 'Use the menu\'s own theme on the handheld',
      items: [],
      result: 'done',
      undo: 'Choose a theme again in this tool'
    })
  }
  return outcome
}

const previewVideos: ToolAction = async (context, args) => {
  const state = lastScan.get(context.drive.id)
  if (!state) throw new Error('Look first')
  const target = state.consoles[itemNumber(args, 'id', state.consoles.length)]
  if (!target) throw new Error('Bad choice')
  const result = await planConsoleVideos(context.drive, target.folder, target.label)
  if (result.plan.steps.length === 0 || result.plan.id === '') {
    return { planId: null, files: 0, bytes: 0, gamelistEdit: false, skipped: result.skipped.length ? result.skipped : result.plan.skipped }
  }
  remember(result.plan.id, {
    driveId: context.drive.id,
    kind: 'videos',
    plan: result.plan,
    edit: result.edit,
    label: result.label,
    title: result.plan.title
  })
  return {
    planId: result.plan.id,
    files: result.plan.steps.length,
    bytes: result.plan.bytes,
    gamelistEdit: result.edit !== null,
    skipped: result.skipped
  }
}

const moveVideos: ToolAction = async (context, args) => {
  const stored = take(context, args, 'videos')
  const outcome = await context.change(async (): Promise<ApplyOutcome> => {
    // The game list goes first: a failure here leaves every video in place and nothing to repair.
    if (stored.edit !== null) {
      const edited = await applyEdits(context.drive, { label: stored.label, title: `Remove video tags: ${stored.title}`, edits: [stored.edit] })
      if (edited.status !== 'done') return edited
      const moved = await applyPlan(context.drive, stored.plan)
      if (moved.status === 'failed') {
        // No video moved, so the list goes back too. If it can't, say so: the change is still in History.
        const back = await undoChange(context.drive, edited.changeId)
        if (back.status !== 'done') return { status: 'interrupted', changeId: edited.changeId, reason: moved.reason }
        return moved
      }
      await recordOutcome(context, 'Remove video tags from the game list', [stored.edit.path], edited)
      return moved
    }
    return applyPlan(context.drive, stored.plan)
  })
  await recordOutcome(context, stored.plan.title, stored.plan.steps.map((s) => s.from), outcome)
  return outcome
}

export const tool: MainTool = {
  id: 'theme-video',
  actions: { scan, previewTheme, moveTheme, useTheme, useMenuTheme, addHandheld, previewVideos, moveVideos }
}

// ---- Helpers ----

function remember(planId: string, preview: Preview): void {
  previews.set(planId, preview)
  while (previews.size > MAX_PREVIEWS) previews.delete(previews.keys().next().value!)
}

/** Takes a stored preview for this card and kind. Each preview can be used once. */
function take(context: ToolContext, args: unknown, kind: Preview['kind']): Preview {
  const planId = (args as { planId?: unknown } | null)?.planId
  const stored = typeof planId === 'string' ? previews.get(planId) : undefined
  if (!stored || stored.driveId !== context.drive.id || stored.kind !== kind) throw new Error('Preview again first')
  previews.delete(planId as string)
  lastScan.delete(context.drive.id)
  return stored
}

function itemNumber(args: unknown, key: string, count: number): number {
  const value = (args as Record<string, unknown> | null)?.[key]
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value >= count) throw new Error('Bad choice')
  return value
}

async function recordOutcome(context: ToolContext, title: string, paths: string[], outcome: ApplyOutcome): Promise<void> {
  if (outcome.status !== 'done' && outcome.status !== 'interrupted') return
  const items: LedgerItem[] = paths.slice(0, 200).map((path) => ({ name: path.slice(path.lastIndexOf('/') + 1), from: path }))
  await context.record({
    action: 'set-aside',
    title,
    items,
    result: outcome.status === 'done' ? 'done' : 'partly',
    undo: 'open History and press Undo on this change'
  })
}

function shapeTheme(t: ThemeRow) {
  return { name: t.name, status: t.status, files: t.files, bytes: t.bytes, picture: t.picture, notes: t.notes }
}

function shapeConsole(c: ConsoleVideos) {
  return { name: c.name, label: c.label, videos: c.videos, bytes: c.bytes, status: c.status, notes: c.notes }
}
