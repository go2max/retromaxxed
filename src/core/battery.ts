/**
 * The Battery helper's words and its overnight-test arithmetic. Reads nothing from the card and changes nothing.
 * The words come from data/battery.json. They are checked when loaded, so every claim has a source on the list
 * or is marked as this app's own advice.
 */
import raw from '../../data/battery.json'

export interface Source {
  short: string
  title: string
  publisher: string
  url: string
  read: string
  pageDate: string
}

/** One sentence shown to the person. Either it names a source id, or it is this app's advice. */
export type Claim = { text: string; source: string } | { text: string; advice: true }

export interface Symptom {
  id: string
  label: string
  /** Shown first, before anything else, when the symptom is chosen. Only the swollen symptom has any. */
  safety: Claim[]
  explanation: Claim[]
  steps: Claim[]
}

export interface SystemTool {
  name: string
  where: string
  claim: Claim
}

export interface BatteryGuide {
  checked: string
  sources: Record<string, Source>
  estimate: Claim[]
  symptoms: Symptom[]
  overnight: { steps: Claim[] }
  systemTools: SystemTool[]
  related: Claim[]
}

export const SWOLLEN_ID = 'swollen'

export const READING_NOTE =
  'The percentages are estimates, so a small difference can be noise. One pair of nights proves very little. A gap that repeats over several nights, from similar starting levels, is worth looking into.'

function fail(problem: string): never {
  throw new Error(`battery.json: ${problem}`)
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function checkClaim(claim: unknown, sources: Record<string, Source>, place: string): Claim {
  if (typeof claim !== 'object' || claim === null) fail(`${place} is not an object`)
  const { text } = claim as { text?: unknown }
  if (!isText(text) || text.length > 400) fail(`${place} has no text, or the text is too long`)
  if ('advice' in claim && (claim as { advice: unknown }).advice === true) return claim as Claim
  const source = (claim as { source?: unknown }).source
  if (!isText(source)) fail(`${place} has neither a source nor "advice": true`)
  if (!Object.hasOwn(sources, source)) fail(`${place} names an unknown source "${source}"`)
  return claim as Claim
}

function checkClaims(list: unknown, sources: Record<string, Source>, where: string, allowEmpty: boolean): Claim[] {
  if (!Array.isArray(list)) fail(`${where} is not a list`)
  if (!allowEmpty && list.length === 0) fail(`${where} is empty`)
  return list.map((claim: unknown, i) => checkClaim(claim, sources, `${where}[${i}]`))
}

/** Checks the words and returns them. Throws when a claim has no source, names an unknown one, or a required part is missing. */
export function loadBatteryGuide(input: unknown = raw): BatteryGuide {
  if (typeof input !== 'object' || input === null) fail('not an object')
  const data = input as Record<string, unknown>
  if (!isText(data.checked)) fail('no "checked" date')
  if (typeof data.sources !== 'object' || data.sources === null) fail('no sources')
  const sources = data.sources as Record<string, Source>
  for (const [id, source] of Object.entries(sources)) {
    const s = source as Partial<Source>
    for (const key of ['short', 'title', 'publisher', 'url', 'read', 'pageDate'] as const) {
      if (!isText(s[key])) fail(`source "${id}" has no ${key}`)
    }
    if (!/^https?:\/\//.test(s.url!)) fail(`source "${id}" has a bad address`)
  }
  const estimate = checkClaims(data.estimate, sources, 'estimate', false)
  if (!Array.isArray(data.symptoms)) fail('no symptoms list')
  const symptoms: Symptom[] = data.symptoms.map((raw: unknown, i) => {
    const s = raw as Partial<Symptom>
    if (!isText(s.id) || !isText(s.label)) fail(`symptom ${i} has no id or label`)
    const where = `symptom "${s.id}"`
    const safety = checkClaims(s.safety ?? [], sources, `${where} safety`, true)
    const explanation = checkClaims(s.explanation ?? [], sources, `${where} explanation`, true)
    const steps = checkClaims(s.steps, sources, `${where} steps`, false)
    if (s.id === SWOLLEN_ID && safety.length === 0) fail('the swollen symptom has no safety message')
    if (s.id !== SWOLLEN_ID && safety.length > 0) fail(`${where} has a safety message, which only the swollen symptom may have`)
    return { id: s.id, label: s.label, safety, explanation, steps }
  })
  const ids = symptoms.map((s) => s.id)
  if (new Set(ids).size !== ids.length) fail('two symptoms share an id')
  if (!ids.includes(SWOLLEN_ID)) fail('no swollen symptom')
  const overnight = data.overnight as { steps?: unknown } | undefined
  const overnightSteps = checkClaims(overnight?.steps, sources, 'overnight steps', false)
  if (!Array.isArray(data.systemTools)) fail('no system tools list')
  const systemTools: SystemTool[] = data.systemTools.map((raw: unknown, i) => {
    const t = raw as Partial<SystemTool>
    if (!isText(t.name) || !isText(t.where)) fail(`system tool ${i} has no name or place`)
    return { name: t.name, where: t.where, claim: checkClaim(t.claim, sources, `system tool "${t.name}" claim`) }
  })
  const related = checkClaims(data.related ?? [], sources, 'related', true)
  return {
    checked: data.checked,
    sources,
    estimate,
    symptoms,
    overnight: { steps: overnightSteps },
    systemTools,
    related
  }
}

export interface NightInput {
  /** What the person typed for the percentage at the start of the night. */
  start: string
  /** What they typed for the percentage in the morning. */
  end: string
}

interface Span {
  start: number
  end: number
}

export interface OvernightReading {
  offDrop: number | null
  sleepDrop: number | null
  lines: string[]
}

/** A whole number from 0 to 100, or null for anything else. */
export function parsePercent(text: string): number | null {
  const trimmed = text.trim()
  if (!/^\d{1,3}$/.test(trimmed)) return null
  const n = Number(trimmed)
  return n <= 100 ? n : null
}

/** Works out what two overnight tests show, in plain sentences. The figures are estimates, and the words say so. */
export function readOvernight(off: NightInput, sleep: NightInput): OvernightReading {
  const pairs = [off, sleep].map((night) => ({ start: parsePercent(night.start), end: parsePercent(night.end) }))
  if (pairs.some((p) => p.start === null || p.end === null)) {
    return {
      offDrop: null,
      sleepDrop: null,
      lines: ['Enter a starting and a morning percentage for both tests. Use whole numbers from 0 to 100.']
    }
  }
  const [o, s] = pairs as [Span, Span]
  if (o.end > o.start || s.end > s.start) {
    return {
      offDrop: null,
      sleepDrop: null,
      lines: ['A morning figure is higher than its starting one. Only compare nights where the battery was not charged in between.']
    }
  }
  const offDrop = o.start - o.end
  const sleepDrop = s.start - s.end
  const comparison =
    sleepDrop > offDrop
      ? 'On this pair of nights, sleep lost more than off.'
      : sleepDrop < offDrop
        ? 'On this pair of nights, off lost more than sleep.'
        : 'On this pair of nights, off and sleep lost the same.'
  return {
    offDrop,
    sleepDrop,
    lines: [`Off: down ${offDrop} points overnight.`, `Sleep: down ${sleepDrop} points overnight.`, comparison, READING_NOTE]
  }
}
