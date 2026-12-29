import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { applyPlan, checkChanges, planFiles } from '../src/core/changes'
import { changeSentence } from '../src/core/crash-note'
import type { Drive } from '../src/core/types'
import { cardOf, put } from './saves-helpers'

/*
 * #337: after a crash during a change, the start-up sentence comes from the card's own change log (checkChanges, the
 * same check the Overview uses). These tests run that real check on a real change, finished and stopped.
 */

const ZIP = 'gba/Beta (USA).zip'
let root: string

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-crash-change-'))
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

async function freshCard(name: string): Promise<{ games: string; drive: Drive }> {
  const games = join(root, name, 'EASYROMS')
  await mkdir(games, { recursive: true })
  await put(games, ZIP, 'beta rom')
  return { games, drive: cardOf(name, [{ label: 'EASYROMS', mountPath: games }]) }
}

async function sentenceFor(drive: Drive): Promise<string> {
  const check = await checkChanges(drive)
  return changeSentence(check ? check.interrupted.length : null)
}

describe('the sentence after a crash during a change', () => {
  it('says the change was finished when the change log has no unfinished change', async () => {
    const { drive } = await freshCard('finished')
    const plan = await planFiles(drive, [ZIP], 'Set aside the rom')
    expect((await applyPlan(drive, plan)).status).toBe('done')
    expect(await sentenceFor(drive)).toBe("Your card's last change was finished: see History.")
  })

  it('says the change was not finished when its record was left running', async () => {
    const { games, drive } = await freshCard('stopped')
    const plan = await planFiles(drive, [ZIP], 'Set aside the rom')
    const outcome = await applyPlan(drive, plan)
    expect(outcome.status).toBe('done')
    const id = outcome.status === 'done' ? outcome.changeId : ''
    const path = join(games, '.rk3326-studio', 'history', `${id}.json`)
    const data = JSON.parse(await readFile(path, 'utf8')) as { state: string }
    data.state = 'running'
    await writeFile(path, JSON.stringify(data, null, 2) + '\n')
    expect(await sentenceFor(drive)).toBe("Your card's last change was not finished: see History.")
  })

  it('says it could not be checked when no card can be read', () => {
    expect(changeSentence(null)).toBe("Your card's last change could not be checked, so it may not be finished: connect the card and see History.")
  })
})
