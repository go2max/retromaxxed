import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))

import { initialState, PRACTICE_CARDS } from '../src/core/new-cards'
import { createNewCards, type NewCardsHost } from '../src/main/new-cards'
import { ensurePracticeCards, makePracticeWork, practiceDrive, PRACTICE_CONTEXT, resetPracticeWritten } from '../src/main/new-cards-practice'

const printOf = (d: NonNullable<ReturnType<typeof practiceDrive>>) => ({ id: d.id, size: d.size ?? 0, partitions: d.partitions })
const root = mkdtempSync(join(tmpdir(), 'newcards-practice-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
beforeEach(() => resetPracticeWritten())

function practiceHost(folder: string) {
  const pulled = new Set<string>()
  const host: NewCardsHost = {
    practice: true,
    findCard: async (id) => (pulled.has(id) ? null : practiceDrive(id)),
    writeBlocked: async () => false,
    claimBusy: () => true,
    releaseBusy: () => undefined,
    dataFolder: () => folder,
    copiesFolder: () => folder,
    freeBytes: async () => 1024 * 1024 * 1024 * 1024,
    context: () => PRACTICE_CONTEXT,
    togglePulled: (id) => {
      if (pulled.has(id)) pulled.delete(id)
      else pulled.add(id)
    },
    work: makePracticeWork(folder, (id) => pulled.has(id))
  }
  return { host, pulled }
}

describe('practice cards: the whole run on files', () => {
  it('makes the made-up cards with the sizes they are listed with', async () => {
    const folder = join(root, 'a')
    await ensurePracticeCards(folder)
    for (const card of PRACTICE_CARDS) {
      expect(readFileSync(join(folder, `${card.id}.img`)).length).toBe(card.bytes)
    }
  })

  it('old card to two cards: copy, checked; system and games written and read back', async () => {
    const folder = join(root, 'b')
    await ensurePracticeCards(folder)
    const { host } = practiceHost(folder)
    const c = createNewCards(host, { state: initialState(), copy: null, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    await c.event({ type: 'check-card', driveId: 'practice-old' })
    await c.event({ type: 'start' })
    expect(c.view().page.step).toBe('old-card')
    expect(c.view().page.button?.id).toBe('next')
    await c.event({ type: 'next' })
    await c.event({ type: 'check-card', driveId: 'practice-new' })
    await c.event({ type: 'type-erase', text: 'ERASE' })
    await c.event({ type: 'start' })
    expect(c.view().page.slots[0]).toMatch(/ready/)
    await c.event({ type: 'next' })
    const refused = await c.event({ type: 'check-card', driveId: 'practice-old' })
    expect(refused.page.lines.join(' ')).toMatch(/old card/)
    await c.event({ type: 'check-card', driveId: 'practice-second' })
    await c.event({ type: 'type-erase', text: 'ERASE' })
    await c.event({ type: 'start' })
    expect(c.view().page.slots[1]).toMatch(/ready/)
    await c.event({ type: 'next' })
    expect(c.view().page.step).toBe('into-handheld')
  })

  it('a card too small is refused, nothing is copied to it', async () => {
    const folder = join(root, 'c')
    await ensurePracticeCards(folder)
    const { host } = practiceHost(folder)
    const c = createNewCards(host, { state: { ...initialState(), step: 'system-card' }, copy: { file: join(folder, 'practice-old-copy.img'), cardBytes: 8 * 1024 * 1024, head: 'x', source: printOf(practiceDrive('practice-old')!) }, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    const v = await c.event({ type: 'check-card', driveId: 'practice-small' })
    expect(v.page.lines.join(" ")).toMatch(/at least|bigger|system/i)
    expect(v.page.button?.id).not.toBe('start')
  })

  it('stop during the copy: stopped, and Start again copies from the beginning', async () => {
    const folder = join(root, 'd')
    await ensurePracticeCards(folder)
    const { host } = practiceHost(folder)
    const c = createNewCards(host, { state: initialState(), copy: null, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    await c.event({ type: 'check-card', driveId: 'practice-old' })
    const running = c.event({ type: 'start' })
    await new Promise((r) => setTimeout(r, 120))
    await c.event({ type: 'stop' })
    await running
    expect(c.view().page.button?.id).toBe('start')
    expect(c.view().page.lines.join(' ')).toMatch(/Stopped|Start again/)
    await c.event({ type: 'check-card', driveId: 'practice-old' })
    const again = await c.event({ type: 'start' })
    expect(again.page.button?.id).toBe('next')
  })

  it('a card taken out while it works: pulled; putting it back needs ERASE again on a write', async () => {
    const folder = join(root, 'e')
    await ensurePracticeCards(folder)
    const { host, pulled } = practiceHost(folder)
    const c = createNewCards(host, { state: initialState(), copy: null, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    await c.event({ type: 'check-card', driveId: 'practice-old' })
    const running = c.event({ type: 'start' })
    await new Promise((r) => setTimeout(r, 120))
    pulled.add('practice-old')
    await running
    expect(c.view().page.lines.join(' ')).toMatch(/taken out/)
    pulled.delete('practice-old')
    await c.event({ type: 'check-card', driveId: 'practice-old' })
    expect(c.view().page.button?.id).toBe('copy')
  })

  it('a card pulled after the first written byte never says that nothing was changed', async () => {
    const folder = join(root, 'f')
    await ensurePracticeCards(folder)
    const { host, pulled } = practiceHost(folder)
    const c = createNewCards(host, { state: initialState(), copy: null, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    await c.event({ type: 'check-card', driveId: 'practice-old' })
    await c.event({ type: 'start' })
    await c.event({ type: 'next' })
    await c.event({ type: 'check-card', driveId: 'practice-new' })
    await c.event({ type: 'type-erase', text: 'ERASE' })
    const running = c.event({ type: 'start' })
    await new Promise((r) => setTimeout(r, 1500))
    pulled.add('practice-new')
    await running
    await c.event({ type: 'check-card', driveId: 'practice-new' })
    const text = c.view().page.lines.concat(c.view().page.reason).join(' ')
    expect(text).not.toMatch(/Nothing was changed|nothing was written/i)
    expect(text).toMatch(/partly written/)
  }, 30000)

  it('a write stopped before its first byte leaves the card file exactly as it was', async () => {
    const folder = join(root, 'g')
    await ensurePracticeCards(folder)
    const drive = practiceDrive('practice-new')!
    const before = readFileSync(join(folder, 'practice-new.img'))
    const copy = { file: join(folder, 'practice-old-copy.img'), cardBytes: 8 * 1024 * 1024, head: '', source: printOf(practiceDrive('practice-old')!) }
    await ensurePracticeCards(folder)
    await makePracticeWork(folder, () => false).copyOld(practiceDrive('practice-old')!, folder, () => undefined, new AbortController().signal)
    // The card looks pulled only once the write has begun: after the first check, before the first chunk.
    let calls = 0
    const work = makePracticeWork(folder, () => ++calls > 1)
    const outcome = await work.writeSystem(drive, { ...copy, head: 'x' }, () => undefined, new AbortController().signal)
    expect(outcome.status).toBe('pulled')
    expect((outcome as { touched?: string }).touched).toBe('no')
    expect(readFileSync(join(folder, 'practice-new.img')).equals(before)).toBe(true)
  }, 30000)
})
