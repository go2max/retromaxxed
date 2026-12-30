/**
 * Opens an outside link from a Help entry in the browser (issue #361). Only an address on the allow list in
 * src/core/help.ts is opened. The window sends the address text; nothing else is read from it.
 */
import { shell } from 'electron'
import { isAllowedHelpLink } from '../core/help'

export async function openHelpLink(url: unknown): Promise<boolean> {
  if (!isAllowedHelpLink(url)) return false
  // Opens the parsed address, so what is checked is what the browser gets.
  await shell.openExternal(new URL(url).href)
  return true
}
