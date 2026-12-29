import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

// Writes to the temporary files of this test's card fail with "no space" once the limit is passed. Nothing else changes.
const hooks = vi.hoisted(() => ({ limit: Infinity, written: 0, root: '' }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    open: async (path: Parameters<typeof real.open>[0], flags?: Parameters<typeof real.open>[1], mode?: Parameters<typeof real.open>[2]) => {
      const handle = await real.open(path, flags as never, mode)
      // Windows writes the same path with "\".
      const p = String(path).replaceAll('\\', '/')
      if (!hooks.root || !p.startsWith(hooks.root) || !p.endsWith('.part')) return handle
      return new Proxy(handle, {
        get(target, prop) {
          if (prop === 'write') {
            return async (...args: unknown[]) => {
              const n = typeof args[2] === 'number' ? args[2] : (args[0] as Buffer).length
              if (hooks.written + n > hooks.limit) throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
              hooks.written += n
              return (target.write as (...a: unknown[]) => Promise<unknown>)(...args)
            }
          }
          const value = Reflect.get(target, prop, target) as unknown
          return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value
        }
      })
    }
  }
})

const { checkFilled, planFill, runFill } = await import('../src/core/fill-card')

let base = ''
beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'rk3326-fill-full-'))
  await mkdir(`${base}/src/roms/psx`, { recursive: true })
  for (let i = 0; i < 20; i++) await writeFile(`${base}/src/roms/psx/disc-${i}.gb`, Buffer.alloc(1024 * 1024, i))
})
afterAll(async () => {
  hooks.limit = Infinity
  if (base) await rm(base, { recursive: true, force: true })
})

describe('the card runs out of room in the middle', () => {
  it('stops with "full", leaves no partial file, and the next run finishes after room is made', async () => {
    const target = `${base}/card/games`
    await mkdir(target, { recursive: true })
    hooks.root = target.replaceAll('\\', '/')
    hooks.written = 0
    hooks.limit = 10 * 1024 * 1024
    const plan = await planFill(`${base}/src/roms`, target)
    expect(plan.refusal).toBeNull()
    const first = await runFill(plan, { selected: ['psx'] })
    // The limit was really reached, so "done" can't pass by the limit never being used.
    expect(hooks.written).toBeGreaterThan(0)
    expect(first.outcome.status).toBe('failed')
    if (first.outcome.status === 'failed') expect(first.outcome.reason).toBe('full')
    // No temporary file is left behind.
    const tmpDir = join(target, '.rk3326-studio', 'bring-tmp')
    const leftovers = await readdir(tmpDir).catch(() => [] as string[])
    expect(leftovers.filter((n) => n.endsWith('.part'))).toEqual([])
    // Everything recorded as copied is whole.
    const check = await checkFilled(target)
    expect(check.rows.length).toBeGreaterThan(0)
    expect(check.rows.every((r) => r.status === 'fine')).toBe(true)
    // Room is made (the limit is lifted, as if the person freed space) and the copy carries on.
    hooks.limit = Infinity
    const second = await runFill(await planFill(`${base}/src/roms`, target), { selected: ['psx'] })
    expect(second.outcome.status).toBe('done')
    expect(second.doneEarlier).toBe(check.rows.length)
    const all = await checkFilled(target)
    expect(all.rows.length).toBe(20)
    expect(all.rows.every((r) => r.status === 'fine')).toBe(true)
    hooks.root = ''
  }, 120_000)
})
