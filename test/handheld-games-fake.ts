/**
 * An in-memory handheld for the game-send tests (issue #127). It models the games folders as files under
 * "<root>/<folder>/<name>", and it can drop the link or stop a run after a chosen number of steps, so a test can see
 * what is left visible. Not a test file itself (no .test in its name).
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { GameFile, GameLink, ListingResult, SpaceResult, StepResult, UploadResult } from '../src/core/handheld-wifi-games'
import type { HashResult } from '../src/core/handheld-wifi-saves'

export const TEMP_SHAPE = /^\.send-[0-9a-f]{8}\.tmp$/

export function sha(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

export class FakeGames implements GameLink {
  /** Every file on the fake handheld, by "<root>/<folder>/<name>". Temporary names are here too, as on a real system. */
  files = new Map<string, Buffer>()
  /** Folders that exist, by "<root>/<folder>". */
  folders = new Set<string>()
  /** Free bytes per root. A root not in this map is missing on the handheld. */
  free = new Map<string, number>()
  /** Roots whose free space the handheld answers in a shape this app can't read. */
  unreadable = new Set<string>()
  /** Every step, in order, as "op path": what a test checks for order and for what was touched. */
  ops: string[] = []
  /** Steps that reach the handheld before the link is dropped. Null: the link stays up. */
  dropAfter: number | null = null
  /** While the link is down, every step fails with 'link' and removing a name does nothing. */
  down = false
  /** Called before each step with the step's name and its count: a test can stop the run from here. */
  beforeStep: ((op: string, n: number) => void) | null = null
  /** File names (as picked on the computer) whose bytes reach the handheld with one byte changed. */
  corrupt = new Set<string>()
  private steps = 0

  constructor(roots: string[] = ['/roms', '/roms2']) {
    for (const r of roots) this.free.set(r, 10 * 1024 * 1024 * 1024)
  }

  private step(op: string, path: string): boolean {
    this.steps += 1
    this.ops.push(`${op} ${path}`)
    this.beforeStep?.(op, this.steps)
    if (this.dropAfter !== null && this.steps > this.dropAfter) this.down = true
    return !this.down
  }

  private key(root: string, folder: string, name: string): string {
    return `${root}/${folder}/${name}`
  }

  async space(root: string): Promise<SpaceResult> {
    if (this.down) return { ok: false, reason: 'link' }
    if (this.unreadable.has(root)) return { ok: false, reason: 'bad' }
    const bytes = this.free.get(root)
    return bytes === undefined ? { ok: false, reason: 'missing' } : { ok: true, freeBytes: bytes }
  }

  async listing(root: string): Promise<ListingResult> {
    if (this.down) return { ok: false, reason: 'link' }
    if (!this.free.has(root)) return { ok: false, reason: 'missing' }
    const files: GameFile[] = []
    for (const path of this.files.keys()) {
      if (!path.startsWith(`${root}/`)) continue
      const rest = path.slice(root.length + 1)
      const slash = rest.indexOf('/')
      if (slash < 0 || rest.indexOf('/', slash + 1) >= 0) continue
      files.push({ folder: rest.slice(0, slash), fileName: rest.slice(slash + 1) })
    }
    return { ok: true, files, skipped: 0 }
  }

  async makeFolder(root: string, folder: string): Promise<StepResult> {
    if (!this.step('mkdir', `${root}/${folder}`)) return 'link'
    this.folders.add(`${root}/${folder}`)
    return 'ok'
  }

  async upload(root: string, folder: string, temp: string, localPath: string, bytes: number): Promise<UploadResult> {
    const path = this.key(root, folder, temp)
    if (!this.step('upload', path)) {
      // The bytes that got through before the drop are left under the temporary name, as a real drop leaves them.
      this.files.set(path, readFileSync(localPath).subarray(0, Math.floor(bytes / 2)))
      return { ok: false, reason: 'link' }
    }
    if (this.files.has(path)) return { ok: false, reason: 'exists' }
    const data = readFileSync(localPath)
    if (data.length !== bytes) return { ok: false, reason: 'local-changed' }
    const base = localPath.split(/[\\/]/).pop() ?? localPath
    const stored = this.corrupt.has(base) && data.length > 0 ? Buffer.concat([Buffer.from([data[0]! ^ 1]), data.subarray(1)]) : data
    this.files.set(path, stored)
    return { ok: true, sha256: sha(data) }
  }

  async hash(root: string, folder: string, temp: string): Promise<HashResult> {
    const path = this.key(root, folder, temp)
    if (!this.step('sha256', path)) return { ok: false, reason: 'link' }
    const data = this.files.get(path)
    if (data === undefined) return { ok: false, reason: 'gone' }
    return { ok: true, sha256: sha(data) }
  }

  async place(root: string, folder: string, temp: string, name: string): Promise<StepResult> {
    const from = this.key(root, folder, temp)
    const to = this.key(root, folder, name)
    if (!this.step('place', `${from} ${to}`)) return 'link'
    if (this.files.has(to)) return 'exists'
    const data = this.files.get(from)
    if (data === undefined) return 'failed'
    this.files.set(to, data)
    return 'ok'
  }

  async remove(root: string, files: GameFile[]): Promise<StepResult> {
    if (this.down) return 'link'
    for (const f of files) {
      const path = this.key(root, f.folder, f.fileName)
      this.ops.push(`rm ${path}`)
      this.files.delete(path)
    }
    return 'ok'
  }

  async temps(root: string): Promise<{ ok: true; files: GameFile[] } | { ok: false; reason: 'link' }> {
    if (this.down) return { ok: false, reason: 'link' }
    const listed = await this.listing(root)
    if (!listed.ok) return { ok: false, reason: 'link' }
    return { ok: true, files: listed.files.filter((f) => TEMP_SHAPE.test(f.fileName)) }
  }

  /** The visible names under a root: everything that is not one of our temporary names. */
  visible(root: string): string[] {
    return [...this.files.keys()]
      .filter((p) => p.startsWith(`${root}/`) && !TEMP_SHAPE.test(p.slice(p.lastIndexOf('/') + 1)))
      .map((p) => p.slice(root.length + 1))
      .sort()
  }
}
