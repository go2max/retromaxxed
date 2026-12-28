import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import rawGuide from '../data/battery.json'
import { loadBatteryGuide, parsePercent, readOvernight, READING_NOTE, type Claim } from '../src/core/battery'

const guide = loadBatteryGuide()

function allClaims(): { where: string; claim: Claim }[] {
  const out: { where: string; claim: Claim }[] = []
  guide.estimate.forEach((claim) => out.push({ where: 'estimate', claim }))
  guide.overnight.steps.forEach((claim) => out.push({ where: 'overnight', claim }))
  guide.related.forEach((claim) => out.push({ where: 'related', claim }))
  guide.systemTools.forEach((tool) => out.push({ where: `tool ${tool.name}`, claim: tool.claim }))
  for (const symptom of guide.symptoms) {
    symptom.safety.forEach((claim) => out.push({ where: `${symptom.id} safety`, claim }))
    symptom.explanation.forEach((claim) => out.push({ where: `${symptom.id} explanation`, claim }))
    symptom.steps.forEach((claim) => out.push({ where: `${symptom.id} steps`, claim }))
  }
  return out
}

/** A copy of the real data with one change, so damaged input can be tried. */
function changed(edit: (data: any) => void): unknown {
  const copy = JSON.parse(JSON.stringify(rawGuide))
  edit(copy)
  return copy
}

describe('battery words', () => {
  it('is never weaker than the fire service: any warning sign means calling for help', () => {
    const swollen = guide.symptoms.find((s) => s.id === 'swollen')!
    const text = swollen.safety.map((c) => c.text).join(' ')
    expect(text).toMatch(/call 911 if you notice/)
    expect(text).toMatch(/smoking or hissing/)
  })

  it('loads the real data and offers every symptom the issue asks for', () => {
    expect(guide.symptoms.map((s) => s.id)).toEqual(['jumping', 'fast-drain', 'drain-off', 'shutdown', 'wont-charge', 'swollen'])
    for (const symptom of guide.symptoms) {
      expect(symptom.steps.length).toBeGreaterThan(0)
    }
  })

  it('gives every claim a source on the list, or marks it as this app advice', () => {
    for (const { where, claim } of allClaims()) {
      if ('advice' in claim) {
        expect(claim.advice, where).toBe(true)
      } else {
        expect(Object.keys(guide.sources), where).toContain(claim.source)
      }
    }
  })

  it('takes swollen safety wording only from official bodies', () => {
    const swollen = guide.symptoms.find((s) => s.id === 'swollen')!
    const sourced = swollen.safety.flatMap((c) => ('source' in c ? [c.source] : []))
    expect(new Set(sourced)).toEqual(new Set(['lafd', 'epa']))
    for (const id of ['lafd', 'epa']) {
      expect(guide.sources[id]!.publisher).toMatch(/official|agency|fire/i)
    }
  })

  it('shows the safety message first for swollen, and only there', () => {
    const swollen = guide.symptoms.find((s) => s.id === 'swollen')!
    expect(swollen.safety.length).toBeGreaterThan(0)
    expect(swollen.safety[0]!.text).toMatch(/stop using/i)
    for (const symptom of guide.symptoms.filter((s) => s.id !== 'swollen')) {
      expect(symptom.safety).toEqual([])
    }
  })

  it('never suggests carrying on, charging or reviving a swollen battery', () => {
    const swollen = guide.symptoms.find((s) => s.id === 'swollen')!
    const text = [...swollen.safety, ...swollen.explanation, ...swollen.steps].map((c) => c.text).join('\n')
    expect(text).not.toMatch(/keep (using|charging)|carry on|continue|still work|plug (it|the battery) in|top (it )?up|charge it (now|again|up)/i)
    expect(text).not.toMatch(/solder|reviv|revive|pry|open the (battery|case)|cut the|jump-start|refurbish/i)
  })

  it('never invents battery lives or times', () => {
    for (const { claim } of allClaims()) {
      expect(claim.text).not.toMatch(/\b\d+(\.\d+)?\s*(hours?|hrs?|minutes?|mins?|days?)\b/i)
      expect(claim.text).not.toMatch(/\blasts? (for )?\d/i)
    }
  })

  it('keeps every source as plain text with a read date', () => {
    for (const source of Object.values(guide.sources)) {
      expect(source.read).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(source.url).toMatch(/^https?:\/\//)
    }
  })

  it('does not reach for the file system, electron or the card', () => {
    const code = readFileSync(join(__dirname, '..', 'src', 'core', 'battery.ts'), 'utf8')
    expect(code).not.toMatch(/from ['"](node:)?(fs|child_process|electron)/)
  })

  it('refuses damaged words: a claim with no source', () => {
    const bad = changed((d) => {
      d.estimate.push({ text: 'A claim with nothing behind it.' })
    })
    expect(() => loadBatteryGuide(bad)).toThrow(/neither a source nor/)
  })

  it('refuses damaged words: a claim naming an unknown source', () => {
    const bad = changed((d) => {
      d.symptoms[1].steps[0].source = 'made-up'
    })
    expect(() => loadBatteryGuide(bad)).toThrow(/unknown source/)
  })

  it('refuses damaged words: safety wording on a symptom other than swollen', () => {
    const bad = changed((d) => {
      d.symptoms[0].safety = [{ text: 'Stop.', advice: true }]
    })
    expect(() => loadBatteryGuide(bad)).toThrow(/only the swollen symptom/)
  })

  it('refuses damaged words: swollen with no safety message', () => {
    const bad = changed((d) => {
      d.symptoms.find((s: any) => s.id === 'swollen').safety = []
    })
    expect(() => loadBatteryGuide(bad)).toThrow(/no safety message/)
  })

  it('refuses damaged words: a missing or empty part', () => {
    expect(() => loadBatteryGuide(null)).toThrow()
    expect(() => loadBatteryGuide(changed((d) => (d.sources.lafd.url = 'javascript:alert(1)')))).toThrow(/bad address/)
    expect(() => loadBatteryGuide(changed((d) => (d.symptoms[1].steps = [])))).toThrow(/is empty/)
  })

  it('refuses a claim that is too long to read on a small screen', () => {
    const bad = changed((d) => {
      d.estimate[0].text = 'x'.repeat(401)
    })
    expect(() => loadBatteryGuide(bad)).toThrow(/too long/)
  })
})

describe('parsePercent', () => {
  it('takes whole numbers from 0 to 100 only', () => {
    expect(parsePercent('0')).toBe(0)
    expect(parsePercent(' 87 ')).toBe(87)
    expect(parsePercent('100')).toBe(100)
    for (const bad of ['', '101', '-1', '1.5', 'abc', '1e2', '1000', '50%']) {
      expect(parsePercent(bad), bad).toBeNull()
    }
  })
})

describe('readOvernight', () => {
  it('asks for both readings when one is missing or unreadable', () => {
    const r = readOvernight({ start: '90', end: '' }, { start: '90', end: '80' })
    expect(r.offDrop).toBeNull()
    expect(r.sleepDrop).toBeNull()
    expect(r.lines[0]).toMatch(/Enter a starting and a morning percentage/)
    expect(readOvernight({ start: '90', end: '80' }, { start: '101', end: '80' }).sleepDrop).toBeNull()
  })

  it('refuses a morning figure higher than the start, which means it was charged between', () => {
    const r = readOvernight({ start: '60', end: '80' }, { start: '90', end: '80' })
    expect(r.offDrop).toBeNull()
    expect(r.lines[0]).toMatch(/higher than its starting one/)
  })

  it('shows the drops and which test lost more', () => {
    const more = readOvernight({ start: '90', end: '84' }, { start: '90', end: '70' })
    expect(more.offDrop).toBe(6)
    expect(more.sleepDrop).toBe(20)
    expect(more.lines).toContain('On this pair of nights, sleep lost more than off.')

    const less = readOvernight({ start: '90', end: '60' }, { start: '90', end: '88' })
    expect(less.lines).toContain('On this pair of nights, off lost more than sleep.')

    const same = readOvernight({ start: '90', end: '80' }, { start: '70', end: '60' })
    expect(same.lines).toContain('On this pair of nights, off and sleep lost the same.')
  })

  it('always says the figures are estimates and one night proves little', () => {
    const r = readOvernight({ start: '90', end: '84' }, { start: '90', end: '70' })
    expect(r.lines[r.lines.length - 1]).toBe(READING_NOTE)
    expect(READING_NOTE).toMatch(/estimates/)
    expect(READING_NOTE).toMatch(/One pair of nights proves very little/)
  })
})
