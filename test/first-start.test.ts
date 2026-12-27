import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import rawData from '../data/first-start.json'
import {
  FIRST_START,
  GENERAL_ID,
  detectFirstStart,
  escapeHtml,
  firstStartChoices,
  firstStartFor,
  firstStartPage,
  firstStartText,
  isFirstStartChoice,
  readFirstStart
} from '../src/core/first-start'
import { SYSTEMS } from '../src/core/systems'
import type { Partition } from '../src/core/types'
import { tool } from '../src/main/tools/first-start'
import type { ToolContext } from '../src/core/tool-types'

const DATE = /^\d{4}-\d{2}-\d{2}$/
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCREEN_FILES = [
  'data/first-start.json',
  'src/core/first-start.ts',
  'src/main/tools/first-start.ts',
  'src/renderer/src/tools/first-start/tool.tsx'
]
const STEP_KEYS = ['model', 'write', 'format', 'eject', 'second-card', 'insert', 'charger', 'power-on', 'restarts', 'menu', 'games']
const SYSTEM_IDS = ['darkosre', 'darkosen', 'darkos', 'arkos4clone']

function part(label: string | null, mountPath: string | null = null): Partition {
  return { label, filesystem: null, size: null, mountPath }
}

describe('first-start data', () => {
  it('lists the four maintained systems and the general plan, with system ids from data/systems.json', () => {
    const ids = firstStartChoices().map((c) => c.id)
    expect(new Set(ids)).toEqual(new Set([...SYSTEM_IDS, GENERAL_ID]))
    for (const id of SYSTEM_IDS) expect(SYSTEMS.some((s) => s.id === id)).toBe(true)
    expect(firstStartChoices().find((c) => c.id === 'darkosen')?.name).toBe('dArkOSen')
  })

  it('gives every system every step, in the same order', () => {
    for (const id of SYSTEM_IDS) {
      const plan = firstStartFor(id)
      expect(plan.general).toBe(false)
      expect(plan.steps.map((s) => s.key)).toEqual(STEP_KEYS)
      for (const step of plan.steps) expect(step.text.trim().length).toBeGreaterThan(0)
    }
    expect(firstStartFor(null).steps.map((s) => s.key)).toEqual(STEP_KEYS)
  })

  it('gives every fact a source with a date, and no http links', () => {
    for (const id of [...SYSTEM_IDS, GENERAL_ID]) {
      const plan = firstStartFor(id)
      for (const step of plan.steps) {
        expect(step.sources.length).toBeGreaterThan(0)
        for (const src of step.sources) expect(src.checked).toMatch(DATE)
      }
      for (const src of plan.sources) {
        expect(src.checked).toMatch(DATE)
        expect(src.url === null || src.url.startsWith('https://')).toBe(true)
      }
    }
    for (const [id, src] of FIRST_START.sources) expect(src.checked, id).toMatch(DATE)
  })

  it('loads every part that has a source, so no part is unnamed', () => {
    for (const sys of rawData.systems) {
      const loaded = FIRST_START.systems.get(sys.id)
      expect(loaded, sys.id).toBeDefined()
      for (const key of Object.keys(sys.parts)) expect(loaded!.parts.has(key), `${sys.id} ${key}`).toBe(true)
    }
  })

  it('names every source in every plan, and keeps no maintainer or issue-number wording', () => {
    for (const c of firstStartChoices()) {
      const plan = firstStartFor(c.id)
      for (const step of plan.steps) {
        expect(step.sources.length, `${c.id} ${step.key}`).toBeGreaterThan(0)
        for (const src of step.sources) expect(src.title.trim().length).toBeGreaterThan(0)
      }
      const shown = firstStartText(plan) + firstStartPage(plan)
      expect(/maintainer|issue #/i.test(shown), c.id).toBe(false)
    }
    for (const file of SCREEN_FILES) {
      const body = readFileSync(join(ROOT, file), 'utf8')
      expect(/maintainer|issue #/i.test(body), file).toBe(false)
    }
  })

  it('keeps the facts the project guides state', () => {
    const darkosre = firstStartFor('darkosre')
    expect(darkosre.steps.find((s) => s.key === 'charger')?.text).toMatch(/Do not have the charger plugged in/)
    expect(darkosre.steps.find((s) => s.key === 'power-on')?.text).toMatch(/2 to 3 minutes/)
    expect(darkosre.steps.find((s) => s.key === 'restarts')?.known).toBe(false)
    expect(darkosre.steps.find((s) => s.key === 'model')?.text).toMatch(/SELECT MODEL/)

    const darkosen = firstStartFor('darkosen')
    expect(darkosen.steps.find((s) => s.key === 'model')?.text).toMatch(/SELECT MODEL\.bat/)
    expect(darkosen.steps.find((s) => s.key === 'restarts')?.text).toMatch(/reboots twice/)
    expect(darkosen.steps.find((s) => s.key === 'write')?.text).toMatch(/Rufus/)

    const darkos = firstStartFor('darkos')
    expect(darkos.steps.find((s) => s.key === 'write')?.text).toMatch(/Rufus/)
    expect(darkos.steps.find((s) => s.key === 'games')?.text).toMatch(/exFAT/)
    expect(darkos.steps.find((s) => s.key === 'games')?.sources.map((s) => s.id)).toContain('darkos-script')
    expect(darkos.steps.find((s) => s.key === 'second-card')?.sources.map((s) => s.id)).toEqual(['app-advice'])
    expect(darkos.steps.find((s) => s.key === 'charger')?.sources.map((s) => s.id)).toEqual(['app-advice'])
    expect(firstStartFor('darkosen').steps.find((s) => s.key === 'games')?.known).toBe(false)
  })

  it('shows arkos4clone as the exception on the charger, not the general step', () => {
    const charger = firstStartFor('arkos4clone').steps.find((s) => s.key === 'charger')!
    expect(charger.known).toBe(true)
    expect(charger.text).toMatch(/Connect the charger before you power on/)
  })

  it('shows facts a system does not give as not known, with the general advice under them', () => {
    const restarts = firstStartFor('arkos4clone').steps.find((s) => s.key === 'restarts')!
    expect(restarts.known).toBe(false)
    expect(restarts.text.startsWith('Not known for arkos4clone.')).toBe(true)
    expect(restarts.text).toMatch(/General advice: The handheld may show progress messages/)
    expect(firstStartFor('arkos4clone').steps.find((s) => s.key === 'power-on')!.text).toMatch(/gives no time/)
  })

  it('labels the general plan as general, with general advice only', () => {
    const plan = firstStartFor(GENERAL_ID)
    expect(plan.general).toBe(true)
    expect(plan.name).toBe('General steps')
    expect(plan.steps.every((s) => s.known === false)).toBe(true)
    expect(plan.steps.find((s) => s.key === 'charger')?.text).toMatch(/^Leave the charger unplugged/)
    expect(plan.steps.find((s) => s.key === 'insert')?.text).toMatch(/TF1/)
  })

  it("has the three 'It didn't work' branches, with the issue links", () => {
    const plan = firstStartFor('darkos')
    expect(plan.troubles.map((t) => t.key)).toEqual(['black', 'stuck', 'games-space'])
    const black = plan.troubles.find((t) => t.key === 'black')!
    expect(black.text).toMatch(/Hardware files tab/)
    expect(black.text).toMatch(/Black screen helper in the Tools tab/)
    expect(black.links).toEqual([])
    expect(plan.troubles.find((t) => t.key === 'games-space')!.notes.map((n) => n.text).join(' ')).toMatch(/GParted/)
  })

  it('puts a Panel 9 note under the black-screen branch for dArkOSRE only', () => {
    const black = (id: string) => firstStartFor(id).troubles.find((t) => t.key === 'black')!
    expect(black('darkosre').notes.map((n) => n.text).join(' ')).toMatch(/Panel 9/)
    expect(black('darkos').notes).toEqual([])
  })
})

describe('choosing a plan', () => {
  it('accepts only listed ids', () => {
    expect(isFirstStartChoice('darkos')).toBe(true)
    expect(isFirstStartChoice(GENERAL_ID)).toBe(true)
    for (const bad of ['../x', 'constructor', '__proto__', '', 5, null, undefined]) {
      expect(isFirstStartChoice(bad)).toBe(false)
    }
  })

  it('falls back to the general plan for null, unknown or odd ids', () => {
    for (const id of [null, undefined, 'nope', 'constructor', '__proto__']) {
      const plan = firstStartFor(id as string | null)
      expect(plan.general).toBe(true)
      expect(plan.id).toBe(GENERAL_ID)
    }
  })
})

describe('reading damaged data', () => {
  const raw = {
    steps: [
      { key: 'model', title: 'Choose the model' },
      { key: 'model', title: 'Duplicate, ignored' },
      { key: 'write', title: 'Write the image' },
      { key: 'eject' },
      'garbage'
    ],
    troubles: [
      { key: 'black', title: 'Black', text: 'Check the panel.', source: 's1' },
      { key: 'odd', title: 'Odd', text: 'No source, so dropped' }
    ],
    general: { name: 'General', parts: { model: { text: 'General model advice.', source: 's1' }, write: { text: 'Dropped: bad source.', source: 'missing' } } },
    sources: {
      s1: { title: 'Good source', url: 'https://example.org/guide', checked: '2026-12-27' },
      insecure: { title: 'Plain web', url: 'http://example.org/guide', checked: '2026-12-27' },
      baddate: { title: 'Bad date', url: null, checked: '27/12/2026' }
    },
    systems: [
      { id: 'darkos', parts: { model: { text: 'Good model text.', source: 's1' } } },
      { id: 'darkosre', parts: { model: { text: 'Cited to a source with no https.', source: 'insecure' }, write: { text: 'Cited to a bad date.', source: 'baddate' } } },
      { id: 'not-listed', parts: { model: { text: 'Dropped: not in data/systems.json.', source: 's1' } } },
      { id: 'darkosen', parts: { model: { use: 'general' } } },
      'garbage',
      null
    ]
  }

  it('keeps what is sound and drops what is not, without throwing', () => {
    const data = readFirstStart(raw)
    expect(data.steps.map((s) => s.key)).toEqual(['model', 'write'])
    expect([...data.sources.keys()]).toEqual(['s1'])
    expect(data.troubles.map((t) => t.key)).toEqual(['black'])
    expect(data.systems.has('not-listed')).toBe(false)
    expect([...data.systems.keys()].sort()).toEqual(['darkos', 'darkosen', 'darkosre'])
  })

  it('shows a part with a bad source as not known, and uses general advice for "use general"', () => {
    const data = readFirstStart(raw)
    const darkos = firstStartFor('darkos', data)
    expect(darkos.steps.find((s) => s.key === 'model')).toMatchObject({ text: 'Good model text.', known: true })
    const darkosre = firstStartFor('darkosre', data)
    expect(darkosre.steps.find((s) => s.key === 'model')!.known).toBe(false)
    expect(darkosre.steps.find((s) => s.key === 'model')!.text).toMatch(/^Not known for dArkOSRE\. General advice: General model advice\./)
    expect(darkosre.steps.find((s) => s.key === 'write')!.text).toMatch(/^Not known for dArkOSRE\. General advice: /)
    expect(firstStartFor('darkosen', data).steps.find((s) => s.key === 'model')).toMatchObject({ text: 'General model advice.', known: true })
  })

  it('reads nothing usable from null or garbage', () => {
    for (const bad of [null, 'text', 42, [], { steps: 'nope', systems: { a: 1 } }]) {
      const data = readFirstStart(bad)
      expect(data.steps).toEqual([])
      expect(data.troubles).toEqual([])
      expect(data.systems.size).toBe(0)
      const plan = firstStartFor('darkos', data)
      expect(plan.general).toBe(true)
      expect(plan.steps).toEqual([])
    }
  })

  it('reads the shipped data with nothing dropped', () => {
    const data = readFirstStart(rawData)
    expect(data.steps.length).toBe(STEP_KEYS.length)
    expect(data.systems.size).toBe(SYSTEM_IDS.length)
    expect(data.troubles.length).toBe(3)
  })
})

describe('detecting the system from the card', () => {
  it('does not name one ArkOS-family system: the person chooses', () => {
    const partitions = [part('EASYROMS', '/m/games'), part('BOOT', '/m/boot')]
    const snapshot = JSON.stringify(partitions)
    const result = detectFirstStart(partitions, true)
    expect(result.family).toBe('arkos-family')
    expect(result.suggested).toBeNull()
    expect(result.evidence.join(' ')).toMatch(/choose one/)
    expect(JSON.stringify(partitions)).toBe(snapshot)
  })

  it('suggests general steps for EmuELEC-type and unknown cards', () => {
    const emuelec = detectFirstStart([part('EMUELEC')], false)
    expect(emuelec.family).toBe('emuelec-family')
    expect(emuelec.suggested).toBe(GENERAL_ID)
    const unknown = detectFirstStart([], false)
    expect(unknown.family).toBe('unknown')
    expect(unknown.suggested).toBe(GENERAL_ID)
    expect(unknown.evidence.join(' ')).toMatch(/general steps/)
  })
})

describe('text and page', () => {
  it('writes the plan as plain text with sources and the not-known wording', () => {
    const text = firstStartText(firstStartFor('arkos4clone'))
    expect(text).toMatch(/^First start checklist: arkos4clone/)
    expect(text).toMatch(/Not known for arkos4clone\. General advice: The handheld may show progress/)
    expect(text).toMatch(/Connect the charger before you power on/)
    expect(text).toMatch(/Source: arkos4clone wiki home, checked 2026-12-27/)
    expect(text).toMatch(/Black screen helper in the Tools tab/)
  })

  it('says the general plan is not from a project guide', () => {
    expect(firstStartText(firstStartFor(null))).toMatch(/not from any project's guide/)
  })

  it('makes a page that escapes every text from the data', () => {
    const data = readFirstStart({
      ...rawData,
      steps: [{ key: 'model', title: '<img src=x onerror=alert(1)>' }],
      general: { name: 'General', parts: { model: { text: '<script>alert(1)</script>', source: 'app-advice' } } }
    })
    const page = firstStartPage(firstStartFor(null, data))
    expect(page).not.toMatch(/<img src=x/)
    expect(page).not.toMatch(/<script>alert/)
    expect(page).toMatch(/&lt;img src=x onerror=alert\(1\)&gt;/)
    expect(page).toMatch(/&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
    expect(page.startsWith('<!doctype html>')).toBe(true)
  })

  it('escapes all five HTML characters', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;')
  })
})

describe('the tool actions', () => {
  // A context that refuses anything that would change the card or write a file it was not given.
  const context = (over: Partial<ToolContext> = {}): ToolContext =>
    ({
      drive: { id: 'test', name: 'Test card', size: null, bus: null, removable: true, system: false, partitions: [] },
      vault: '',
      signal: new AbortController().signal,
      progress() {},
      change: async () => {
        throw new Error('the checklist must not change the card')
      },
      record: async () => {
        throw new Error('the checklist must not record a change')
      },
      askSave: async () => null,
      askOpen: async () => [],
      ...over
    }) as ToolContext

  it('loads with what the card suggests and every plan, changing nothing', async () => {
    const value = (await tool.actions.load!(context(), undefined)) as {
      detection: { family: string; suggested: string | null }
      choices: { id: string }[]
      plans: { id: string }[]
    }
    expect(value.detection.family).toBe('unknown')
    expect(value.detection.suggested).toBe(GENERAL_ID)
    expect(value.plans.map((p) => p.id)).toEqual(value.choices.map((c) => c.id))
  })

  it('saves nothing when the person cancels the save dialog', async () => {
    const asked: string[][] = []
    const result = await tool.actions.save!(
      context({
        askSave: async (name, extensions) => {
          asked.push([name, ...extensions])
          return null
        }
      }),
      { id: 'darkos', format: 'page' }
    )
    expect(result).toEqual({ saved: false })
    expect(asked).toEqual([['first-start-darkos.html', 'html']])
  })

  it('refuses unknown checklists and formats before asking for a path', async () => {
    let asked = false
    const ctx = context({
      askSave: async () => {
        asked = true
        return null
      }
    })
    for (const args of [
      { id: '../x', format: 'text' },
      { id: 'darkos', format: 'exe' },
      { id: 'darkos' },
      'darkos',
      null
    ]) {
      await expect(tool.actions.save!(ctx, args)).rejects.toThrow()
    }
    expect(asked).toBe(false)
  })
})
