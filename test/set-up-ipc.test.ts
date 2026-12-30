import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// #349: through the registered move handlers (a fake ipcMain, as in test/move-practice-two-cards.test.ts), every step
// refuses a wrong card id and a wrong value, and a right value is accepted (a positive control, so a refusal can't come
// from a broken handler). Practice cards only: fake cards in temporary folders.

const electron = vi.hoisted(() => ({
  userData: '',
  handlers: new Map<string, (...args: unknown[]) => unknown>()
}))
vi.mock('electron', () => ({
  app: { getPath: () => electron.userData, getVersion: () => '0.0.0-test' },
  ipcMain: { handle: (name: string, fn: (...args: unknown[]) => unknown) => electron.handlers.set(name, fn) },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  dialog: {},
  powerSaveBlocker: { start: () => 1, stop: () => undefined },
  shell: {}
}))

const drives = vi.hoisted(() => ({ list: [] as unknown[] }))
vi.mock('../src/core/drives', () => ({ listDrives: async () => drives.list }))

import { makeSampleCard } from '../src/core/sample'
import { loadHelpLevel } from '../src/main/help-level'
import { cleanupMovePractice, registerMoveHandlers, type MoveHost } from '../src/main/move'
import type { Drive } from '../src/core/types'

const SAMPLE = 'sample'
const NOT_A_CARD = 'not-a-card'
const WRONG_FOLDER = '../../outside'

let folder: string
let sample: Drive

function call(name: string, ...args: unknown[]): Promise<any> {
  const fn = electron.handlers.get(name)
  if (!fn) throw new Error(`no handler ${name}`)
  return Promise.resolve(fn({}, ...args))
}

/** Image checks report progress to the window that asked, so they need a sender. */
function callFromWindow(name: string, ...args: unknown[]): Promise<any> {
  const fn = electron.handlers.get(name)
  if (!fn) throw new Error(`no handler ${name}`)
  return Promise.resolve(fn({ sender: { send: () => undefined, isDestroyed: () => false } }, ...args))
}

function host(): MoveHost {
  return {
    findCard: async (id) => (id === SAMPLE ? sample : null),
    findBackupDrive: async () => null,
    writeBlocked: async () => false,
    claimBusy: () => true,
    releaseBusy: () => undefined,
    vaultFor: () => join(folder, 'vault')
  }
}

async function setAnswer(level: 'auto' | 'technical'): Promise<void> {
  await writeFile(join(electron.userData, 'help-level.json'), JSON.stringify({ level }))
  loadHelpLevel()
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'studio-setup-ipc-'))
  electron.userData = join(folder, 'user-data')
  await mkdir(electron.userData)
  await writeFile(join(electron.userData, 'move-settings.json'), JSON.stringify({ allowCardWriting: true }))
  sample = { ...(await makeSampleCard(join(folder, 'sample-card'))), id: SAMPLE, name: 'Sample card' }
  drives.list = []
  electron.handlers.clear()
  registerMoveHandlers(host(), 'helper-not-used-in-these-tests')
  await setAnswer('auto')
  await call('move:begin', SAMPLE)
})

afterEach(async () => {
  await cleanupMovePractice().catch(() => undefined)
  await rm(folder, { recursive: true, force: true })
})

describe('step 1 (copy): wrong ids are refused', () => {
  it('refuses a card id that is not a card', async () => {
    expect(await call('move:copy-choose', NOT_A_CARD)).toBeNull()
    expect(await call('move:copy-skip', NOT_A_CARD)).toBeNull()
  })

  it('refuses a step number that is not a step, and a step the person may not open yet', async () => {
    const before = (await call('move:view', SAMPLE))?.step
    const bad = await call('move:go', SAMPLE, 99)
    expect(bad === null || bad.step === before).toBe(true)
    const later = await call('move:go', SAMPLE, 7)
    expect(later === null || later.step !== 7).toBe(true)
  })

  it('refuses a step for a card that is not there', async () => {
    expect(await call('move:go', NOT_A_CARD, 2)).toBeNull()
  })
})

describe('step 2 (system): wrong values and ids are refused, right ones kept', () => {
  it('a system that is not in the list is refused and nothing is chosen', async () => {
    const view = await call('move:choose-system', SAMPLE, 'not-a-system')
    expect(view?.systemId ?? null).toBeNull()
    expect((await call('move:choose-system', SAMPLE, '../../etc/passwd'))?.systemId ?? null).toBeNull()
    expect((await call('move:choose-system', SAMPLE, 42))?.systemId ?? null).toBeNull()
  })

  it('a card id that is not a card gets nothing', async () => {
    expect(await call('move:choose-system', NOT_A_CARD, 'darkosre')).toBeNull()
    expect(await call('move:fill-system', NOT_A_CARD)).toBeNull()
  })

  it('positive control: the one tested system is filled in, in "Do it for me"', async () => {
    const view = await call('move:fill-system', SAMPLE)
    expect(view.systemId).toBe('darkosre')
    expect(view.systemFrom).toBe('R36S-V12 2023-08-18 Panel 4')
  })

  it('"Let me decide" fills in the same system, and a choice the person made is kept by a later fill', async () => {
    await setAnswer('technical')
    expect((await call('move:fill-system', SAMPLE)).systemId).toBe('darkosre')
    await setAnswer('auto')
    const chosen = await call('move:choose-system', SAMPLE, 'darkosen')
    expect(chosen.systemId).toBe('darkosen')
    const after = await call('move:fill-system', SAMPLE)
    expect(after.systemId).toBe('darkosen')
    expect(after.systemFrom).toBeNull()
  })
})

describe('step 5 (handheld model): wrong ids and folders are refused', () => {
  it('a folder outside the card is refused (null), for the sample and for an unknown card', async () => {
    expect(await call('move:model-plan', SAMPLE, WRONG_FOLDER)).toBeNull()
    expect(await call('move:model-plan', NOT_A_CARD, 'dtb/r36s/anything')).toBeNull()
    expect(await call('move:model-plan', SAMPLE, 42)).toBeNull()
  })
})

describe('step 7 (games card): wrong choices and ids are refused', () => {
  it('a choice that is not one of the two is refused', async () => {
    const view = await call('move:games-choice', SAMPLE, 'everything', null)
    const refused = view === null || view?.status === 'refused' || view?.status === 'failed' || view?.gamesCard == null
    expect(refused).toBe(true)
  })

  it('an unknown card id or a path as the card id is refused', async () => {
    const unknown = await call('move:games-choice', NOT_A_CARD, 'same', null)
    expect(unknown === null || unknown?.status === 'refused' || unknown?.status === 'failed').toBe(true)
    const path = await call('move:games-choice', SAMPLE, 'separate', WRONG_FOLDER)
    expect(path === null || path?.status === 'refused' || path?.status === 'failed' || path?.gamesCard == null).toBe(true)
  })
})

describe('step 3 (download and hash): wrong ids and values are refused', () => {
  it('the practice image is the one image step 3 takes from the practice card, and a real card gets no image from it', async () => {
    expect((await callFromWindow('move:practice-image', NOT_A_CARD))?.status).toBe('failed')
    const ok = await callFromWindow('move:practice-image', SAMPLE)
    expect(ok?.status === 'checked' || ok?.view?.image != null).toBe(true)
    expect((await callFromWindow('move:pick-image', SAMPLE))?.status).toBe('failed')
  })

  it('the practice image hands back the card view itself, not a copy wrapped in another result', async () => {
    const ok = await callFromWindow('move:practice-image', SAMPLE)
    expect(ok?.status).toBe('checked')
    expect(ok?.view?.copy).toBeDefined()
    expect(ok?.view?.image).not.toBeNull()
  })

  it('a typed hash that is not a hash, or not a string, is refused', async () => {
    await callFromWindow('move:practice-image', SAMPLE)
    const notHash = await call('move:hash-check', SAMPLE, '../../etc/passwd')
    expect(notHash === null || notHash.status !== 'matches').toBe(true)
    expect(await call('move:hash-check', SAMPLE, 123)).toBeNull()
    expect(await call('move:hash-check', NOT_A_CARD, 'a'.repeat(64))).toBeNull()
  })

  it('the "not checked" tick takes only true or false, and a card id that is not a card gets nothing', async () => {
    await callFromWindow('move:practice-image', SAMPLE)
    expect(await call('move:acknowledge-unchecked', SAMPLE, 'yes')).toBeNull()
    expect(await call('move:acknowledge-unchecked', NOT_A_CARD, true)).toBeNull()
  })
})

describe('step 4 (write): wrong ids and values are refused before anything is written', () => {
  it('a wrong typed word is refused, and a card id that is not a card or not text is refused', async () => {
    await callFromWindow('move:practice-image', SAMPLE)
    expect(await call('move:write', SAMPLE, 'any-card', 'not the word', false, false, false)).toEqual({ status: 'blocked', why: 'wrong-word' })
    expect(await call('move:write', SAMPLE, 42, 'not the word', false, false, false)).toEqual({ status: 'blocked', why: 'no-card' })
    expect(await call('move:write', NOT_A_CARD, 'any-card', 'not the word', false, false, false)).toEqual({ status: 'blocked', why: 'no-card' })
  })

  it('a practice run for a card id that is not there gets no plan', async () => {
    await callFromWindow('move:practice-image', SAMPLE)
    const bad = await call('move:practice-run', SAMPLE, NOT_A_CARD)
    expect(bad === null || bad?.status === 'failed' || bad?.status === 'refused' || bad?.status === 'blocked' || bad?.plan == null).toBe(true)
    expect(await call('move:practice-run', SAMPLE, 42)).toBeNull()
    expect(await call('move:practice-run', NOT_A_CARD, 'any-card')).toBeNull()
  })

  it('the Rufus step refuses a card id that is not a card', async () => {
    await callFromWindow('move:practice-image', SAMPLE)
    const bad = await call('move:rufus-card', SAMPLE, NOT_A_CARD)
    expect(bad?.status === 'failed' || bad?.reason === 'no-card').toBe(true)
  })

  it('the switch that allows writing takes only true or false', async () => {
    expect(await call('move:allow-writing', 'yes')).toBe(false)
  })
})

describe('step 6 (start it) and step 7 (copy the games): wrong ids and values are refused', () => {
  it('"it started" takes only true or false, and an unknown card gets nothing', async () => {
    expect(await call('move:started', NOT_A_CARD, true)).toBeNull()
    const view = await call('move:started', SAMPLE, 'yes')
    expect(view.started).toBe(false)
  })

  it('"it started" is refused before a handheld folder has been applied (step 5)', async () => {
    const view = await call('move:started', SAMPLE, true)
    expect(view.started).toBe(false)
  })

  it('the copy in step 7 is never done for an unknown card, or before a games choice', async () => {
    const unknown = await callFromWindow('move:bring-start', NOT_A_CARD)
    expect(unknown?.status).not.toBe('done')
    const noChoice = await callFromWindow('move:bring-start', SAMPLE)
    expect(noChoice?.status).not.toBe('done')
  })

  it('the games choice is refused for a path used as a card id', async () => {
    const view = await call('move:games-choice', SAMPLE, 'separate', WRONG_FOLDER)
    expect(view === null || view?.status === 'refused' || view?.status === 'failed' || view?.gamesCard == null).toBe(true)
  })
})
