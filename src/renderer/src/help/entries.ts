/**
 * The Help entries as the window reads them (issue #361). The files are read as text at build time, and the same
 * reader as the tests checks them. If a file is wrong, `helpProblems` says where and the Help tab shows it.
 */
import { readHelpFiles, type HelpEntry } from '../../../core/help'
import { communityPageShown, COMMUNITY_PAGE_ID } from '../../../core/community-tools'
import rawList from '../../../../data/community-tools.json'

const files = import.meta.glob<string>('../../../../data/help/*.json', { eager: true, query: '?raw', import: 'default' })
const result = readHelpFiles(
  Object.entries(files).map(([path, text]) => ({ name: path.slice(path.lastIndexOf('/') + 1), text }))
)

// Help for the Community tools page is kept only while that page is shown (community-tools.ts).
const showCommunity = communityPageShown(rawList)
export const helpEntries: readonly HelpEntry[] = result.ok
  ? result.entries.filter((e) => showCommunity || e.where !== COMMUNITY_PAGE_ID)
  : []
/** Plain sentences, one per problem, when the files could not be read. Empty when they could. */
export const helpProblems: readonly string[] = result.ok ? [] : result.problems

export function entryById(id: string): HelpEntry | null {
  return helpEntries.find((e) => e.id === id) ?? null
}
