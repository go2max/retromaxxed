import { spawnSync } from 'node:child_process'
import { closeSync, openSync, truncateSync } from 'node:fs'

/**
 * An empty file of `size` bytes that takes no disk space until something is written into it. Linux and macOS do that by
 * themselves. Windows needs the file marked as sparse first, else it reserves the whole size and a big one fills the disk.
 */
export function makeSparse(file: string, size: number): void {
  closeSync(openSync(file, 'w'))
  if (process.platform === 'win32') {
    const r = spawnSync('fsutil', ['sparse', 'setflag', file], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`Could not mark ${file} as sparse: ${r.stdout}${r.stderr}`)
  }
  truncateSync(file, size)
}
