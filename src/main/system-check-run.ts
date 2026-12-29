/**
 * Runs the computer's own read-only card checks (core/system-check.ts) with an argument list, never a shell.
 * Never throws. A check never runs while another job holds the card: the caller says so with allowed().
 */
import { execFile } from 'node:child_process'
import type { ToolOutcome, ToolRunner } from '../core/system-check'

let allowed: () => boolean = () => false

/** Set by the main process: true only when no other job is using the card. */
export function setSystemCheckAllowed(check: () => boolean): void {
  allowed = check
}

export function systemCheckAllowed(): boolean {
  return allowed()
}

export const runSystemTool: ToolRunner = (file, args, options) =>
  new Promise<ToolOutcome>((resolve) => {
    execFile(
      file,
      args,
      { timeout: options.timeoutMs, env: { ...process.env, ...options.env }, maxBuffer: 16 * 1024 * 1024, windowsHide: true, encoding: 'utf8' },
      (error, stdout, stderr) => {
        const output = `${stdout ?? ''}${stderr ?? ''}`
        if (!error) return resolve({ kind: 'exited', code: 0, output })
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOENT') return resolve({ kind: 'missing' })
        if (typeof code === 'number') return resolve({ kind: 'exited', code, output })
        if ((error as { killed?: boolean }).killed) return resolve({ kind: 'timed-out' })
        resolve({ kind: 'failed' })
      }
    )
  })
