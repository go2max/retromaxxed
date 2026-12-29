import { describe, expect, it, vi } from 'vitest'

// RetroAchievements login (issue #37): the checks, the request text, and the tool's path. The passwords are obvious
// dummies. No test here may find the dummy password in a message, a preview, a record or an error.
const DUMMY = 'not-a-real-one'

vi.mock('../src/core/handheld', () => ({
  helperOnCard: vi.fn(async () => true),
  saveRetroRequest: vi.fn(async () => ({ status: 'done' }))
}))

import { checkPassword, checkUsername, previewLines, reasonWords, requestText, wishFrom } from '../src/core/retroachievements'
import { helperOnCard, saveRetroRequest } from '../src/core/handheld'
import { tool } from '../src/main/tools/retroachievements'

describe('RetroAchievements checks', () => {
  it('accepts a plain user name and a plain password', () => {
    expect(checkUsername('player_1.x')).toBeNull()
    expect(checkPassword(DUMMY)).toBeNull()
    expect(checkPassword('a b!#$%&(){}')).toBeNull()
  })

  it('refuses a bad user name and says why, without repeating it', () => {
    for (const bad of ['', '   ', 'has space', '-start', 'a'.repeat(41), 'quote"', 'slash/x', 'ünï']) {
      const reason = checkUsername(bad)
      expect(reason, bad).not.toBeNull()
      if (bad.trim() !== '') expect(reasonWords(reason!)).not.toContain(bad)
    }
  })

  it('refuses a password with quotes, backslashes, control characters, or too long', () => {
    expect(checkPassword('')).toBe('password-empty')
    expect(checkPassword(`x${DUMMY}"`)).toBe('password-chars')
    expect(checkPassword(`x${DUMMY}\\`)).toBe('password-chars')
    expect(checkPassword(`x${DUMMY}\n`)).toBe('password-chars')
    expect(checkPassword(`x${DUMMY}\u0007`)).toBe('password-chars')
    expect(checkPassword('a'.repeat(257))).toBe('password-long')
    expect(checkPassword('a'.repeat(256))).toBeNull()
  })

  it('reads only the two fields and never echoes a refused value', () => {
    const result = wishFrom({ wish: 'on', username: 'player', password: `${DUMMY}"` })
    expect(result).toEqual({ ok: false, reason: 'password-chars' })
    expect(JSON.stringify(result)).not.toContain(DUMMY)
    expect(wishFrom({ wish: 'on', username: 'player', password: DUMMY, path: '/etc/passwd' })).toMatchObject({ ok: true })
    expect(wishFrom({ wish: 'maybe' })).toEqual({ ok: false, reason: 'shape' })
    expect(wishFrom(null)).toEqual({ ok: false, reason: 'shape' })
  })

  it('writes the request in the shape the handheld reads, and refuses to write a bad one', () => {
    expect(requestText({ kind: 'off' })).toBe('format=1\nwish=off\n')
    expect(requestText({ kind: 'on', username: 'player', password: DUMMY })).toBe(`format=1\nwish=on\nusername=player\npassword=${DUMMY}\n`)
    expect(requestText({ kind: 'on', username: 'player', password: `${DUMMY}"` })).toBeNull()
  })

  it('the preview never shows the password', () => {
    const lines = previewLines({ kind: 'on', username: 'player', password: DUMMY }).join('\n')
    expect(lines).toContain('Password: hidden')
    expect(lines).not.toContain(DUMMY)
  })
})

describe('the RetroAchievements tool', () => {
  function context() {
    const record = vi.fn(async (_entry: Record<string, unknown>) => undefined)
    return {
      record,
      ctx: {
        drive: { id: 'd1' },
        change: async <T,>(task: () => Promise<T>) => task(),
        record
      } as unknown as Parameters<(typeof tool.actions)['saveOn']>[0]
    }
  }

  it('saves the request, records only the file name, and returns no password', async () => {
    const { ctx, record } = context()
    const reply = await tool.actions.saveOn!(ctx, { wish: 'on', username: 'player', password: DUMMY })
    expect(saveRetroRequest).toHaveBeenCalledWith(expect.anything(), expect.stringContaining(`password=${DUMMY}`))
    expect(JSON.stringify(reply)).not.toContain(DUMMY)
    expect(JSON.stringify(record.mock.calls)).not.toContain(DUMMY)
    expect(record.mock.calls[0]?.[0]).toMatchObject({ items: [{ name: 'retroachievements-request.txt' }] })
  })

  it('refuses without the handheld app, and writes nothing', async () => {
    vi.mocked(helperOnCard).mockResolvedValueOnce(false)
    vi.mocked(saveRetroRequest).mockClear()
    const { ctx } = context()
    const reply = await tool.actions.saveOn!(ctx, { wish: 'on', username: 'player', password: DUMMY })
    expect(reply).toMatchObject({ status: 'refused' })
    expect(saveRetroRequest).not.toHaveBeenCalled()
  })

  it('refuses a bad password with the plain reason, not the value', async () => {
    const { ctx } = context()
    const reply = await tool.actions.saveOn!(ctx, { wish: 'on', username: 'player', password: `${DUMMY}"` })
    expect(reply).toEqual({ status: 'refused', message: reasonWords('password-chars') })
    expect(JSON.stringify(reply)).not.toContain(DUMMY)
  })

  it('turning off needs no password and writes the off request', async () => {
    const { ctx } = context()
    vi.mocked(saveRetroRequest).mockClear()
    const reply = await tool.actions.saveOff!(ctx, { wish: 'off' })
    expect(saveRetroRequest).toHaveBeenCalledWith(expect.anything(), 'format=1\nwish=off\n')
    expect(reply).toMatchObject({ status: 'saved' })
  })
})
