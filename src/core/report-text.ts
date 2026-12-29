import type { CardLayout, CardReport, ConsoleSummary, DtbFile, Partition } from './types'
import { systemNameLine } from './system-name'

/** Characters allowed in a label or file name shown in the report. Anything else becomes "?". */
const UNSAFE = /[^A-Za-z0-9 ._()+-]/g
/** Longest computer description kept. */
const MAX_COMPUTER_CHARS = 60
/** Consoles per line in the games list. */
const CONSOLES_PER_LINE = 6
/** Longest line before a list of models wraps. */
const WRAP_AT = 96

function safe(text: string): string {
  return text.replace(UNSAFE, '?')
}

function formatBytes(bytes: number | null): string {
  if (bytes === null) return 'size unknown'
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`
  return `${Math.round(bytes / 1e6)} MB`
}

/** The card's size. Uses the size given, else the sum of its partitions' sizes. */
function cardSize(partitions: Partition[], given: number | null | undefined): string {
  const summed = partitions.some((p) => p.size === null) ? null : partitions.reduce((n, p) => n + (p.size ?? 0), 0)
  const bytes = given === undefined ? summed : given
  if (bytes === null) return 'Card size: unknown'
  return `Card size: about ${Math.round(bytes / 1e9)} GB`
}

function partitionLine(p: Partition): string {
  const label = p.label ? safe(p.label) : '(no label)'
  const format = p.filesystem ? safe(p.filesystem) : 'format unknown'
  return `  ${label}, ${format}, ${formatBytes(p.size)}, ${p.mountPath ? 'readable' : 'not readable'}`
}

function dtbLines(dtb: DtbFile): string[] {
  const state = dtb.active ? 'in use' : 'not in use'
  const sha = dtb.sha256 ? dtb.sha256.slice(0, 16) : 'none'
  const screen = dtb.screenKey ? dtb.screenKey.slice(0, 16) : 'none'
  const readable = dtb.readable ? '' : ' (could not be read)'
  return [`  ${safe(dtb.name)} (${state})${readable}`, `    sha256 ${sha}, screen key ${screen}`]
}

/** Joins items with commas, starting a new line before the line gets too long. */
function wrapList(prefix: string, items: string[]): string[] {
  const indent = ' '.repeat(prefix.length)
  const lines: string[] = []
  let line = ''
  for (const item of items) {
    if (line === '') line = `${prefix}${item}`
    else if (line.length + 2 + item.length > WRAP_AT) {
      lines.push(`${line},`)
      line = `${indent}${item}`
    } else line += `, ${item}`
  }
  if (line !== '') lines.push(line)
  return lines
}

function consoleLines(consoles: ConsoleSummary[]): string[] {
  if (consoles.length === 0) return ['Games: none in the known console folders.']
  const total = consoles.reduce((n, c) => n + c.games, 0)
  const lines = [`Games: ${total} in ${consoles.length} console folders.`]
  for (let i = 0; i < consoles.length; i += CONSOLES_PER_LINE) {
    const row = consoles.slice(i, i + CONSOLES_PER_LINE).map((c) => `${c.folder} ${c.games}`)
    lines.push(`  ${row.join(', ')}`)
  }
  return lines
}

const LAYOUT_TEXT: Record<CardLayout, string> = {
  'system-and-games': 'start-up files and games on this card',
  'system-only': 'start-up files only (games are on another card)',
  'games-only': 'games only (a second card)',
  unknown: 'unknown'
}

/**
 * A plain-text summary to paste when asking for help. Holds no game names, paths, drive serials or user names.
 * Labels and file names keep only letters, digits and " ._()+-"; anything else shows as "?".
 */
export function reportText(
  report: CardReport,
  info: { appVersion: string; computer: string; cardSize?: number | null }
): string {
  const lines: string[] = []
  if (report.isSample) lines.push('This is the sample card: made-up data for trying the app, not a real card.')
  lines.push(`RK3326 Studio ${safe(info.appVersion)} card report`)
  lines.push(`Computer: ${safe(info.computer.slice(0, MAX_COMPUTER_CHARS))}`)
  lines.push(cardSize(report.partitions, info.cardSize))

  lines.push('Partitions:')
  if (report.partitions.length === 0) lines.push('  none found')
  for (const p of report.partitions) lines.push(partitionLine(p))

  const chip = report.chip
  lines.push(
    `Chip: ${chip.chip === 'rk3326' ? 'RK3326' : chip.chip === 'other' ? (chip.found ?? 'a different chip') : 'unknown'}`
  )

  const screen = report.screen
  if (screen.status === 'known') {
    lines.push(`Screen: ${screen.panel ?? 'no panel number'} (known)`)
    if (screen.models.length > 0) lines.push(...wrapList('Used by: ', screen.models))
    if (screen.mayBeClone) lines.push('Clones among these: yes')
  } else if (screen.status === 'conflict') {
    lines.push('Screen: the hardware files disagree')
  } else {
    lines.push('Screen: unknown')
  }

  lines.push(`System: ${report.system.family === 'arkos-family' ? 'ArkOS family' : report.system.family === 'emuelec-family' ? 'EmuELEC family' : 'unknown'}`)
  if (report.systemName) {
    lines.push(`Named as: ${systemNameLine(report.systemName)}`)
    for (const e of report.systemName.evidence) lines.push(`  ${e}`)
    lines.push('Version: not read (it is on the Linux part of the card, which this computer can\'t read)')
  }
  lines.push(`Layout: ${LAYOUT_TEXT[report.layout]}`)
  if (report.cloneHint) lines.push(`Clone hint: ${report.cloneHint}`)
  if (report.board) {
    const b = report.board
    const answer = b.answer === 'known' ? `Known board: ${b.board}` : b.answer === 'likely-clone' ? 'Likely a clone' : b.answer === 'blank' ? "Can't tell: blank card" : "Can't tell"
    lines.push(`Board: ${answer}`)
    if (b.basedOn.length > 0) lines.push(`  Based on: ${b.basedOn.join(', ')}`)
    for (const e of b.evidence) lines.push(`  ${e}`)
    if (b.speakerWarning) lines.push(`  ${b.speakerWarning}`)
  }

  if (report.dtbs.length === 0) lines.push('Hardware files: none found')
  else {
    lines.push('Hardware files:')
    for (const dtb of report.dtbs) lines.push(...dtbLines(dtb))
  }

  lines.push(...consoleLines(report.consoles))
  for (const note of report.notes) lines.push(`Note: ${note}`)
  return lines.join('\n') + '\n'
}
