/**
 * Reads one connected handheld for "Play together", over the same SSH link the Wi-Fi saves tool uses (src/main/tools/
 * handheld-wifi-saves.ts). Read only: the handheld's files are read and hashed, never changed. Each call has its own
 * time limit in the link. A handheld that does not answer gives one plain sentence, never a guess.
 */
import { EMULATORS_FILE, MAX_EMULATORS_BYTES, parseEmulators } from './emulator-file'
import type { GameReading, SideReading, WifiReading } from './play-together'
import { MAX_WIFI_CHECK_BYTES, parseWifiCheck, wifiView } from './wifi-check'
import type { GameChoice } from './play-together-card'
import type { Link } from './handheld-wifi-saves'

/** The handheld's own folders, as the Wi-Fi saves tool names them. */
export const REMOTE_ROOTS = ['/roms', '/roms2'] as const
const APP_FOLDER = 'rk3326-studio'
const HELPER_MAX_BYTES = 4096
export const NO_ANSWER = "The handheld didn't answer. Check it is on and on the same Wi-Fi, then try again."

export type RemoteSide = { ok: true; side: SideReading } | { ok: false; message: string }

/** Reads the handheld's list, Wi-Fi check, start time and the game's checksum. A link that drops is "no answer". */
export async function readHandheldSide(link: Link, choice: GameChoice, signal: AbortSignal, roots: readonly string[] = REMOTE_ROOTS): Promise<RemoteSide> {
  const emulators = await readFirst(link, `${APP_FOLDER}/${EMULATORS_FILE}`, MAX_EMULATORS_BYTES, signal, roots)
  if (!emulators.ok && (emulators.reason === 'link' || emulators.reason === 'stopped')) return { ok: false, message: NO_ANSWER }
  const core: SideReading['core'] = !emulators.ok
    ? { kind: emulators.reason === 'gone' ? 'missing' : 'unreadable' }
    : (() => {
        const read = parseEmulators(emulators.data.toString('utf8'))
        return read.kind === 'file' ? { kind: 'file' as const, entries: read.entries } : { kind: 'unreadable' as const }
      })()

  const wifiFile = await readFirst(link, `${APP_FOLDER}/wifi-check.txt`, MAX_WIFI_CHECK_BYTES, signal, roots)
  if (!wifiFile.ok && (wifiFile.reason === 'link' || wifiFile.reason === 'stopped')) return { ok: false, message: NO_ANSWER }
  const helper = await readFirst(link, `${APP_FOLDER}/helper.json`, HELPER_MAX_BYTES, signal, roots)
  if (!helper.ok && (helper.reason === 'link' || helper.reason === 'stopped')) return { ok: false, message: NO_ANSWER }
  const wifi: WifiReading = wifiFile.ok ? wifiOf(wifiFile.data.toString('utf8'), helper.ok ? helper.data.toString('utf8') : null) : { kind: 'unknown' }

  let game: GameReading = { kind: 'missing' }
  for (const root of roots) {
    const hashed = await link.sha256(`${choice.system}/${choice.file}`, root, signal)
    if (hashed.ok) {
      game = { kind: 'hash', sha256: hashed.sha256 }
      break
    }
    if (hashed.reason === 'stopped') return { ok: false, message: 'Stopped. Nothing was changed.' }
    if (hashed.reason === 'link' || hashed.reason === 'bad') {
      game = { kind: 'unreadable' }
      break
    }
  }
  const system: SideReading['system'] = game.kind === 'hash' ? { kind: 'known', folder: choice.system } : { kind: 'unknown' }
  return { ok: true, side: { game, core, system, wifi } }
}

/** The first folder (of the handheld's games folders) that holds the file. Only "gone" moves on to the next one. */
async function readFirst(link: Link, rel: string, maxBytes: number, signal: AbortSignal, roots: readonly string[]): Promise<Awaited<ReturnType<Link['read']>>> {
  let last: Awaited<ReturnType<Link['read']>> = { ok: false, reason: 'gone' }
  for (const root of roots) {
    last = await link.read(rel, root, maxBytes, signal)
    if (last.ok || last.reason !== 'gone') return last
  }
  return last
}

/** The Wi-Fi answer from the check text and the start time text (helper.json). Anything odd is unknown. */
function wifiOf(checkText: string, helperText: string | null): WifiReading {
  const file = parseWifiCheck(checkText)
  let startTime: string | null = null
  if (helperText !== null) {
    try {
      const data = JSON.parse(helperText) as unknown
      const time = typeof data === 'object' && data !== null ? (data as Record<string, unknown>).time : undefined
      startTime = typeof time === 'string' ? time : null
    } catch {
      startTime = null
    }
  }
  const view = wifiView(file ?? 'bad', startTime)
  if (view.kind !== 'answer' || !view.certain) return { kind: 'unknown' }
  return { kind: 'known', state: view.state }
}
