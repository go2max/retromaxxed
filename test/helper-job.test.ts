import { mkdtempSync, readdirSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { runHelperJob, declinedLaunch, type HelperJobDeps } from '../src/main/helper-job'
import { tryAcquireFlashLock } from '../src/core/flash/lock'

const root = mkdtempSync(join(tmpdir(), 'helper-job-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const jobPathIn = (args: string[]): string => {
  const hit = args.find((a) => a.endsWith('job.json'))
  if (!hit) throw new Error('no job file in the launch arguments')
  return hit
}

type FakeRunner = (file: string, args: string[], options: { signal: AbortSignal; timeout: number }) => Promise<unknown>

const deps = (fake: FakeRunner | undefined, extra: Partial<HelperJobDeps> = {}): HelperJobDeps => ({
  platform: 'linux',
  execPath: '/usr/bin/node',
  helperPath: '/app/helper.js',
  runner: fake as unknown as HelperJobDeps['runner'],
  jobRoot: root,
  pollMs: 5,
  ...extra
})

const writeJob = async (folder: string): Promise<string> => {
  const p = join(folder, 'job.json')
  writeFileSync(p, '{}')
  return p
}

describe('helper job runner', () => {
  it('returns the result the helper wrote with this job\'s token', async () => {
    const r = await runHelperJob({
      cardId: '/dev/sdb',
      deps: deps(async (_f, args) => {
        writeFileSync(join(dirname(jobPathIn(args)), 'result.json'), JSON.stringify({ token: 'T1', status: 'done', checked: true }))
      }),
      token: 'T1',
      writeJob
    })
    expect(r).toMatchObject({ kind: 'result', result: { status: 'done', checked: true } })
  })

  it('ignores a result with another token', async () => {
    const r = await runHelperJob({
      cardId: '/dev/sdb',
      deps: deps(async (_f, args) => {
        writeFileSync(join(dirname(jobPathIn(args)), 'result.json'), JSON.stringify({ token: 'OTHER', status: 'done', checked: true }))
      }),
      token: 'T2',
      writeJob
    })
    expect(r.kind).toBe('no-result')
  })

  it('passes progress with this token, and leaves out lines with another token or half-written lines', async () => {
    const seen: string[] = []
    const r = await runHelperJob({
      cardId: '/dev/sdb',
      deps: deps(async (_f, args) => {
        const folder = dirname(jobPathIn(args))
        appendFileSync(join(folder, 'progress.jsonl'), JSON.stringify({ token: 'T3', stage: 'writing', done: 1, total: 4 }) + '\n')
        appendFileSync(join(folder, 'progress.jsonl'), JSON.stringify({ token: 'nope', stage: 'writing', done: 9, total: 9 }) + '\n')
        appendFileSync(join(folder, 'progress.jsonl'), '{"token":"T3","stage":"wri')
        await new Promise((resolve) => setTimeout(resolve, 30))
        writeFileSync(join(folder, 'result.json'), JSON.stringify({ token: 'T3', status: 'done' }))
      }),
      token: 'T3',
      writeJob,
      onProgress: (p) => seen.push(`${p.stage}:${p.done}/${p.total}`)
    })
    expect(r.kind).toBe('result')
    expect(seen).toContain('writing:1/4')
    expect(seen.some((s) => s.includes('9/9'))).toBe(false)
  })

  it('a declined password prompt is "declined", not a failure', async () => {
    const r = await runHelperJob({
      cardId: '/dev/sdb',
      deps: deps(async () => {
        throw Object.assign(new Error('pkexec dismissed'), { code: 126 })
      }),
      token: 'T4',
      writeJob
    })
    expect(r.kind).toBe('declined')
  })

  it.each([126, 127])('pkexec exit %i (the password window was refused or not answered) is "declined", not a failure', async (code) => {
    let launches = 0
    const r = await runHelperJob({
      deps: deps(async () => {
        launches++
        throw Object.assign(new Error('pkexec refused'), { code, stdout: '', stderr: '' })
      }),
      token: `T-pk-${code}`,
      cardId: '/dev/sdb',
      writeJob
    })
    expect(r.kind).toBe('declined')
    expect(launches).toBe(1)
  })

  it('any other launch error is "no result", not "declined"', async () => {
    const r = await runHelperJob({
      cardId: '/dev/sdb',
      deps: deps(async () => {
        throw Object.assign(new Error('boom'), { code: 2 })
      }),
      token: 'T5',
      writeJob
    })
    expect(r.kind).toBe('no-result')
  })

  it('a stop before the helper started stops the launch, and says cancelled', async () => {
    const controller = new AbortController()
    controller.abort()
    const r = await runHelperJob({
      cardId: '/dev/sdb',
      deps: deps(async (_f, _args, options) => {
        await new Promise<void>((resolve) => {
          if (options.signal.aborted) resolve()
          else options.signal.addEventListener('abort', () => resolve(), { once: true })
        })
        throw Object.assign(new Error('aborted'), { code: 'ABORT_ERR' })
      }),
      token: 'T6',
      writeJob,
      signal: controller.signal
    })
    expect(r.kind).toBe('cancelled')
  })

  it('a second job while the first holds the flash lock is "busy" and nothing is launched', async () => {
    const release = tryAcquireFlashLock()
    expect(release).not.toBeNull()
    let launched = false
    try {
      const r = await runHelperJob({
      cardId: '/dev/sdb',
        deps: deps(async () => {
          launched = true
        }),
        token: 'T7',
        writeJob
      })
      expect(r.kind).toBe('busy')
      expect(launched).toBe(false)
    } finally {
      release?.()
    }
  })

  it('the job folder is removed afterwards', async () => {
    const before = readdirSync(root).length
    await runHelperJob({
      cardId: '/dev/sdb',
      deps: deps(async (_f, args) => {
        writeFileSync(join(dirname(jobPathIn(args)), 'result.json'), JSON.stringify({ token: 'T8', status: 'done' }))
      }),
      token: 'T8',
      writeJob
    })
    expect(readdirSync(root).length).toBe(before)
  })
})

describe('declined rule', () => {
  it('matches the flash rule for each platform', () => {
    expect(declinedLaunch({ code: 126 }, 'linux')).toBe(true)
    expect(declinedLaunch({ code: 1 }, 'linux')).toBe(false)
    expect(declinedLaunch({ stderr: 'User canceled.' }, 'darwin')).toBe(true)
    expect(declinedLaunch({ code: 1223 }, 'win32')).toBe(true)
    expect(declinedLaunch(null, 'linux')).toBe(false)
  })
})

// macOS: the card check (issue 365) before the password prompt, for the copy and composed jobs. No device is opened.
describe('the shared job runner on macOS: the card check comes first', () => {
  const writeOnly = (folder: string) => {
    const p = join(folder, 'job.json')
    writeFileSync(p, '{}')
    return Promise.resolve(p)
  }
  const eperm = async () => {
    throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
  }

  it('EPERM on the card: no launch, the result is not-permitted', async () => {
    const launches: string[] = []
    const out = await runHelperJob({
      deps: deps(async (file) => void launches.push(file), { platform: 'darwin', rawOpen: eperm }),
      token: 'T1',
      cardId: '/dev/disk4',
      writeJob: writeOnly
    })
    expect(out).toEqual({ kind: 'not-permitted' })
    expect(launches).toEqual([])
  })

  it('the open of the raw device comes before the launch, and the card id is used', async () => {
    const order: string[] = []
    await runHelperJob({
      deps: deps(async (file) => {
        order.push(`launch ${file}`)
        throw Object.assign(new Error('dismissed'), { code: 1, stdout: '', stderr: 'User canceled. (-128)' })
      }, {
        platform: 'darwin',
        rawOpen: async (path) => {
          order.push(`open ${path}`)
          return { close: async () => void order.push('close') }
        }
      }),
      token: 'T2',
      cardId: '/dev/disk4',
      writeJob: writeOnly
    })
    expect(order).toEqual(['open /dev/rdisk4', 'close', 'launch /usr/bin/osascript'])
  })

  it('EACCES is expected: the launch goes on', async () => {
    let launched = 0
    const out = await runHelperJob({
      deps: deps(async () => {
        launched++
        throw Object.assign(new Error('dismissed'), { code: 1, stdout: '', stderr: '-128 User canceled' })
      }, {
        platform: 'darwin',
        rawOpen: async () => {
          throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
        }
      }),
      token: 'T3',
      cardId: '/dev/disk4',
      writeJob: writeOnly
    })
    expect(launched).toBe(1)
    expect(out).toEqual({ kind: 'declined' })
  })

  // Windows is not run here: its launch needs a drive-letter job path (see isSafePath). mac-access.test.ts covers win32.
  it('linux: the card is never opened', async () => {
    const platform = 'linux' as const
    let opened = 0
    let launched = 0
    await runHelperJob({
      deps: deps(async () => {
        launched++
        throw Object.assign(new Error('dismissed'), { code: 126, stdout: '', stderr: '' })
      }, {
        platform,
        rawOpen: async () => {
          opened++
          throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
        }
      }),
      token: 'T4',
      cardId: '/dev/sdb',
      writeJob: writeOnly
    })
    expect(opened).toBe(0)
    expect(launched).toBe(1)
  })
})
