/**
 * Unmounts a card's partitions for a read-only copy, and mounts them again afterwards. Unmounting changes no data.
 * The write path's unmount commands are run here, but without forcing a program off the card (see unmountMac), plus
 * findmnt to learn the device name before the unmount, and the desktop's own mount tools to mount again.
 * Nothing here clears, formats, writes or erases a card. The tests check the list of commands.
 *
 * On Windows the card cannot be unmounted without Clear-Disk, which this path never runs. It stops and says so.
 */
import type { Partition } from '../types'
import type { CommandRunner } from './platform'

export interface Unmounted {
  /** The partitions that were mounted and are now unmounted. */
  count: number
  /** Mounts the same partitions again. Returns the partitions that could not be mounted again, with a reason each. */
  remount: () => Promise<{ failed: Array<{ mountPath: string; reason: string }> }>
}

export type UnmountResult = { ok: true; unmounted: Unmounted } | { ok: false; reason: string }

const opts = { timeout: 60_000 }
const short = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 300)

function messageOf(error: unknown): string {
  const e = error as { stderr?: unknown; message?: unknown }
  const text = String(e.stderr ?? '') || String(e.message ?? 'the command failed')
  return short(text)
}

export async function unmountForCopy(
  platform: NodeJS.Platform,
  card: { id: string; partitions: Partition[] },
  runner: CommandRunner,
  pause: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
): Promise<UnmountResult> {
  const mounted = card.partitions.filter((p) => p.mountPath)
  if (mounted.length === 0) return { ok: true, unmounted: { count: 0, remount: async () => ({ failed: [] }) } }

  if (platform === 'win32') {
    return { ok: false, reason: 'Windows cannot unmount this card without clearing it, so the copy stops. Close the programs that use the card and try again.' }
  }

  if (platform === 'darwin') {
    const refused = await unmountMac(card.id, runner, pause)
    if (refused !== null) {
      // A part of the card may be unmounted already: put it back, so the card is as the person left it.
      await runner('/usr/sbin/diskutil', ['mountDisk', card.id], opts).catch(() => undefined)
      return { ok: false, reason: `The card is in use and could not be unmounted: ${refused}. Close the programs that use it and try again.` }
    }
    return {
      ok: true,
      unmounted: {
        count: 1,
        remount: async () => {
          try {
            await runner('/usr/sbin/diskutil', ['mountDisk', card.id], opts)
            return { failed: [] }
          } catch (error) {
            return { failed: [{ mountPath: card.id, reason: messageOf(error) }] }
          }
        }
      }
    }
  }

  // Linux: remember each partition's device, unmount it, and mount the same device again afterwards.
  const sources: Array<{ mountPath: string; source: string }> = []
  for (const part of mounted) {
    const mountPath = part.mountPath!
    let source = ''
    try {
      source = (await runner('/usr/bin/findmnt', ['-n', '-o', 'SOURCE', '--target', mountPath], opts)).stdout.trim()
    } catch (error) {
      return { ok: false, reason: `Could not find the card's device for ${mountPath}: ${messageOf(error)}.` }
    }
    if (!/^\/dev\/[A-Za-z0-9/._-]+$/.test(source)) return { ok: false, reason: `The device for ${mountPath} is not one this app knows. The copy stops.` }
    sources.push({ mountPath, source })
  }
  const done: Array<{ mountPath: string; source: string }> = []
  for (const s of sources) {
    try {
      await runner('/usr/bin/umount', [s.mountPath], opts)
      done.push(s)
    } catch (error) {
      // Put back what was unmounted so far, and say what is in the way.
      const undone = await remountLinux(done, runner)
      const users = await usersOf(s.mountPath, runner)
      return {
        ok: false,
        reason: `${s.mountPath} is in use and could not be unmounted (${messageOf(error)}).${users ? ` In use by: ${users}.` : ''} Close those programs and try again.${undone.failed.length ? ' Some partitions could not be mounted again.' : ''}`
      }
    }
  }
  return {
    ok: true,
    unmounted: {
      count: done.length,
      remount: () => remountLinux(done, runner)
    }
  }
}

/** Spotlight's own programs. They only index the card, and can keep it busy for many minutes. */
const SPOTLIGHT = /^dissented by PID \d+ \(\/System\/.*\/(mds|mds_stores|mdworker|mdworker_shared|mdsync)\)$/
const TRIES = 3
const WAIT_MS = 5_000

/**
 * Unmounts the old card on a Mac. Null when it worked, else what stands in the way.
 *
 * This is the card with the person's saves, so it is not forced out while a program may be writing to it: that would cut
 * the program off in the middle. The one exception is Spotlight, and only when the system names it as the one in the way.
 */
async function unmountMac(id: string, runner: CommandRunner, pause: (ms: number) => Promise<void>): Promise<string | null> {
  let last = ''
  for (let n = 0; n < TRIES; n++) {
    if (n > 0) await pause(WAIT_MS)
    try {
      await runner('/usr/sbin/diskutil', ['unmountDisk', id], opts)
      return null
    } catch (error) {
      last = messageOf(error)
    }
  }
  const named = last.match(/dissented by PID \d+ \([^)]*\)/g) ?? []
  if (named.length > 0 && named.every((d) => SPOTLIGHT.test(d))) {
    try {
      await runner('/usr/sbin/diskutil', ['unmountDisk', 'force', id], opts)
      return null
    } catch (error) {
      last = messageOf(error)
    }
  }
  return last
}

async function remountLinux(list: Array<{ mountPath: string; source: string }>, runner: CommandRunner): Promise<{ failed: Array<{ mountPath: string; reason: string }> }> {
  const failed: Array<{ mountPath: string; reason: string }> = []
  for (const s of list) {
    try {
      await runner('/usr/bin/udisksctl', ['mount', '-b', s.source], opts)
    } catch (error) {
      failed.push({ mountPath: s.mountPath, reason: messageOf(error) })
    }
  }
  return { failed }
}

/** Names of the processes using a path, when the system can say. Best effort. */
async function usersOf(path: string, runner: CommandRunner): Promise<string> {
  try {
    const r = await runner('/usr/bin/fuser', ['-vm', path], opts)
    return short(`${r.stdout} ${r.stderr}`)
  } catch (error) {
    const text = messageOf(error)
    return text === 'the command failed' ? '' : text
  }
}
