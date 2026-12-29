/**
 * Small window events the Help pieces use (issue #361). Nothing else is passed: an entry id or a page id, never a path.
 */
export const OPEN_HELP = 'studio:open-help'
export const OPEN_PAGE = 'studio:open-page'

/** Opens the Help tab, on the list or on one entry. */
export function openHelp(id?: string): void {
  window.dispatchEvent(new CustomEvent(OPEN_HELP, { detail: { id: id ?? null } }))
}

/** Opens a page of the app (a card tab or a tool) from the Help tab. */
export function openPage(id: string): void {
  window.dispatchEvent(new CustomEvent(OPEN_PAGE, { detail: id }))
}
