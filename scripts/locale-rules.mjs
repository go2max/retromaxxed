/*
 * The rules for the locale files in data/locales (#86). Plain JavaScript with no packages, so scripts/check-locales.mjs
 * and test/locales.test.ts run the same checks. Each rule returns text problems; none of them throws.
 *
 * Rules:
 * - a key used in the app must exist in English (the source), and every other language should have it;
 * - a key nobody uses is an unused key;
 * - a file that is not JSON, or a value that is not text, is broken;
 * - the same {placeholders} must be in the translation as in the English text;
 * - a translation much longer than English may not fit on a button or a line;
 * - plurals need .one and .other in every language;
 * - a screen (the part of the key before the first dot) is translated as a whole, or not at all, in each language;
 * - the keys in data/locales/english-only.json (texts before erasing or writing a card) are not translated;
 * - a moved screen holds no loose English: its text is read from the locale files, not written into the source.
 */

export const LANGUAGE_CODES = ['en', 'es', 'pt', 'fr', 'de']

/** Names that are the same in every language (the app's name, the project's name). */
export const ALLOWED_NAMES = ['RetroMaxxed', 'Ko-fi', 'GitHub', 'Safe files', 'VirusTotal']

/** Parses one locale file. Returns the parsed object, or a problem. */
export function parseLocaleText(text) {
  let data
  try {
    data = JSON.parse(text)
  } catch {
    return { ok: false, problem: 'not valid JSON' }
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return { ok: false, problem: 'not an object' }
  return { ok: true, data }
}

const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9_]*)\}/g

export function placeholdersOf(text) {
  return [...new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1]))].sort()
}

/** Keys with their plural suffix removed, e.g. "update.waitMinutes.one" -> "update.waitMinutes". */
function isPluralKey(key) {
  return /\.(zero|one|two|few|many|other)$/.test(key)
}

function screenOf(key) {
  return key.split('.')[0]
}

/** Keys in the app source: a key counts as used when its text appears there, or its dynamic family does. */
export function keyIsUsed(key, source) {
  const base = isPluralKey(key) ? key.replace(/\.(zero|one|two|few|many|other)$/, '') : key
  if (source.includes(key) || source.includes(base)) return true
  // Built names such as `look.${look.id}.description` or `update.fail.${failure}`.
  const family = key.match(/^([a-z]+\.[a-z]+)\./)
  if (family && source.includes(`${family[1]}.\${`)) return true
  if (key.startsWith('look.') && source.includes('look.${')) return true
  return false
}

/**
 * Checks every file. `texts` maps a language code to its file text. `sourceText` is all the app's source code.
 * `movedFiles` maps a file name to its text (only the screens that have been moved). `options.ratio` and `options.slack`
 * set how much longer than English a text may be.
 */
export function checkLocales({ texts, englishOnlyText, sourceText, movedFiles = {}, ratio = 2.0, slack = 15 }) {
  const problems = []
  const parsed = {}
  for (const code of LANGUAGE_CODES) {
    const text = texts[code]
    if (text === undefined) {
      problems.push(`${code}.json: missing file`)
      continue
    }
    const result = parseLocaleText(text)
    if (!result.ok) {
      problems.push(`${code}.json: ${result.problem}`)
      continue
    }
    parsed[code] = result.data
    for (const [key, value] of Object.entries(result.data)) {
      if (key.startsWith('_')) continue
      if (typeof value !== 'string') problems.push(`${code}.json: ${key} is not text`)
      else if (value.trim() === '') problems.push(`${code}.json: ${key} is empty`)
      else if ((value.match(/\{/g) || []).length !== (value.match(/\}/g) || []).length) problems.push(`${code}.json: ${key} has an unmatched brace`)
    }
  }
  const english = parsed.en
  if (!english) return { problems }

  let englishOnly = []
  try {
    englishOnly = JSON.parse(englishOnlyText)
    if (!Array.isArray(englishOnly) || englishOnly.some((k) => typeof k !== 'string')) throw new Error('not a list')
  } catch {
    problems.push('english-only.json: not a list of keys')
  }
  const onlySet = new Set(englishOnly)

  const englishKeys = Object.keys(english).filter((k) => !k.startsWith('_'))
  for (const key of englishOnly) {
    if (!(key in english)) problems.push(`english-only.json: ${key} is not in en.json`)
  }

  for (const key of englishKeys) {
    if (!keyIsUsed(key, sourceText)) problems.push(`en.json: ${key} is not used in the app (unused key)`)
  }

  for (const code of LANGUAGE_CODES.slice(1)) {
    const file = parsed[code]
    if (!file) continue
    const keys = Object.keys(file).filter((k) => !k.startsWith('_'))
    for (const key of keys) {
      if (!(key in english)) problems.push(`${code}.json: ${key} is not in en.json (unused key)`)
      if (onlySet.has(key)) problems.push(`${code}.json: ${key} is translated, but it must stay English until a native speaker checks it`)
    }
    for (const key of englishKeys) {
      if (onlySet.has(key)) continue
      if (!(key in file)) {
        problems.push(`${code}.json: ${key} is missing`)
        continue
      }
      const want = placeholdersOf(english[key])
      const got = placeholdersOf(file[key])
      for (const name of want) if (!got.includes(name)) problems.push(`${code}.json: ${key} lost {${name}}`)
      for (const name of got) if (!want.includes(name)) problems.push(`${code}.json: ${key} has {${name}}, which English does not have`)
      const longest = english[key].length
      if (file[key].length > longest * ratio + slack) problems.push(`${code}.json: ${key} is much longer than English (${file[key].length} against ${longest} characters)`)
    }
    // A screen is translated as a whole, or not at all.
    const screens = new Map()
    for (const key of englishKeys) {
      if (onlySet.has(key)) continue
      const screen = screenOf(key)
      const count = screens.get(screen) ?? { have: 0, all: 0 }
      count.all += 1
      if (key in file) count.have += 1
      screens.set(screen, count)
    }
    for (const [screen, count] of screens) {
      if (count.have !== 0 && count.have !== count.all) problems.push(`${code}.json: the ${screen} screen is only partly translated (${count.have} of ${count.all}); it must be all or nothing`)
    }
    // Plurals: .one and .other in each language where English has them.
    for (const key of englishKeys) {
      const base = key.replace(/\.(one|other)$/, '')
      if (key !== base && key.endsWith('.other') && !onlySet.has(key)) {
        if (!(`${base}.one` in file) || !(`${base}.other` in file)) problems.push(`${code}.json: ${base} needs both .one and .other`)
      }
    }
  }

  // Loose text: the text of a moved screen must come from the locale files, never written into its source.
  const allEnglish = new Set(englishKeys.filter((k) => !onlySet.has(k)).map((k) => english[k]))
  for (const [name, text] of Object.entries(movedFiles)) {
    // Text on the same line as its tags, or a line of text that stands alone between tags. Code is not text here.
    const nodes = [
      ...[...text.matchAll(/<[A-Za-z][^<>\n]*>\s*([^<>{}\n]*[A-Za-z][^<>{}\n]*)</g)].map((m) => m[1].trim()),
      ...[...text.matchAll(/\n\s*([A-Z][^<>{}\n;=()]*[A-Za-z.!?…])\s*\n\s*<\/?[A-Za-z]/g)].map((m) => m[1].trim())
    ].filter((node) => node && !ALLOWED_NAMES.includes(node))
    const attrs = [...text.matchAll(/(?:aria-label|title|placeholder|alt)="([^"]*)"/g)].map((m) => m[1])
    for (const node of nodes) {
      problems.push(`${name}: loose text "${node.slice(0, 50)}" (put it in data/locales/en.json)`)
    }
    for (const value of [...nodes, ...attrs]) {
      if (allEnglish.has(value)) problems.push(`${name}: the English words "${value.slice(0, 50)}" are written into the source`)
    }
  }
  return { problems }
}

/**
 * One row per page: how many of its keys each language has, and whether it is translated. `pages` is data/locales/pages.json.
 * Returns the markdown lines for the to-do list in docs/maintainers/languages.md.
 */
export function pageReport(pages, texts) {
  const counts = {}
  for (const code of LANGUAGE_CODES) {
    try {
      counts[code] = JSON.parse(texts[code] ?? '{}')
    } catch {
      counts[code] = {}
    }
  }
  const en = counts.en
  const lines = ['| Page | Texts (English) | es | pt | fr | de | State |', '| --- | ---: | ---: | ---: | ---: | ---: | --- |']
  const left = []
  for (const page of pages) {
    const keys = Object.keys(en).filter((k) => !k.startsWith('_') && page.prefixes.some((p) => k.startsWith(p)))
    const cell = (code) => `${keys.filter((k) => k in counts[code]).length}/${keys.length}`
    // A page is "translated" when its files and name key are set, and "partly" when the page list says so (some blocks stay English).
    const translated = page.files.length > 0 && typeof page.nameKey === 'string'
    const state = page.state ?? (translated ? 'translated' : 'English')
    lines.push(`| ${page.name} | ${keys.length} | ${cell('es')} | ${cell('pt')} | ${cell('fr')} | ${cell('de')} | ${state} |`)
    if (state !== 'translated') left.push(state === 'partly' ? `${page.name} (partly)` : page.name)
  }
  lines.push('', `To do (still English): ${left.join('; ')}.`)
  return lines
}
