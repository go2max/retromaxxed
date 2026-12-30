/*
 * What a game's release says about itself: its languages, region and version (issue #382). Two sources, kept apart:
 *
 * - The file name, read with the public naming conventions: No-Intro (https://wiki.no-intro.org/index.php?title=Naming_Convention)
 *   and Redump (http://redump.org/faq/). Languages are two-letter codes in parentheses ("(En,Fr,De)"), or full names;
 *   a translation tag "[T+Eng]" gives English; "(Rev 1)", "(v1.1)", "(Build 0412)", "(Beta 2)" give the version.
 * - The game itself, from a few bytes of its header, read by the same ByteSource the header reader uses. Only the
 *   layouts listed below are read; each one must pass a check the header reader already makes, or the answer is "not read".
 *
 * A region is not a language: a USA mark alone gives no language. Name and game may disagree; both are kept and shown.
 * Header text is untrusted and is never shown as a value here, only the codes it maps to.
 *
 * Layouts: Pan Docs (Game Boy: mask ROM version 0x14C, destination 0x14A), GBATEK (GBA software version 0xBC, DS ROM
 * version 0x1E), SNESdev wiki (country code and version at header +0x19 and +0x1B), Sega Mega Drive header notes
 * (serial "GM xxxxxxxx-yy" at 0x180, region letters at 0xF0). Not done here: PS1 (needs the ISO directory), PSP, NES.
 */

import { discIdOf, readDiscBoot, regionOfDiscId } from './ps1-disc'
import { regionsOf } from './region-names'
import {
  readDs,
  readGameBoy,
  readGba,
  readMegaDrive,
  readSnes,
  type ByteSource,
  type InnerResult
} from './rom-header'

/** Language codes used in file names, with the English name shown to the person. */
export const LANGUAGE_CODES: Record<string, string> = {
  En: 'English',
  Ja: 'Japanese',
  Fr: 'French',
  De: 'German',
  Es: 'Spanish',
  It: 'Italian',
  Nl: 'Dutch',
  Pt: 'Portuguese',
  Sv: 'Swedish',
  No: 'Norwegian',
  Da: 'Danish',
  Fi: 'Finnish',
  Zh: 'Chinese',
  Ko: 'Korean',
  Ru: 'Russian',
  Pl: 'Polish',
  Hu: 'Hungarian',
  Cs: 'Czech',
  El: 'Greek',
  Ar: 'Arabic',
  Ca: 'Catalan',
  Tr: 'Turkish',
  Ro: 'Romanian',
  He: 'Hebrew',
  Th: 'Thai',
  Vi: 'Vietnamese',
  Id: 'Indonesian',
  Uk: 'Ukrainian',
  Hi: 'Hindi',
  Ga: 'Irish',
  Hr: 'Croatian',
  Sk: 'Slovak',
  Sl: 'Slovenian',
  Sr: 'Serbian',
  Bg: 'Bulgarian',
  Ms: 'Malay'
}

/** Full language names as some sets write them. Matched without case. */
const LANGUAGE_NAMES = new Map<string, string>(
  Object.values(LANGUAGE_CODES).map((name) => [name.toLowerCase(), name])
)
LANGUAGE_NAMES.set('zh-hant', 'Chinese')
LANGUAGE_NAMES.set('zh-hans', 'Chinese')

/** The language names a person can choose, in the order of the code list. Each is the name a file name's tags give. */
/** Lower-case full name (and the Chinese script tags) to the name shown: what a file name's full language names give. */
export const LANGUAGE_NAMES_FULL: Record<string, string> = Object.fromEntries(LANGUAGE_NAMES)

export const LANGUAGE_CHOICES: string[] = [...new Set(Object.values(LANGUAGE_CODES))]

/** The language a computer's locale (such as "fr-FR") most likely means, as LANGUAGE_CHOICES names it, or null. */
export function languageForLocale(locale: string | null | undefined): string | null {
  if (typeof locale !== 'string') return null
  const match = /^([a-z]{2})(?=[-_.@]|$)/i.exec(locale.trim())
  if (!match) return null
  const code = match[1]![0]!.toUpperCase() + match[1]![1]!.toLowerCase()
  return LANGUAGE_CODES[code] ?? null
}

/** What a file name says. Empty lists and nulls mean the name does not say. */
export interface NameFacts {
  /** English names, in the order written, without repeats. */
  languages: string[]
  /** Regions named in parentheses, as tag-rules reads them. */
  regions: string[]
  /** "Rev 1", "Rev A": the revision as written. */
  revision: string | null
  /** "v1.1" or "Version 1.1" as written, shown as "v1.1". */
  version: string | null
  /** "Build 0412" as written, shown as "Build 0412". */
  build: string | null
  /** "Beta", "Beta 2": shown as written. */
  beta: string | null
  /** The language of a translation tag such as "[T+Eng]", when there is one. */
  translation: string | null
}

function languageOfToken(token: string): string | null {
  const t = token.trim()
  if (!t) return null
  // Two-letter codes are written with a capital and a small letter, as No-Intro writes them.
  const code = /^[A-Z][a-z]$/.test(t) ? LANGUAGE_CODES[t] : undefined
  if (code) return code
  return LANGUAGE_NAMES.get(t.toLowerCase()) ?? null
}

/** Reads the name of one file. Pure: no file is opened. */
export function nameFactsOf(fileName: string): NameFacts {
  const languages: string[] = []
  const add = (name: string | null) => {
    if (name && !languages.includes(name)) languages.push(name)
  }
  let revision: string | null = null
  let version: string | null = null
  let build: string | null = null
  let beta: string | null = null
  for (const group of fileName.matchAll(/\(([^()]*)\)/g)) {
    const text = group[1]!.trim()
    const rev = /^Rev\s+([0-9A-Za-z.]+)$/i.exec(text)
    if (rev) revision = `Rev ${rev[1]}`
    const ver = /^(?:v|Version\s+)(\d[\w.]*)$/i.exec(text)
    if (ver) version = `v${ver[1]}`
    const bld = /^Build\s+([0-9A-Za-z.-]+)$/i.exec(text)
    if (bld) build = `Build ${bld[1]}`
    const bet = /^Beta(?:\s+\d+)?$/i.exec(text)
    if (bet) beta = text
    // A language group is only the tokens that are languages. "(USA)" has none.
    for (const part of text.split(',')) add(languageOfToken(part))
  }
  let translation: string | null = null
  for (const group of fileName.matchAll(/\[T[+-]?([A-Za-z]{3,})\]/g)) {
    const name = LANGUAGE_NAMES.get(englishNameOfIso3(group[1]!))
    if (name) {
      translation = name
      add(name)
    }
  }
  return { languages, regions: regionsOf(fileName), revision, version, build, beta, translation }
}

/** Three-letter codes that translation tags use, as the English name in lower case. */
export const ISO3_LANGUAGE_NAMES: Record<string, string> = {
  eng: 'english',
  fre: 'french',
  fra: 'french',
  ger: 'german',
  deu: 'german',
  spa: 'spanish',
  ita: 'italian',
  jpn: 'japanese',
  por: 'portuguese',
  kor: 'korean',
  chi: 'chinese',
  rus: 'russian'
}

/** "Eng" -> "english", the key of a language name, for the three-letter names translation tags use. */
function englishNameOfIso3(code: string): string {
  return ISO3_LANGUAGE_NAMES[code.toLowerCase()] ?? code.toLowerCase()
}

/** What the game's own header says. Each field null means the header did not say it, or did not pass its check. */
export interface GameRelease {
  /** Region named by the header, as the person reads it (for example "Japan", "USA"). */
  region: string | null
  /** The header's version byte, shown as "Rev N". */
  revision: string | null
  /** The game code or serial the header gives, when it has one (text from the file, shown as data). */
  code: string | null
}

const NONE: GameRelease = { region: null, revision: null, code: null }

const SNES_COUNTRY: Record<number, string> = {
  0x00: 'Japan',
  0x01: 'USA and Canada',
  0x02: 'Europe',
  0x03: 'Sweden',
  0x04: 'Finland',
  0x05: 'Denmark',
  0x06: 'France',
  0x07: 'Netherlands',
  0x08: 'Spain',
  0x09: 'Germany',
  0x0a: 'Italy',
  0x0b: 'China and Hong Kong',
  0x0c: 'Indonesia',
  0x0d: 'South Korea'
}

const MEGA_DRIVE_REGION: Record<string, string> = { J: 'Japan', U: 'USA', E: 'Europe' }

function rev(n: number): string {
  return `Rev ${n}`
}

/** The console folders whose release is read from the header (see gameReleaseOf). */
export const RELEASE_FOLDERS: ReadonlySet<string> = new Set(['gb', 'gbc', 'gba', 'snes', 'sfc', 'megadrive', 'genesis', 'nds', 'psx'])

/**
 * Reads the region and version from a game's header, by its console folder. Uses the existing header readers to
 * decide whether a header is there and passes its check; then reads only the extra bytes. A header that fails is
 * "not read" (every field null), never a guess.
 */
export async function gameReleaseOf(folder: string, src: ByteSource): Promise<GameRelease> {
  const key = folder.toLowerCase()
  if (key === 'gb' || key === 'gbc') {
    if (!(await passes(readGameBoy(src)))) return NONE
    const h = await src.read(0x14a, 0x3)
    if (h.length < 3) return NONE
    const destination = h[0]!
    return {
      region: destination === 0 ? 'Japan' : destination === 1 ? 'Outside Japan' : null,
      revision: rev(h[2]!),
      code: null
    }
  }
  if (key === 'gba') {
    if (!(await passes(readGba(src)))) return NONE
    const h = await src.read(0xac, 0x20)
    if (h.length < 0x11) return NONE
    const letter = String.fromCharCode(h[0x3]!)
    return {
      region: regionOfLetter(letter),
      revision: rev(h[0xbc - 0xac]!),
      code: null
    }
  }
  if (key === 'snes' || key === 'sfc') {
    if (!(await passes(readSnes(src)))) return NONE
    const copier = src.size % 1024 === 512 ? 512 : 0
    // readSnes has already found exactly one header that passes. This finds the same one, with its map bit.
    for (const [at, map] of [
      [0x7fc0, 0],
      [0xffc0, 1]
    ] as const) {
      if (src.size < copier + at + 0x20) continue
      const h = await src.read(copier + at, 0x20)
      const complement = h.readUInt16LE(0x1c)
      const checksum = h.readUInt16LE(0x1e)
      const passesCheck = ((complement + checksum) & 0xffff) === 0xffff && ((h[0x15] ?? 0) & 1) === map
      if (h.length === 0x20 && passesCheck) {
        const country = SNES_COUNTRY[h[0x19]!]
        return { region: country ?? null, revision: rev(h[0x1b]!), code: null }
      }
    }
    return NONE
  }
  if (key === 'megadrive' || key === 'genesis') {
    if (!(await passes(readMegaDrive(src)))) return NONE
    const serial = (await src.read(0x180, 0x10)).toString('latin1')
    const m = /^GM ([0-9A-Z]{8})-(\d{2})/.exec(serial)
    // The region field is padded with spaces or zeros; only what is left is read.
    const letters = (await src.read(0x1f0, 0x10)).toString('latin1').replace(/[\0 ]+$/, '').trim()
    const region = letters.length === 1 ? (MEGA_DRIVE_REGION[letters] ?? null) : null
    return { region, revision: m ? `Rev ${Number(m[2])}` : null, code: m ? m[1]! : null }
  }
  if (key === 'psx') {
    // The disc id is the boot program's name in SYSTEM.CNF. Its first four letters say the region it was sold for.
    const id = discIdOf(await readDiscBoot(src))
    return id === null ? NONE : { region: regionOfDiscId(id), revision: null, code: id }
  }
  if (key === 'nds') {
    if (!(await passes(readDs(src)))) return NONE
    const h = await src.read(0x1e, 1)
    if (h.length < 1) return NONE
    return { region: null, revision: rev(h[0]!), code: null }
  }
  return NONE
}

async function passes(result: Promise<InnerResult>): Promise<boolean> {
  return (await result).state === 'read'
}

function regionOfLetter(letter: string): string | null {
  const map: Record<string, string> = { J: 'Japan', U: 'USA', E: 'Europe', P: 'Europe', W: 'World' }
  return map[letter.toUpperCase()] ?? null
}

/** Two facts with the place each came from, for the details and the suggestion. */
export interface ReleaseFacts {
  name: NameFacts
  game: GameRelease
}

/** Name and game together. Keeps both: a disagreement is shown, never settled here. */
export function releaseFactsOf(fileName: string, game: GameRelease): ReleaseFacts {
  return { name: nameFactsOf(fileName), game }
}

/** The three lines of the details. Each names where its words came from; "not stated" when neither source says. */
export interface FactLines {
  language: string
  region: string
  version: string
}

/** Joins what the name and the game each say. Equal values are shown once; a disagreement shows both. */
function sideBySide(fromName: string | null, fromGame: string | null): string {
  if (fromName && fromGame) {
    if (fromName.toLowerCase() === fromGame.toLowerCase()) return `${fromName} (from the name and from the game itself)`
    return `${fromName} (from the name) · ${fromGame} (from the game itself)`
  }
  if (fromName) return `${fromName} (from the name)`
  if (fromGame) return `${fromGame} (from the game itself)`
  return 'not stated'
}

/**
 * The words shown in the details. Language comes only from the name: a game's header is not read for it. Region and
 * version come from both, and both are shown when they disagree. Nothing is settled here.
 */
export function factLines(facts: ReleaseFacts): FactLines {
  const languages = facts.name.languages
  const language = sideBySide(languages.length ? languages.join(', ') : null, null)
  const regions = facts.name.regions
  const region = sideBySide(regions.length ? regions.join(', ') : null, facts.game.region)
  const nameVersion = facts.name.revision ?? facts.name.version ?? facts.name.build
  return { language, region, version: sideBySide(nameVersion, facts.game.revision) }
}
