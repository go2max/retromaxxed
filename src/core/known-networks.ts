/**
 * Networks the person chose to keep on this computer, so the next card can be written without typing the password again.
 *
 * Rules:
 * - The whole list is sealed by the system's own key store (a KeyVault, Electron's safeStorage in the app). The file on
 *   disk is only the sealed bytes: no name and no password in plain text, anywhere.
 * - Kept only when the key store is really available. Otherwise nothing is kept, and the reason is one sentence.
 * - A file the key store won't open stays where it is: the key store may only be locked for now. A file that opens but
 *   isn't the list is moved aside with a dated name. "Forget all" removes both.
 * - The window never gets a password. It gets ids, names and dates. Only the main process calls find(), to fill in a
 *   card's file when it writes.
 * - Nothing here logs, or puts a name or password into an error message.
 */
import { randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { checkWifiInput } from './wifi-file'

/** The system's key store, as this module needs it. The app passes Electron's safeStorage; tests pass a fake. */
export interface KeyVault {
  /** Null when passwords can be kept. Otherwise one sentence saying why not. */
  problem(): string | null
  seal(text: string): Buffer
  open(sealed: Buffer): string
  /**
   * True when a file the key store won't open can only be a key from another app name (a Mac ties the key to the app's
   * name, so 1.0.0 can't open what RK3326 Studio kept). Such a file is then set aside, not deleted, and the person is told.
   */
  setAsideWhenUnopened?: boolean
}

export interface KeptNetwork {
  id: string
  name: string
  pass: string
  lastUsed: number
}

/** What the window may see: no password, no length. */
export interface KeptView {
  id: string
  name: string
  lastUsed: number
}

export type KeptList =
  | { status: 'ok'; networks: KeptView[]; keepProblem: string | null }
  | { status: 'none'; networks: []; keepProblem: string | null }
  | { status: 'unreadable'; networks: []; keepProblem: string | null; message: string }

export type KeepResult = { status: 'kept'; id: string } | { status: 'not-kept'; why: string }

export const KEPT_FILE = 'known-networks.bin'
export const MAX_KEPT = 50
const FORMAT = 1
const ID_PATTERN = /^[0-9a-f]{16}$/

type Load =
  | { state: 'none' }
  | { state: 'ok'; networks: KeptNetwork[] }
  | { state: 'unreadable'; message: string }

export function isKeptId(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value)
}

/** Validates the decoded list. Anything odd is "damaged": the caller sets the file aside. */
function parseList(text: string): KeptNetwork[] | null {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof data !== 'object' || data === null) return null
  const { format, networks } = data as { format?: unknown; networks?: unknown }
  if (format !== FORMAT || !Array.isArray(networks) || networks.length > MAX_KEPT) return null
  const seen = new Set<string>()
  const out: KeptNetwork[] = []
  for (const item of networks) {
    if (typeof item !== 'object' || item === null) return null
    const { id, name, pass, lastUsed } = item as Record<string, unknown>
    if (!isKeptId(id) || seen.has(id)) return null
    if (typeof name !== 'string' || typeof pass !== 'string' || typeof lastUsed !== 'number') return null
    if (checkWifiInput({ ssid: name, pass }).length > 0) return null
    seen.add(id)
    out.push({ id, name, pass, lastUsed })
  }
  return out
}

export class KeptStore {
  constructor(
    private readonly file: string,
    private readonly vault: KeyVault,
    private readonly now: () => number = () => Date.now()
  ) {}

  /** Why passwords can't be kept right now, or null. */
  keepProblem(): string | null {
    return this.vault.problem()
  }

  /** Reads the sealed file. A missing file is "none"; a file that can't be read is never shown as empty. */
  private async load(): Promise<Load> {
    let sealed: Buffer
    try {
      sealed = await readFile(this.file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'none' }
      return { state: 'unreadable', message: "The kept networks couldn't be read. Nothing was changed." }
    }
    let text: string
    try {
      text = this.vault.open(sealed)
    } catch {
      if (this.vault.setAsideWhenUnopened) {
        // Moved aside with a dated name, never deleted. The passwords have to be typed again.
        try {
          await rename(this.file, `${this.file}.set-aside-${this.now()}`)
        } catch {
          return { state: 'unreadable', message: "The kept networks can't be opened, and they couldn't be moved aside. Nothing was changed." }
        }
        return { state: 'unreadable', message: "The kept networks couldn't be opened most likely because the app was renamed. They were set aside, not deleted. Type the Wi-Fi passwords again to keep them." }
      }
      // Locked, refused by the person, or damaged: these look the same from here, so nothing is moved.
      return { state: 'unreadable', message: "The kept networks can't be opened right now. Your computer's key store may be locked. Nothing was changed." }
    }
    const networks = parseList(text)
    if (networks === null) {
      // Moved aside, never deleted: the old bytes stay on the computer under a dated name.
      try {
        await rename(this.file, `${this.file}.damaged-${this.now()}`)
      } catch {
        return { state: 'unreadable', message: "The kept networks are damaged and couldn't be moved aside. Nothing was changed." }
      }
      return { state: 'none' }
    }
    return { state: 'ok', networks }
  }

  /** Writes the whole list through a temporary file, reads it back, then renames it over the old one. */
  private async save(networks: KeptNetwork[]): Promise<void> {
    const sealed = this.vault.seal(JSON.stringify({ format: FORMAT, networks }))
    await mkdir(dirname(this.file), { recursive: true })
    const temp = `${this.file}.${process.pid}.tmp`
    await writeFile(temp, sealed)
    const back = await readFile(temp)
    if (!back.equals(sealed)) {
      await rm(temp, { force: true })
      throw new Error('The kept networks could not be checked after saving.')
    }
    await rename(temp, this.file)
  }

  /** The list for the window: names and dates only, newest used first. */
  async list(): Promise<KeptList> {
    const keepProblem = this.keepProblem()
    const loaded = await this.load()
    if (loaded.state === 'unreadable') return { status: 'unreadable', networks: [], keepProblem, message: loaded.message }
    if (loaded.state === 'none') return { status: 'none', networks: [], keepProblem }
    const networks = loaded.networks
      .map((n): KeptView => ({ id: n.id, name: n.name, lastUsed: n.lastUsed }))
      .sort((a, b) => b.lastUsed - a.lastUsed)
    return { status: 'ok', networks, keepProblem }
  }

  /** Keeps a network, or replaces the password of one with the same name. Only called after a card was written. */
  async keep(name: string, pass: string): Promise<KeepResult> {
    const problem = this.keepProblem()
    if (problem !== null) return { status: 'not-kept', why: problem }
    const problems = checkWifiInput({ ssid: name, pass })
    if (problems.length > 0) return { status: 'not-kept', why: "This network can't be kept: its name or password isn't one the handheld can read." }
    const loaded = await this.load()
    if (loaded.state === 'unreadable') return { status: 'not-kept', why: 'The kept list could not be read, so nothing was kept.' }
    const networks = loaded.state === 'ok' ? loaded.networks : []
    const existing = networks.find((n) => n.name === name)
    if (existing) {
      existing.pass = pass
      existing.lastUsed = this.now()
    } else {
      if (networks.length >= MAX_KEPT) return { status: 'not-kept', why: `The kept list is full (${MAX_KEPT} networks). Forget one first.` }
      const id = randomBytes(8).toString('hex')
      networks.push({ id, name, pass, lastUsed: this.now() })
    }
    try {
      await this.save(networks)
    } catch {
      return { status: 'not-kept', why: 'The kept list could not be saved, so nothing was kept.' }
    }
    return { status: 'kept', id: (existing ?? networks[networks.length - 1]!).id }
  }

  /** The kept network with its password, for the main process to fill in a card's file. Null when not kept. */
  async find(id: string): Promise<KeptNetwork | null> {
    if (!isKeptId(id)) return null
    const loaded = await this.load()
    if (loaded.state !== 'ok') return null
    return loaded.networks.find((n) => n.id === id) ?? null
  }

  /** Marks a kept network as used now. Never throws: a failure here does not undo the card write. */
  async touch(id: string): Promise<void> {
    if (!isKeptId(id)) return
    const loaded = await this.load()
    if (loaded.state !== 'ok') return
    const network = loaded.networks.find((n) => n.id === id)
    if (!network) return
    network.lastUsed = this.now()
    await this.save(loaded.networks).catch(() => undefined)
  }

  /** Removes one network. */
  async forget(id: string): Promise<'forgotten' | 'missing' | 'unreadable'> {
    if (!isKeptId(id)) return 'missing'
    const loaded = await this.load()
    if (loaded.state === 'unreadable') return 'unreadable'
    if (loaded.state === 'none') return 'missing'
    const rest = loaded.networks.filter((n) => n.id !== id)
    if (rest.length === loaded.networks.length) return 'missing'
    if (rest.length === 0) {
      await rm(this.file, { force: true })
    } else {
      await this.save(rest)
    }
    return 'forgotten'
  }

  /** Removes every kept network. Returns how many there were. */
  async forgetAll(): Promise<number | 'unreadable'> {
    const loaded = await this.load()
    const count = loaded.state === 'ok' ? loaded.networks.length : 0
    // Also when it can't be opened, and the copies set aside: they hold passwords the person wants gone.
    const asides = [`${basename(this.file)}.damaged-`, `${basename(this.file)}.set-aside-`]
    const names = await readdir(dirname(this.file)).catch(() => [] as string[])
    try {
      await rm(this.file, { force: true })
      for (const name of names) {
        const aside = asides.find((prefix) => name.startsWith(prefix))
        if (aside && /^\d+$/.test(name.slice(aside.length))) await rm(join(dirname(this.file), name), { force: true })
      }
    } catch {
      return 'unreadable'
    }
    return count
  }
}
