import { describe, expect, it } from 'vitest'
import { groupSameTitles, sameTitleWords, titleKey } from '../src/core/same-title'

// Names are made up.

describe('same title', () => {
  it('takes region, revision and version tags off the name', () => {
    expect(titleKey('Marble Quest (USA) (Rev 1).cue')).toBe('marble quest')
    expect(titleKey('Marble Quest (Europe).chd')).toBe('marble quest')
    expect(titleKey('Marble Quest v1.1.cue')).toBe('marble quest')
    expect(titleKey('Marble Quest (Rev 2).cue')).toBe('marble quest')
  })

  it('keeps disc numbers, so a set of discs is not a duplicate', () => {
    expect(titleKey('Sky Saga (Disc 1).cue')).not.toBe(titleKey('Sky Saga (Disc 2).cue'))
    expect(titleKey('Sky Saga (Disc 1).cue')).toBe('sky saga (disc 1)')
  })

  it('groups two copies that differ only by a tag, and not unrelated games', () => {
    const groups = groupSameTitles([
      { fileName: 'Marble Quest (Rev 1).cue', savedAt: 1000 },
      { fileName: 'Marble Quest (Rev 2).cue', savedAt: null },
      { fileName: 'Other Game.cue', savedAt: null }
    ])
    expect(groups.map((g) => g.members.map((m) => m.fileName))).toEqual([['Marble Quest (Rev 1).cue', 'Marble Quest (Rev 2).cue']])
  })

  it('does not group one file with itself', () => {
    expect(groupSameTitles([{ fileName: 'Only (USA).cue', savedAt: null }])).toEqual([])
  })

  it('says which copy has the newer save when both have one', () => {
    const [group] = groupSameTitles([
      { fileName: 'Marble Quest (Rev 1).cue', savedAt: 1000 },
      { fileName: 'Marble Quest (Rev 2).cue', savedAt: 5000 }
    ])
    const words = sameTitleWords(group!)
    expect(words.newest).toBe('Marble Quest (Rev 2).cue')
    expect(words.outcome).toMatch(/Both copies have a save/)
    expect(words.can).toMatch(/Nothing is merged, copied or deleted/)
  })

  it('says only one copy has a save, and the other starts from the beginning', () => {
    const [group] = groupSameTitles([
      { fileName: 'Marble Quest (USA).cue', savedAt: null },
      { fileName: 'Marble Quest (Europe).cue', savedAt: 9 }
    ])
    const words = sameTitleWords(group!)
    expect(words.outcome).toMatch(/Only Marble Quest \(Europe\)\.cue has a save/)
    expect(words.newest).toBe('Marble Quest (Europe).cue')
  })

  it('says so when neither copy has a save', () => {
    const [group] = groupSameTitles([
      { fileName: 'Marble Quest (USA).cue', savedAt: null },
      { fileName: 'Marble Quest (Europe).cue', savedAt: null }
    ])
    expect(sameTitleWords(group!).outcome).toMatch(/Neither copy has a save/)
  })
})
