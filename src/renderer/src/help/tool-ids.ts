/**
 * The ids of the tools in the Tools tab (issue #361). Kept apart from entries.ts: tools import the Help word card,
 * which imports entries.ts, so reading the tools from there would make a loop that loads nothing.
 */
import { isHelpTab } from '../../../core/help-pages'
import { isSettingsPage } from '../../../core/settings-parts'

const toolModules = import.meta.glob<{ tool: { id: string } }>('../tools/*/tool.tsx', { eager: true })

/** The ids of the tools in the Tools tab. Each tool.tsx declares one. */
export const HELP_TOOL_IDS: readonly string[] = Object.values(toolModules).map((m) => m.tool.id)

/** True when "Open this page in the app" can open this id: a tab of the card, a tool, or a part of Settings. */
export function canOpenPage(id: string): boolean {
  return isHelpTab(id) || HELP_TOOL_IDS.includes(id) || isSettingsPage(id)
}
