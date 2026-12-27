/**
 * The first-start checklist: what to do, and what to expect, the first time a freshly flashed card starts.
 * The text is in data/first-start.json. Every fact names its source and the date it was checked.
 * Nothing here touches a card. Electron-free, so it can be tested on its own.
 *
 * Other screens can use firstStartFor(id) to get one system's plan, and firstStartChoices() to list them.
 */
import rawData from '../../data/first-start.json'
import { SYSTEMS } from './systems'
import { identifySystem } from './identify'
import type { Partition, SystemFamily } from './types'

/** The id of the general plan, used when the system is not known or not listed. */
export const GENERAL_ID = 'general'
const DATE = /^\d{4}-\d{2}-\d{2}$/
const HTTPS = /^https:\/\/\S+$/

export interface FirstStartSource {
  id: string
  title: string
  /** Null for advice that comes from this app, or from its maintainer, rather than a project page. */
  url: string | null
  /** ISO date (YYYY-MM-DD) the source was read. */
  checked: string
}

export interface FirstStartLink {
  title: string
  url: string
}

export interface FirstStartNote {
  text: string
  sources: FirstStartSource[]
}

export interface FirstStartStep {
  key: string
  title: string
  text: string
  /** False when this system's guide does not say, and the general advice is shown instead. */
  known: boolean
  sources: FirstStartSource[]
}

/** One "It didn't work" branch. */
export interface FirstStartTrouble {
  key: string
  title: string
  text: string
  sources: FirstStartSource[]
  links: FirstStartLink[]
  /** System notes for this branch, from the project's own guide. */
  notes: FirstStartNote[]
}

export interface FirstStartPlan {
  /** A system id from data/systems.json, or GENERAL_ID. */
  id: string
  name: string
  /** True for the general steps, which are not from any project's guide. */
  general: boolean
  steps: FirstStartStep[]
  troubles: FirstStartTrouble[]
  /** Notes from the project's guide that are not about one branch. */
  notes: FirstStartNote[]
  /** Every source this plan cites, once each. */
  sources: FirstStartSource[]
}

interface PartText {
  text: string
  sources: string[]
}

interface StepDef {
  key: string
  title: string
}

interface TroubleDef {
  key: string
  title: string
  text: string
  sources: string[]
  links: FirstStartLink[]
}

interface NoteDef {
  branch: string | null
  text: string
  sources: string[]
}

interface SystemDef {
  id: string
  parts: Map<string, PartText | 'general'>
  notes: NoteDef[]
}

/** The data as read and checked. Entries that are damaged are left out, so one bad entry cannot break the rest. */
export interface FirstStartData {
  steps: StepDef[]
  troubles: TroubleDef[]
  general: { name: string; parts: Map<string, PartText> }
  sources: Map<string, FirstStartSource>
  systems: Map<string, SystemDef>
}

const str = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0
const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Reads the checklist data. Never throws. Unknown system ids are dropped: the names come from data/systems.json. */
export function readFirstStart(raw: unknown): FirstStartData {
  const root = obj(raw) ? raw : {}
  const sources = readSources(root.sources)
  const usable = (ids: unknown): string[] | null => {
    const list = Array.isArray(ids) ? ids : str(ids) ? [ids] : null
    if (!list || list.length === 0) return null
    return list.every((id) => str(id) && sources.has(id)) ? [...list] : null
  }

  const steps: StepDef[] = []
  const seenSteps = new Set<string>()
  for (const item of Array.isArray(root.steps) ? root.steps : []) {
    if (obj(item) && str(item.key) && str(item.title) && !seenSteps.has(item.key)) {
      seenSteps.add(item.key)
      steps.push({ key: item.key, title: item.title })
    }
  }
  const stepKeys = new Set(steps.map((s) => s.key))

  const troubles: TroubleDef[] = []
  for (const item of Array.isArray(root.troubles) ? root.troubles : []) {
    if (!obj(item) || !str(item.key) || !str(item.title) || !str(item.text)) continue
    const src = usable(item.source)
    if (!src) continue
    const links = Array.isArray(item.links)
      ? item.links.filter((l): l is FirstStartLink => obj(l) && str(l.title) && str(l.url) && HTTPS.test(l.url))
      : []
    troubles.push({ key: item.key, title: item.title, text: item.text, sources: src, links })
  }
  const troubleKeys = new Set(troubles.map((t) => t.key))

  const general = obj(root.general) ? root.general : {}
  const generalParts = new Map<string, PartText>()
  for (const [key, part] of readParts(general.parts, usable, stepKeys, false)) {
    if (part !== 'general') generalParts.set(key, part)
  }

  const systems = new Map<string, SystemDef>()
  for (const item of Array.isArray(root.systems) ? root.systems : []) {
    if (!obj(item) || !str(item.id) || systems.has(item.id)) continue
    if (!SYSTEMS.some((s) => s.id === item.id)) continue
    const parts = readParts(item.parts, usable, stepKeys, true)
    const notes: NoteDef[] = []
    for (const note of Array.isArray(item.notes) ? item.notes : []) {
      if (!obj(note) || !str(note.text)) continue
      const branch = note.branch === null || note.branch === undefined ? null : note.branch
      if (branch !== null && (typeof branch !== 'string' || !troubleKeys.has(branch))) continue
      const src = usable(note.source)
      if (src) notes.push({ branch, text: note.text, sources: src })
    }
    systems.set(item.id, { id: item.id, parts, notes })
  }

  return {
    steps,
    troubles,
    general: { name: str(general.name) ? general.name : 'General steps', parts: generalParts },
    sources: new Map(sources),
    systems
  }
}

function readSources(raw: unknown): Map<string, FirstStartSource> {
  const map = new Map<string, FirstStartSource>()
  if (!obj(raw)) return map
  for (const [id, value] of Object.entries(raw)) {
    if (!obj(value) || !str(value.title) || !str(value.checked) || !DATE.test(value.checked)) continue
    const url = value.url === null || value.url === undefined ? null : str(value.url) && HTTPS.test(value.url) ? value.url : undefined
    if (url === undefined) continue
    map.set(id, { id, title: value.title, url, checked: value.checked })
  }
  return map
}

/**
 * Reads the text of each step. A system may write { "use": "general" } instead of text, which means
 * "the general text, from this app". Parts without a valid source are left out, so they show as not known.
 */
function readParts(
  raw: unknown,
  usable: (ids: unknown) => string[] | null,
  stepKeys: Set<string>,
  allowUse: boolean
): Map<string, PartText | 'general'> {
  const parts = new Map<string, PartText | 'general'>()
  if (!obj(raw)) return parts
  for (const [key, value] of Object.entries(raw)) {
    if (!stepKeys.has(key) || !obj(value)) continue
    if (allowUse && value.use === 'general') {
      parts.set(key, 'general')
      continue
    }
    if (!str(value.text)) continue
    const src = usable(value.source)
    if (src) parts.set(key, { text: value.text, sources: src })
  }
  return parts
}

export const FIRST_START: FirstStartData = readFirstStart(rawData)

/** The systems that have a checklist, as listed in data/systems.json. */
export function firstStartChoices(data: FirstStartData = FIRST_START): { id: string; name: string }[] {
  const listed = SYSTEMS.filter((s) => data.systems.has(s.id)).map((s) => ({ id: s.id, name: s.name }))
  return [...listed, { id: GENERAL_ID, name: data.general.name }]
}

/** True when the id is a system with its own checklist, or the general plan. */
export function isFirstStartChoice(id: unknown, data: FirstStartData = FIRST_START): id is string {
  return typeof id === 'string' && firstStartChoices(data).some((c) => c.id === id)
}

/**
 * One checklist. A system's own plan when it has one; otherwise the general plan, labelled as general.
 * Pass null for a system that is not known.
 */
export function firstStartFor(systemId: string | null | undefined, data: FirstStartData = FIRST_START): FirstStartPlan {
  const system = typeof systemId === 'string' ? data.systems.get(systemId) : undefined
  const name = system ? SYSTEMS.find((s) => s.id === system.id)?.name ?? system.id : data.general.name
  const general = !system
  const plan: FirstStartPlan = {
    id: system ? system.id : GENERAL_ID,
    name,
    general,
    steps: [],
    troubles: [],
    notes: [],
    sources: []
  }
  const cited = new Map<string, FirstStartSource>()
  const cite = (ids: string[]): FirstStartSource[] =>
    ids.flatMap((id) => {
      const src = data.sources.get(id)
      if (src) cited.set(src.id, src)
      return src ? [src] : []
    })

  for (const step of data.steps) {
    const generalPart = data.general.parts.get(step.key)
    const generalText = generalPart?.text ?? 'This checklist has no advice for this step.'
    const generalSources = cite(generalPart?.sources ?? [])
    const part = system?.parts.get(step.key)

    if (general || part === undefined) {
      plan.steps.push({
        key: step.key,
        title: step.title,
        text: general ? generalText : `Not known for ${name}. General advice: ${generalText}`,
        known: false,
        sources: generalSources
      })
    } else if (part === 'general') {
      plan.steps.push({ key: step.key, title: step.title, text: generalText, known: true, sources: generalSources })
    } else {
      plan.steps.push({ key: step.key, title: step.title, text: part.text, known: true, sources: cite(part.sources) })
    }
  }

  for (const trouble of data.troubles) {
    const notes = system
      ? system.notes.filter((n) => n.branch === trouble.key).map((n) => ({ text: n.text, sources: cite(n.sources) }))
      : []
    plan.troubles.push({
      key: trouble.key,
      title: trouble.title,
      text: trouble.text,
      sources: cite(trouble.sources),
      links: trouble.links,
      notes
    })
  }

  if (system) {
    plan.notes = system.notes
      .filter((n) => n.branch === null)
      .map((n) => ({ text: n.text, sources: cite(n.sources) }))
  }
  plan.sources = [...cited.values()]
  return plan
}

export interface FirstStartDetection {
  family: SystemFamily
  /** Plain sentences about what the card shows. */
  evidence: string[]
  /** The id to show first, or null when the person must choose. An ArkOS-family card never names one system. */
  suggested: string | null
}

/**
 * Reads what the card shows. The card does not say which ArkOS-family system it holds, so the person chooses.
 * Looks at the partitions and boot.ini only; never reads anything else.
 */
export function detectFirstStart(partitions: Partition[], hasBootIni: boolean): FirstStartDetection {
  const system = identifySystem(partitions, hasBootIni)
  if (system.family === 'arkos-family') {
    return {
      family: system.family,
      evidence: [...system.evidence, 'The card does not show which of these systems it holds, so choose one.'],
      suggested: null
    }
  }
  const tail =
    system.family === 'emuelec-family'
      ? 'EmuELEC-type cards are not one of the listed systems, so general steps are shown.'
      : 'This card does not match a listed system, so general steps are shown.'
  return { family: system.family, evidence: [...system.evidence, tail], suggested: GENERAL_ID }
}

const sourceLine = (source: FirstStartSource): string => `${source.title}, checked ${source.checked}`

/** Says what each step's source line means for a system's own plan. */
export const SYSTEM_INTRO =
  "Each step says where it comes from. Where this system's guide does not say, the general advice is shown, marked as not known."

/** The checklist as plain text, for saving or pasting. Ticks are not saved: the person ticks on paper. */
export function firstStartText(plan: FirstStartPlan): string {
  const lines: string[] = []
  lines.push(`First start checklist: ${plan.name}`)
  lines.push(
    plan.general
      ? 'These are general steps. They are not from any project\'s guide. Check your system\'s guide when it says something different.'
      : SYSTEM_INTRO
  )
  lines.push('')
  lines.push('Steps')
  plan.steps.forEach((step, i) => {
    lines.push(`${i + 1}. [ ] ${step.title}`)
    lines.push(`   ${step.text}`)
    lines.push(`   Source: ${step.sources.map(sourceLine).join('; ') || 'not given'}`)
  })
  lines.push('')
  lines.push("If it didn't work")
  for (const trouble of plan.troubles) {
    lines.push(`- ${trouble.title}`)
    lines.push(`  ${trouble.text}`)
    for (const link of trouble.links) lines.push(`  ${link.title}: ${link.url}`)
    for (const note of trouble.notes) lines.push(`  ${note.text} (${note.sources.map(sourceLine).join('; ')})`)
  }
  if (plan.notes.length > 0) {
    lines.push('')
    lines.push('Notes')
    for (const note of plan.notes) lines.push(`- ${note.text} (${note.sources.map(sourceLine).join('; ')})`)
  }
  lines.push('')
  lines.push('Sources')
  for (const src of plan.sources) lines.push(`- ${sourceLine(src)}${src.url ? `: ${src.url}` : ''}`)
  lines.push('')
  return lines.join('\n')
}

/** Escapes text for HTML. Every text from the data goes through this. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

/** The checklist as one plain HTML page, for saving and printing. */
export function firstStartPage(plan: FirstStartPlan): string {
  const e = escapeHtml
  const steps = plan.steps
    .map(
      (s) =>
        `<li><input type="checkbox" aria-label="${e(s.title)}"> <strong>${e(s.title)}</strong>` +
        `<p>${e(s.text)}</p><p class="src">Source: ${e(s.sources.map(sourceLine).join('; ') || 'not given')}</p></li>`
    )
    .join('\n')
  const troubles = plan.troubles
    .map(
      (t) =>
        `<h3>${e(t.title)}</h3><p>${e(t.text)}</p>` +
        t.links.map((l) => `<p class="src">${e(l.title)}: ${e(l.url)}</p>`).join('') +
        t.notes.map((n) => `<p>${e(n.text)} <span class="src">(${e(n.sources.map(sourceLine).join('; '))})</span></p>`).join('')
    )
    .join('\n')
  const sources = plan.sources
    .map((s) => `<li>${e(sourceLine(s))}${s.url ? `: ${e(s.url)}` : ''}</li>`)
    .join('\n')
  const intro = plan.general
    ? "These are general steps. They are not from any project's guide."
    : SYSTEM_INTRO
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>First start checklist: ${e(plan.name)}</title>
<style>
body { font-family: system-ui, sans-serif; max-width: 42rem; margin: 2rem auto; padding: 0 1rem; line-height: 1.5; color: #222; }
h1 { font-size: 1.5rem; } h2 { font-size: 1.15rem; margin-top: 2rem; } h3 { font-size: 1rem; margin-top: 1.2rem; }
li { margin-bottom: 1rem; } ol { padding-left: 1.2rem; }
p { margin: 0.25rem 0; } .src { color: #666; font-size: 0.85rem; }
</style>
</head>
<body>
<h1>First start checklist: ${e(plan.name)}</h1>
<p>${e(intro)}</p>
<h2>Steps</h2>
<ol style="list-style:none;padding-left:0">
${steps}
</ol>
<h2>If it didn't work</h2>
${troubles}
<h2>Sources</h2>
<ul>
${sources}
</ul>
</body>
</html>
`
}
