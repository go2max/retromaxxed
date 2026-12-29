import type { LogFile, LogLine, LogReport } from '../../core/types'

/** Lines shown per log before "Show more". */
export const LINE_STEP = 300

/** Every log for the card and every log opened from the computer, newest first. An opened log replaces one with the same id. */
export function combineLogs(report: LogReport | null, opened: LogFile[]): LogFile[] {
  const byId = new Map<string, LogFile>()
  for (const log of report?.logs ?? []) byId.set(log.id, log)
  for (const log of opened) byId.set(log.id, log)
  return [...byId.values()].sort((a, b) => (b.modified ?? 0) - (a.modified ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/** The lines that pass the "Only problems" box and the search. Returns the same array when neither is on. */
export function visibleLines(log: LogFile, onlyProblems: boolean, query: string): LogLine[] {
  const needle = query.trim().toLowerCase()
  if (!onlyProblems && !needle) return log.lines
  return log.lines.filter(
    (line) => (!onlyProblems || line.level !== null) && (!needle || line.text.toLowerCase().includes(needle))
  )
}

export interface FindingSource {
  log: LogFile
  lines: number[]
}

/** One problem, with the same rule from several logs merged into one entry. */
export interface MergedFinding {
  ruleId: string
  title: string
  meaning: string
  fixes: string[]
  goTo: 'backup' | 'games' | null
  count: number
  sources: FindingSource[]
}

export function mergeFindings(logs: LogFile[]): MergedFinding[] {
  const byRule = new Map<string, MergedFinding>()
  for (const log of logs) {
    for (const finding of log.findings) {
      let merged = byRule.get(finding.ruleId)
      if (!merged) {
        merged = {
          ruleId: finding.ruleId,
          title: finding.title,
          meaning: finding.meaning,
          fixes: finding.fixes,
          goTo: finding.goTo,
          count: 0,
          sources: []
        }
        byRule.set(finding.ruleId, merged)
      }
      merged.count += finding.count
      merged.sources.push({ log, lines: finding.lines })
    }
  }
  return [...byRule.values()]
}

/** "2 errors, 1 warning", or a plain "No errors or warnings". */
export function countsText(log: LogFile): string {
  const parts: string[] = []
  if (log.errors > 0) parts.push(`${log.errors.toLocaleString()} ${log.errors === 1 ? 'error' : 'errors'}`)
  if (log.warnings > 0) parts.push(`${log.warnings.toLocaleString()} ${log.warnings === 1 ? 'warning' : 'warnings'}`)
  return parts.length > 0 ? parts.join(', ') : 'No errors or warnings'
}

/** A stable id for a line's element, so a line link can find it. */
export function lineDomId(logId: string, n: number): string {
  let hash = 5381
  for (let i = 0; i < logId.length; i++) hash = ((hash * 33) ^ logId.charCodeAt(i)) >>> 0
  return `log-${hash.toString(36)}-${n}`
}
