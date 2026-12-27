import type { ChipResult, DtbFile, Partition, SystemResult } from './types'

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
