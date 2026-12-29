/**
 * The Help entries as the window reads them (issue #361). The files are read as text at build time, and the same
 * reader as the tests checks them. If a file is wrong, `helpProblems` says where and the Help tab shows it.
 */
import { readHelpFiles, type HelpEntry } from '../../../core/help'

const files = import.meta.glob<string>('../../../../data/help/*.json', { eager: true, query: '?raw', import: 'default' })
const result = readHelpFiles(
  Object.entries(files).map(([path, text]) => ({ name: path.slice(path.lastIndexOf('/') + 1), text }))
)

export const helpEntries: readonly HelpEntry[] = result.ok ? result.entries : []
/** Plain sentences, one per problem, when the files could not be read. Empty when they could. */
export const helpProblems: readonly string[] = result.ok ? [] : result.problems

export function entryById(id: string): HelpEntry | null {
  return helpEntries.find((e) => e.id === id) ?? null
}
