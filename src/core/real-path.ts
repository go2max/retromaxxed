import { realpath } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'

/** The native resolver: on Windows it also expands short names (RUNNER~1) and fixes letter case. */
const realpathNative = promisify(realpath.native)

/**
 * Resolves links, and on Windows short names such as RUNNER~1 and the real letter case, in the longest part of
 * a path that exists, then adds the rest back on. So a folder that doesn't exist yet compares the same way as
 * the card's folder does. A drive root such as "E:\" works: it resolves, or is returned as given if missing.
 * The path should already be absolute (resolve it first).
 */
export async function realpathOfNearest(path: string): Promise<string> {
  let current = path
  const rest: string[] = []
  for (;;) {
    try {
      const real = await realpathNative(current)
      return rest.length ? join(real, ...rest.reverse()) : real
    } catch {
      const parent = dirname(current)
      if (parent === current) return path
      rest.push(basename(current))
      current = parent
    }
  }
}
