import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CardLocks } from '../src/core/card-locks'
import { CardBlockedError, CardBusyError, claimForChange, runCardChange } from '../src/core/tool-change'
import type { WriteGate } from '../src/core/write-gate'

// The job kinds the app runs, and the claim each takes. A tool change claims its card and its vault (shared),
// a whole-app job claims everything, and a background copy takes no claim: it yields to any job on its own card.
const VAULT_ONE = '/vault/one'
const VAULT_TWO = '/vault/two'

type Kind = 'tool-change' | 'whole-app' | 'background-copy'

/** Takes the claim the job kind would take, on card `cardId`, using vault `vault`. True when it got it (or takes none). */
function claimOf(locks: CardLocks, kind: Kind, job: string, cardId: string, vault: string): boolean {
  if (kind === 'background-copy') {
    // Reads only: it yields to a job on its own card (cardBusy in index.ts) and holds no claim.
    return locks.onCard(cardId).length === 0
  }
  if (kind === 'whole-app') return locks.claim({ job, wholeApp: true }).ok
  return claimForChange(locks, job, cardId, [], [vault]).ok
}

/** Two jobs: the first holds its claim, the second asks. Expected: may the second start? */
type Row = { first: Kind; second: Kind; sameCard: boolean; sameVault: boolean; allowed: boolean; why: string }

const rows: Row[] = [
  { first: 'tool-change', second: 'tool-change', sameCard: true, sameVault: true, allowed: false, why: 'one writer per card' },
  { first: 'tool-change', second: 'tool-change', sameCard: false, sameVault: true, allowed: false, why: 'the two cards share one vault folder' },
  { first: 'tool-change', second: 'tool-change', sameCard: false, sameVault: false, allowed: true, why: 'two cards, two folders' },
  { first: 'tool-change', second: 'whole-app', sameCard: true, sameVault: true, allowed: false, why: 'whole app waits for every job' },
  { first: 'tool-change', second: 'whole-app', sameCard: false, sameVault: false, allowed: false, why: 'whole app is alone' },
  { first: 'whole-app', second: 'tool-change', sameCard: true, sameVault: true, allowed: false, why: 'nothing starts while the whole app runs' },
  { first: 'whole-app', second: 'tool-change', sameCard: false, sameVault: false, allowed: false, why: 'nothing starts while the whole app runs' },
  { first: 'whole-app', second: 'whole-app', sameCard: false, sameVault: false, allowed: false, why: 'one whole-app job at a time' },
  { first: 'tool-change', second: 'background-copy', sameCard: true, sameVault: true, allowed: false, why: 'the copy yields to a change on its card' },
  { first: 'tool-change', second: 'background-copy', sameCard: false, sameVault: false, allowed: true, why: 'the copy does not yield to another card' },
  { first: 'background-copy', second: 'tool-change', sameCard: true, sameVault: true, allowed: true, why: 'a copy holds no claim; the change still runs and the copy stops at its next step' },
  { first: 'background-copy', second: 'whole-app', sameCard: false, sameVault: false, allowed: true, why: 'a copy holds no claim' }
]

describe('card jobs: every pair of job kinds, on the same card and on different cards', () => {
  for (const row of rows) {
    const where = row.sameCard ? 'the same card' : 'different cards'
    const vaults = row.sameVault ? 'one vault' : 'two vaults'
    it(`${row.first} then ${row.second}, ${where}, ${vaults}: ${row.allowed ? 'allowed' : 'refused'} (${row.why})`, () => {
      const locks = new CardLocks()
      const firstCard = 'card-a'
      const secondCard = row.sameCard ? 'card-a' : 'card-b'
      const secondVault = row.sameVault ? VAULT_ONE : VAULT_TWO
      const first = claimOf(locks, row.first, 'First job', firstCard, VAULT_ONE)
      expect(first).toBe(true)
      const second = claimOf(locks, row.second, 'Second job', secondCard, secondVault)
      expect(second).toBe(row.allowed)
    })
  }
})

describe('card jobs: the window is told which job is in the way', () => {
  it('a second tool on the same card is refused with a sentence that names the running job', async () => {
    const locks = new CardLocks()
    const running = claimForChange(locks, 'fill from folder', 'card-a', [], [VAULT_ONE])
    expect(running.ok).toBe(true)
    const deps = {
      gate: async () => ({ ok: true as const, note: null }) as unknown as WriteGate,
      claim: () => claimForChange(locks, 'check up', 'card-a', [], [VAULT_ONE]),
      assertNoFlash: () => {},
    }
    let ran = false
    const error = await runCardChange(async () => { ran = true }, deps).catch((e: unknown) => e)
    expect(ran).toBe(false)
    expect(error).toBeInstanceOf(CardBusyError)
    expect((error as CardBusyError).sentence).toBe('fill from folder is using this card. Wait for it to finish, then try again.')
  })

  it('a change on another card that uses the same folder is named as running on a card this one uses', () => {
    const locks = new CardLocks()
    claimForChange(locks, 'fill from folder', 'card-a', [], [VAULT_ONE])
    const second = claimForChange(locks, 'copy saves', 'card-b', [], [VAULT_ONE])
    expect(second.ok).toBe(false)
    if (!second.ok) expect(second.sentence).toBe('fill from folder is using a card that is needed here. Wait for it to finish, then try again.')
  })

  it('a card picked as the source of a fill is claimed for read: a write there is refused', () => {
    const locks = new CardLocks()
    const fill = claimForChange(locks, 'fill from folder', 'card-b', ['card-a'], [VAULT_TWO])
    expect(fill.ok).toBe(true)
    const writeOnSource = claimForChange(locks, 'format', 'card-a', [], [VAULT_ONE])
    expect(writeOnSource.ok).toBe(false)
    const readOnSource = claimForChange(locks, 'check up', 'card-c', ['card-a'], [VAULT_ONE])
    expect(readOnSource.ok).toBe(true)
  })
})

describe('card jobs: two real writes at once, one stopped half way', () => {
  let root: string
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'card-jobs-'))
  })
  afterAll(async () => {
    await rm(root, { recursive: true, force: true })
  })

  /** A fill of `count` files of `size` bytes, written to `folder`. Checks the signal between files, like a fill does. */
  async function fill(folder: string, count: number, size: number, signal?: AbortSignal): Promise<number> {
    await mkdir(folder, { recursive: true })
    let written = 0
    for (let i = 0; i < count; i++) {
      if (signal?.aborted) break
      const bytes = Buffer.alloc(size, (i * 7 + folder.length) % 251)
      await writeFile(`${folder}/file-${String(i).padStart(3, '0')}.bin`, bytes)
      written++
      await new Promise((resolve) => setImmediate(resolve))
    }
    return written
  }

  it('the stopped fill keeps its finished files, and the complete fill is byte for byte right', async () => {
    const locks = new CardLocks()
    const gate = async () => ({ ok: true as const, note: null }) as unknown as WriteGate
    const stopper = new AbortController()
    const one = join(root, 'card-one')
    const two = join(root, 'card-two')
    const countOne = 40
    const sizeOne = 4096
    const countTwo = 30
    const sizeTwo = 2048
    const runs = Promise.all([
      runCardChange(() => fill(one, countOne, sizeOne, stopper.signal), {
        gate,
        claim: () => claimForChange(locks, 'fill card one', 'card-one', [], [join(root, 'mount-one')]),
        assertNoFlash: () => {}
      }),
      runCardChange(() => fill(two, countTwo, sizeTwo), {
        gate,
        claim: () => claimForChange(locks, 'fill card two', 'card-two', [], [join(root, 'mount-two')]),
        assertNoFlash: () => {}
      })
    ])
    // Stop the first one half way, once it has written some files and the second is running too.
    while ((await readdir(one).catch(() => [])).length < 3) await new Promise((resolve) => setTimeout(resolve, 1))
    stopper.abort()
    const [writtenOne, writtenTwo] = await runs
    expect(writtenTwo).toBe(countTwo)
    expect(writtenOne).toBeGreaterThan(0)
    expect(writtenOne).toBeLessThan(countOne)
    // The complete fill: every file is there, and each one is the right bytes.
    for (let i = 0; i < countTwo; i++) {
      const got = await readFile(`${two}/file-${String(i).padStart(3, '0')}.bin`)
      expect(got.equals(Buffer.alloc(sizeTwo, (i * 7 + two.length) % 251))).toBe(true)
    }
    // The stopped one has only the files it finished, each complete.
    for (let i = 0; i < writtenOne; i++) {
      const got = await readFile(`${one}/file-${String(i).padStart(3, '0')}.bin`)
      expect(got.length).toBe(sizeOne)
    }
    expect(locks.busy()).toBe(false)
  })

  it('a card pulled beside a running fill: the other fill finishes and the pulled card is refused', async () => {
    const locks = new CardLocks()
    const gate = async (pulled: boolean) => (pulled ? { ok: false as const, sentence: 'This card was taken out. Nothing was changed.', detail: '', lines: [], offerBackup: false, checkedOn: '' } : { ok: true as const, note: null })
    const running = runCardChange(() => new Promise<string>((resolve) => setTimeout(() => resolve('done'), 20)), {
      gate: async () => (await gate(false)) as unknown as WriteGate,
      claim: () => claimForChange(locks, 'fill card one', 'card-one', [], [join(root, 'mount-one')]),
      assertNoFlash: () => {}
    })
    const pulled = runCardChange(async () => 'never', {
      gate: async () => (await gate(true)) as unknown as WriteGate,
      claim: () => claimForChange(locks, 'fill card two', 'card-two', [], [join(root, 'mount-two')]),
      assertNoFlash: () => {}
    }).catch((e: unknown) => e)
    expect(await pulled).toBeInstanceOf(CardBlockedError)
    expect(await running).toBe('done')
    expect(locks.busy()).toBe(false)
  })
})
