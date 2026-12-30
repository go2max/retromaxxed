import rulesData from '../../data/duplicate-rules.json'
import saveTypes from '../../data/save-types.json'
import libSource from '../../handheld/awk/duplicate-lib.awk?raw'
import groupsSource from '../../handheld/awk/duplicate-groups.awk?raw'
import { allConsoles } from './consoles'
import { ISO3_LANGUAGE_NAMES, LANGUAGE_CHOICES, LANGUAGE_CODES, LANGUAGE_NAMES_FULL } from './game-release'

// The handheld's copy of the duplicate rules. The rules themselves stay in data/duplicate-rules.json, the consoles in
// src/core/consoles.ts and the save types in data/save-types.json; this file writes them into the handheld app as awk
// tables at build time, so the handheld cannot keep its own list. test/handheld-duplicates.test.ts runs the same
// table of names through findDuplicates and through this awk, so the two cannot drift apart.

interface Rules {
  regionOrder: string[]
  regionCodes: Record<string, string>
  ignorableRegionCodes: string[]
  languages: string[]
}
const rules = rulesData as Rules

/** A string literal for awk: backslashes and quotes escaped. Text is UTF-8, which awk passes through as bytes. */
function awkString(text: string): string {
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** Letters with accents and the punctuation and symbols of the common blocks, as the Unicode rules see them. */
function unicodeMaps(): { lower: [string, string][]; fold: [string, string][] } {
  const lower: [string, string][] = []
  const fold: [string, string][] = []
  for (let cp = 0xc0; cp <= 0x24f; cp++) {
    const ch = String.fromCodePoint(cp)
    const lo = ch.toLowerCase()
    if (lo !== ch && lo.length === 1) lower.push([ch, lo])
    const nfd = lo.normalize('NFD')
    if (nfd.length > 1 && /^[a-z]$/.test(nfd[0]!) && /^\p{M}+$/u.test(nfd.slice(1))) fold.push([ch, nfd[0]!])
  }
  const blocks: [number, number][] = [[0xa0, 0xbf], [0xd7, 0xd7], [0xf7, 0xf7], [0x2000, 0x206f], [0x20a0, 0x20cf], [0x2100, 0x214f], [0x2190, 0x21ff], [0x2500, 0x27bf]]
  for (const [from, to] of blocks) {
    for (let cp = from; cp <= to; cp++) {
      const ch = String.fromCodePoint(cp)
      if (/^[\p{P}\p{S}]$/u.test(ch)) fold.push([ch, ' '])
    }
  }
  return { lower, fold }
}

/**
 * The tables the handheld's duplicate code reads, then the shared functions. Written as one awk text, to be placed
 * before any awk program that uses them.
 */
export function duplicateTablesAwk(): string {
  const out: string[] = ['# Tables: written from data/duplicate-rules.json, src/core/consoles.ts and data/save-types.json.', 'BEGIN {']
  for (const region of rules.regionOrder) out.push(`  RGN[${awkString(region.toLowerCase())}] = ${awkString(region)}`)
  // Language names: two-letter codes as No-Intro writes them, full names, and three-letter translation codes.
  for (const [code, name] of Object.entries(LANGUAGE_CODES)) out.push(`  LCODE[${awkString(code)}] = ${awkString(name)}`)
  for (const [lower, name] of Object.entries(LANGUAGE_NAMES_FULL)) out.push(`  LFULL[${awkString(lower)}] = ${awkString(name)}`)
  for (const [code, lower] of Object.entries(ISO3_LANGUAGE_NAMES)) out.push(`  ISO3[${awkString(code)}] = ${awkString(lower)}`)
  for (const [code, region] of Object.entries(rules.regionCodes)) out.push(`  CODE[${awkString(code)}] = ${awkString(region)}`)
  for (const code of rules.ignorableRegionCodes) out.push(`  ICODE[${awkString(code)}] = 1`)
  for (const language of rules.languages) out.push(`  LANG[${awkString(language.toLowerCase())}] = 1`)
  for (const info of allConsoles()) {
    const folder = info.folder.toLowerCase()
    out.push(`  EXTS[${awkString(folder)}] = ${awkString(info.extensions.join(' '))}`)
    if (info.arcade) out.push(`  ARC[${awkString(folder)}] = 1`)
  }
  for (const ext of saveTypes.extensions) out.push(`  SAVEEXT[${awkString(ext)}] = 1`)
  // The save patterns use \d, which awk does not have.
  saveTypes.patterns.forEach((p, i) => out.push(`  SAVEPAT[${i + 1}] = ${awkString(p.replace(/\\d/g, '[0-9]'))}`))
  const maps = unicodeMaps()
  for (const [ch, lo] of maps.lower) out.push(`  LOWER[${awkString(ch)}] = ${awkString(lo)}`)
  for (const [ch, base] of maps.fold) out.push(`  FOLD[${awkString(ch)}] = ${awkString(base)}`)
  out.push('}', '')
  return out.join('\n') + libSource.replace(/\n+$/, '') + '\n'
}

/** The language names a person can choose, as the handheld's list (one shell array, written into the screens). */
export function duplicateLanguagesShell(): string {
  return `DUP_LANGUAGES=(${LANGUAGE_CHOICES.map((l) => `'${l.replace(/'/g, "'\\''")}'`).join(' ')})`
}

/** The grouping program: reads the index's "G" rows, writes the groups (see its header). */
export function duplicateGroupsAwk(): string {
  return groupsSource.replace(/\n+$/, '') + '\n'
}

/** A shell variable holding awk text, written as one quoted heredoc (nothing in it is expanded by the shell). */
function heredocVariable(name: string, text: string): string {
  const end = `RK3326_STUDIO_EOF_${name}`
  if (text.split('\n').includes(end)) throw new Error(`${name} contains its own end marker.`)
  return `${name}=$(cat <<'${end}'\n${text.replace(/\n+$/, '')}\n${end}\n)`
}

/** The shell definitions for the app and the boot script: the tables (with the shared functions), and the grouping program. */
export function duplicateAwkDefinitions(): string {
  return [heredocVariable('DUP_TABLES_AWK', duplicateTablesAwk()), heredocVariable('DUP_GROUPS_AWK', duplicateGroupsAwk())].join('\n')
}

/** The region names as a shell array, in the default order (the picker lists them). */
export function duplicateRegionsShell(): string {
  return `DUP_REGIONS=(${rules.regionOrder.map((r) => `'${r.replace(/'/g, "'\\''")}'`).join(' ')})`
}
