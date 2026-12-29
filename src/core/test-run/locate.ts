/**
 * Finds the Game Test Run harness for this computer and checks it before anything runs it.
 *
 * Packaged app: <resources>/test-run/ (the downloads put the matching folder there, see electron-builder.yml).
 * Developer run: <project>/build/test-run/<os>-<arch>/ (made by tools/test-run-harness/stage.mjs).
 * Each folder holds the program, harness.sha256 ("<hex>  <name>", the same format as sha256sum) and the licence.
 * The program only counts when its SHA-256 matches that file. Otherwise the answer is "not available", and the
 * app says so; nothing else in the app is affected. Pure code apart from reading the two files.
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** What the app says when there is no usable harness. Shown as it is. */
export const UNAVAILABLE_TEXT = "Test runs aren't available in this build"

export type HarnessFolder = 'win-x64' | 'mac-arm64' | 'mac-x64' | 'linux-x64'

/** The folder for this platform, or null when no harness is built for it. */
export function harnessFolderFor(platform: string, arch: string): HarnessFolder | null {
  if (platform === 'win32' && arch === 'x64') return 'win-x64'
  if (platform === 'darwin' && arch === 'arm64') return 'mac-arm64'
  if (platform === 'darwin' && arch === 'x64') return 'mac-x64'
  if (platform === 'linux' && arch === 'x64') return 'linux-x64'
  return null
}

export type HarnessLookup =
  | { ok: true; path: string; sha256: string; folder: HarnessFolder; source: 'packaged' | 'developer' }
  | { ok: false; reason: 'no-build-for-this-computer' | 'missing' | 'checksum-file' | 'checksum-mismatch'; text: string }

export interface LocateOptions {
  isPackaged: boolean
  /** process.resourcesPath, when packaged. */
  resourcesPath?: string
  /** The project folder, when not packaged. */
  projectRoot?: string
  platform: string
  arch: string
  /** Reads a file as bytes. Injected for tests. */
  readBytes?: (path: string) => Promise<Uint8Array>
  /** Reads a file as text. Injected for tests. */
  readText?: (path: string) => Promise<string>
}

const defaultBytes = async (p: string): Promise<Uint8Array> => new Uint8Array(await readFile(p))
const defaultText = (p: string): Promise<string> => readFile(p, 'utf8')

export function sha256Of(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Reads harness.sha256 and returns the program name and hash it names. Null when the line is not in the expected form. */
export function parseChecksumLine(text: string): { sha256: string; name: string } | null {
  const line = text.trim()
  const m = /^([0-9a-f]{64}) {2}(harness(?:\.exe)?)$/.exec(line)
  if (!m) return null
  return { sha256: m[1]!, name: m[2]! }
}

export async function locateHarness(opts: LocateOptions): Promise<HarnessLookup> {
  const readBytes = opts.readBytes ?? defaultBytes
  const readText = opts.readText ?? defaultText
  const folder = harnessFolderFor(opts.platform, opts.arch)
  if (!folder) {
    return { ok: false, reason: 'no-build-for-this-computer', text: UNAVAILABLE_TEXT }
  }
  const source = opts.isPackaged ? 'packaged' : 'developer'
  const base = opts.isPackaged
    ? opts.resourcesPath
      ? join(opts.resourcesPath, 'test-run')
      : null
    : opts.projectRoot
      ? join(opts.projectRoot, 'build', 'test-run', folder)
      : null
  if (!base) return { ok: false, reason: 'missing', text: UNAVAILABLE_TEXT }

  let checksumText: string
  try {
    checksumText = await readText(join(base, 'harness.sha256'))
  } catch {
    return { ok: false, reason: 'missing', text: UNAVAILABLE_TEXT }
  }
  const parsed = parseChecksumLine(checksumText)
  if (!parsed) return { ok: false, reason: 'checksum-file', text: UNAVAILABLE_TEXT }
  const expectedName = opts.platform === 'win32' ? 'harness.exe' : 'harness'
  if (parsed.name !== expectedName) return { ok: false, reason: 'checksum-file', text: UNAVAILABLE_TEXT }

  const programPath = join(base, parsed.name)
  let bytes: Uint8Array
  try {
    bytes = await readBytes(programPath)
  } catch {
    return { ok: false, reason: 'missing', text: UNAVAILABLE_TEXT }
  }
  if (sha256Of(bytes) !== parsed.sha256) {
    return { ok: false, reason: 'checksum-mismatch', text: UNAVAILABLE_TEXT }
  }
  return { ok: true, path: programPath, sha256: parsed.sha256, folder, source }
}
