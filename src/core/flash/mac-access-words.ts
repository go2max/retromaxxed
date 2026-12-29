/**
 * The words and the one address for "Your Mac didn't let this app use the card" (issue 365). Pure: no imports from
 * Node, so the page can use it. The check that finds the problem is in mac-access.ts.
 */

/** The System Settings page for Removable Volumes. The only address the app opens for this; never one from a window. */
export const REMOVABLE_SETTINGS_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_RemovableVolume'

export const NOT_PERMITTED_TITLE = "Your Mac didn't let this app use the card."
export const NOT_PERMITTED_TEXT =
  "Your Mac didn't let this app use the card. Open System Settings, Privacy & Security, Files and Folders, turn on Removable Volumes for RK3326 Studio, then try again. Nothing was written."
export const NOT_PERMITTED_BUTTON = 'Open System Settings'
export const NOT_PERMITTED_HELP_ID = 'problem-mac-removable-volumes'

/** The text macOS shows under the removable-volume question (electron-builder.yml, extendInfo). */
export const REMOVABLE_USAGE_TEXT = 'RK3326 Studio reads and writes the SD cards you choose.'
