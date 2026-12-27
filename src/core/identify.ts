import { SCREENS, type ScreenEntry, type ScreenTable } from './screens'
import type { CardLayout, ChipResult, DtbFile, Partition, ScreenResult, SystemResult } from './types'

const OTHER_CHIPS: [RegExp, string][] = [
  [/^allwinner,/, 'an Allwinner chip'],
  [/^rockchip,rk3128/, 'a Rockchip RK3128'],
  [/^rockchip,rk3566/, 'a Rockchip RK3566'],
  [/^(mediatek|hichip),/, 'a different chip']
]

type Vote = { chip: 'rk3326' } | { chip: 'other'; found: string } | null

function vote(dtb: DtbFile): Vote {
  // PX30 is the RK3326's sibling. Some RK3326 device files use either name.
  if (dtb.compatible.some((c) => /^rockchip,(rk3326|px30)(-|$)/.test(c))) return { chip: 'rk3326' }
  for (const c of dtb.compatible) {
    const match = OTHER_CHIPS.find(([pattern]) => pattern.test(c))
    if (match) return { chip: 'other', found: match[1] }
  }
  return null
}

/**
 * Works out which chip a card was made for (issue #113).
 * This describes the card, not the handheld: someone may have flashed the wrong card.
 */
export function identifyChip(dtbs: DtbFile[]): ChipResult {
  if (dtbs.length === 0) {
    return { chip: 'unknown', found: null, evidence: ['No hardware files (.dtb) were found on the card.'] }
  }
  // Prefer the file the card actually starts with. Fall back to all of them.
  const active = dtbs.filter((d) => d.active)
  const considered = active.length > 0 ? active : dtbs
  const votes = considered.map((dtb) => ({ dtb, vote: vote(dtb) }))
  const known = votes.filter((v) => v.vote !== null)
  const answers = new Set(known.map((v) => v.vote!.chip))

  if (answers.size === 1) {
    const first = known[0]!
    const evidence = known.slice(0, 3).map((v) => `${v.dtb.name} declares ${v.dtb.compatible.join(', ')}.`)
    return first.vote!.chip === 'rk3326'
      ? { chip: 'rk3326', found: null, evidence }
      : { chip: 'other', found: (first.vote as { found: string }).found, evidence }
  }
  return {
    chip: 'unknown',
    found: null,
    evidence: [
      answers.size > 1
        ? 'The hardware files on this card name different chips.'
        : 'The hardware files could not be read, or name a chip we do not know yet.'
    ]
  }
}

/** Names seen on EmuELEC-type clones. Source: https://handhelds.wiki/R36S_Clones */
const CLONE_DTBS = new Set(['rk3326-evb-lp3-v12-linux.dtb', 'rf3536k4ka.dtb', 'rf3536k3ka.dtb'])

export function findCloneHint(dtbs: DtbFile[]): string | null {
  const hit = dtbs.find((d) => CLONE_DTBS.has(d.name.toLowerCase()))
  return hit
    ? `${hit.name} is a file usually seen on "EmuELEC-type" clones. Standard ArkOS images may not start on this handheld.`
    : null
}

/** Broad family only. ArkOS and its successors look alike from the parts of the card a computer can open (issue #6). */
export function identifySystem(partitions: Partition[], hasBootIni: boolean): SystemResult {
  const labels = partitions.flatMap((p) => (p.label ? [p.label.toUpperCase()] : []))
  const emuelec = labels.find((l) => l === 'EMUELEC' || l === 'EEROMS')
  if (emuelec) return { family: 'emuelec-family', evidence: [`The card has a partition named ${emuelec}.`] }
  if (labels.includes('EASYROMS') && hasBootIni) {
    return {
      family: 'arkos-family',
      evidence: ['The card has an EASYROMS partition and starts from boot.ini.']
    }
  }
  return { family: 'unknown', evidence: ['The card does not match a layout we recognise.'] }
}

/** Finds the .dtb files named on boot.ini's active (not commented-out) lines. */
export function dtbsNamedInBootIni(text: string): Set<string> {
  const names = new Set<string>()
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue
    for (const match of line.matchAll(/([\w.+-]+\.dtb)\b/gi)) names.add(match[1]!.toLowerCase())
  }
  return names
}

/**
 * Which screen the card's start-up files drive. Only files in use count, when boot.ini names any that exist.
 * A file that isn't in use never decides the result, even if it names a screen (many cards carry spare files).
 */
export function identifyScreen(dtbs: DtbFile[], screens: ScreenTable = SCREENS): ScreenResult {
  const active = dtbs.filter((d) => d.active)
  const considered = active.length > 0 ? active : dtbs
  const scope = active.length > 0 ? 'in use' : 'on this card'
  const matches = considered.flatMap((dtb) => {
    const entry = dtb.screenKey ? screens.get(dtb.screenKey) : undefined
    return entry ? [{ dtb, entry }] : []
  })
  const distinct = new Set(matches.map((m) => m.dtb.screenKey))

  if (distinct.size === 0) {
    const anyKey = considered.some((d) => d.screenKey !== null)
    return {
      status: 'unknown',
      panel: null,
      models: [],
      mayBeClone: false,
      evidence: [
        anyKey
          ? `The hardware files ${scope} match no screen we know yet.`
          : `None of the hardware files ${scope} has a start-up sequence we can read.`
      ]
    }
  }
  if (distinct.size > 1) {
    return {
      status: 'conflict',
      panel: null,
      models: [],
      mayBeClone: false,
      evidence: [
        `The hardware files ${scope} hold start-up commands for different screens.`,
        ...matches.slice(0, 3).map((m) => screenSentence(m.dtb.name, m.entry))
      ]
    }
  }
  const entry = matches[0]!.entry
  return {
    status: 'known',
    panel: entry.panel,
    models: [...entry.models],
    mayBeClone: entry.clone,
    evidence: matches.slice(0, 3).map((m) => screenSentence(m.dtb.name, m.entry))
  }
}

function screenSentence(name: string, entry: ScreenEntry): string {
  return entry.panel
    ? `${name} holds the start-up commands for ${entry.panel}.`
    : `${name} holds the start-up commands for a screen with no panel number.`
}

/** A clone hint from the screen, when every handheld known to use it is a clone. */
export function screenCloneHint(screen: ScreenResult): string | null {
  if (screen.status !== 'known' || screen.models.length === 0) return null
  if (!screen.models.every((m) => /\bclone\b/i.test(m))) return null
  return `This screen is used in ${screen.models.join(', ')}, a clone. Standard ArkOS images may not start on this handheld.`
}

/**
 * Describes what the card holds, from what was found on it: a start-up partition and a games partition.
 * Call it with the results of findBootPartition and findGamesPartition.
 */
export function identifyLayout(hasStartUp: boolean, hasGames: boolean): CardLayout {
  if (hasStartUp && hasGames) return 'system-and-games'
  if (hasStartUp) return 'system-only'
  if (hasGames) return 'games-only'
  return 'unknown'
}
