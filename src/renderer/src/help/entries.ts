/**
 * The Help entries as the window reads them (issue #361). The files are read as text at build time, and the same
 * reader as the tests checks them. If a file is wrong, `helpProblems` says where and the Help tab shows it.
 */
import { readHelpFiles, type HelpEntry } from '../../../core/help'
import { isHelpTab } from '../../../core/help-pages'

const files = import.meta.glob<string>('../../../../data/help/*.json', { eager: true, query: '?raw', import: 'default' })
const toolModules = import.meta.glob<{ tool: { id: string } }>('../tools/*/tool.tsx', { eager: true })

/** The ids of the tools in the Tools tab. Each tool.tsx declares one. */
export const HELP_TOOL_IDS: readonly string[] = Object.values(toolModules).map((m) => m.tool.id)

const result = readHelpFiles(
  Object.entries(files).map(([path, text]) => ({ name: path.slice(path.lastIndexOf('/') + 1), text }))
)

export const helpEntries: readonly HelpEntry[] = result.ok ? result.entries : []
/** Plain sentences, one per problem, when the files could not be read. Empty when they could. */
export const helpProblems: readonly string[] = result.ok ? [] : result.problems

/** True when "Open this page in the app" can open this id: a tab of the card, or a tool. */
export function canOpenPage(id: string): boolean {
  return isHelpTab(id) || HELP_TOOL_IDS.includes(id)
}

export function entryById(id: string): HelpEntry | null {
  return helpEntries.find((e) => e.id === id) ?? null
}
