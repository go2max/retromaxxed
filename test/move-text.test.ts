import { describe, expect, it } from 'vitest'
import { NOT_PERMITTED_TEXT } from '../src/core/flash/mac-access-words'
import systems from '../data/systems.json'
import {
  NOT_MAINTAINED,
  blockedText,
  chargerText,
  copyOutcomeText,
  differenceWords,
  filesLine,
  flashOutcomeText,
  imageReasonText,
  percent,
  readyText,
  GAMES_CHOICE_SAME,
  GAMES_CHOICE_SEPARATE,
  GAMES_QUESTION,
  MENU_NAMES_NOTE,
  secondsLeft,
  stageText,
  timeLeftText,
  TWO_CARDS_NEXT
} from '../src/renderer/src/move/text'

describe('the charger at the first start', () => {
  const warningsOf = (id: string) => systems.systems.find((s) => s.id === id)!.warnings
  it("uses the system's own words, whichever way they go", () => {
    expect(chargerText(warningsOf('arkos4clone'))).toContain('connect the charger')
    expect(chargerText(warningsOf('arkos4clone'))).not.toContain('Unplug')
    expect(chargerText(warningsOf('darkosre'))).toContain('Do not have the charger plugged in')
  })
  it('gives the general advice when the system says nothing', () => {
    expect(chargerText(warningsOf('darkosen'))).toBe('Unplug the charger.')
    expect(chargerText([])).toBe('Unplug the charger.')
  })
})

describe('time left', () => {
  it('is not guessed until there are two samples that moved forward', () => {
    expect(secondsLeft([], 0)).toBeNull()
    expect(secondsLeft([{ at: 0, done: 5, total: 10 }], 0)).toBeNull()
    expect(secondsLeft([{ at: 0, done: 5, total: 10 }, { at: 1000, done: 5, total: 10 }], 1000)).toBeNull()
  })

  it('works out the time from the rate', () => {
    // 100 units in 10 s, so 10 a second; 900 left is 90 s.
    const samples = [
      { at: 0, done: 0, total: 1000 },
      { at: 10_000, done: 100, total: 1000 }
    ]
    expect(secondsLeft(samples, 10_000)).toBe(90)
  })

  it('does not trust samples older than a minute', () => {
    const samples = [
      { at: 0, done: 0, total: 1000 },
      { at: 10_000, done: 100, total: 1000 }
    ]
    expect(secondsLeft(samples, 200_000)).toBeNull()
  })

  it('says it in plain words', () => {
    expect(timeLeftText(null)).toBe('Working out the time left…')
    expect(timeLeftText(30)).toBe('Less than a minute left')
    expect(timeLeftText(60)).toBe('About 1 minute left')
    expect(timeLeftText(600)).toBe('About 10 minutes left')
  })

  it('keeps percentages in range', () => {
    expect(percent(0, 0)).toBe(0)
    expect(percent(50, 200)).toBe(25)
    expect(percent(300, 200)).toBe(100)
  })
})

describe('plain words', () => {
  it('names each write outcome and says whether the card changed', () => {
    expect(flashOutcomeText({ status: 'done', bytes: 1234, checked: true }).body).toMatch(/1,234 bytes were read back and match the image\. Nothing else was changed/)
    // A skipped read-back is never shown as checked, verified or done-and-proven.
    const unchecked = flashOutcomeText({ status: 'done', bytes: 1, checked: false })
    expect(unchecked.title).toMatch(/not checked/)
    expect(`${unchecked.title} ${unchecked.body}`).not.toMatch(/verified|matches the image\.$/i)
    expect(unchecked.body).toMatch(/nothing shows that the card matches the image/)
    expect(flashOutcomeText({ status: 'failed', reason: 'card-removed', cardTouched: true }).body).toMatch(/not verified/)
    const cancelledTouched = flashOutcomeText({ status: 'failed', reason: 'cancelled', cardTouched: true })
    expect(cancelledTouched.body).toMatch(/part-written/)
    expect(cancelledTouched.next).toMatch(/Write it again/)
    const cancelledEarly = flashOutcomeText({ status: 'failed', reason: 'cancelled', cardTouched: false })
    expect(cancelledEarly.body).toMatch(/before the card changed/)
    expect(flashOutcomeText({ status: 'declined' }).body).toMatch(/not touched/)
    expect(flashOutcomeText({ status: 'refused', reason: 'is-source-card' }).body).toMatch(/old card/)
    expect(flashOutcomeText({ status: 'failed', reason: 'card-removed', cardTouched: true }).title).toMatch(/taken out/)
  })

  it('explains each refused write without jargon', () => {
    expect(blockedText('wrong-word')).toMatch(/ERASE/)
    expect(blockedText('setting-off')).toMatch(/Tick the box/)
    expect(blockedText('no-practice')).toMatch(/practice/)
    expect(imageReasonText('not-an-image')).toMatch(/isn't a system image/)
  })

  it('says what happened to a copy and what to do', () => {
    expect(copyOutcomeText({ status: 'done', copied: 3, skipped: 1, bytes: 2000, problems: [] }).body).toMatch(/left alone/)
    expect(copyOutcomeText({ status: 'failed', reason: 'cancelled', copied: 2 }).body).toMatch(/nothing is copied twice/)
    expect(copyOutcomeText({ status: 'failed', reason: 'full', copied: 0 }).title).toMatch(/full/)
  })

  it('describes each readiness state in words', () => {
    expect(readyText('ready')).toMatch(/ready for games/)
    expect(readyText('not-started-yet')).toMatch(/10 minutes/)
    expect(readyText('is-old-card')).toMatch(/old card/)
  })

  it('names the stage and file counts', () => {
    expect(stageText('writing')).toBe('Writing the card')
    expect(filesLine(0)).toBe('No files at the top level')
    expect(filesLine(1)).toBe('1 file at the top level')
    expect(filesLine(null)).toMatch(/Can't be opened/)
  })

  it('describes what differs between handheld folders, never choosing one', () => {
    expect(differenceWords([])).toBe('These files match each other.')
    expect(differenceWords(['battery'])).toBe('These work the same apart from the battery reading.')
    expect(differenceWords(['battery', 'lights'])).toBe('These work the same apart from the battery reading and the lights.')
  })
})

describe('step 7 wording for a second card', () => {
  it('asks the question and names the two choices in plain words', () => {
    expect(GAMES_QUESTION).toBe('Where should your games go?')
    expect(GAMES_CHOICE_SAME).toBe('On the new system card')
    expect(GAMES_CHOICE_SEPARATE).toBe('On a second card, just for games')
  })

  it('tells the person what to do on the handheld, without saying the handheld is ready', () => {
    const next = TWO_CARDS_NEXT.join(' ')
    expect(next).toContain('system card in the first slot')
    expect(next).toContain('games card in the second')
    expect(next).toContain('Options, Advanced and choose "Switch to SD2 for Roms"')
    expect(next).not.toMatch(/ready/i)
    expect(MENU_NAMES_NOTE).toContain('dArkOSRE')
  })
})

describe('a Mac that did not let the app use the card', () => {
  it('the write page says so, with the one sentence, and that nothing was written', () => {
    const t = flashOutcomeText({ status: 'failed', reason: 'not-permitted', cardTouched: false })
    expect(t.title).toBe('The card was not written.')
    expect(t.body).toBe(NOT_PERMITTED_TEXT)
    expect(t.body).toMatch(/Nothing was written\.$/)
    expect(t.tone).toBe('bad')
  })
})

describe('the move offer on an ArkOS-family card', () => {
  // The app can't tell ArkOS from dArkOS on a card (issue #6), so the offer must not say this card's system is unmaintained.
  it('speaks only of the original ArkOS, and says a successor does not need it', () => {
    expect(NOT_MAINTAINED).not.toMatch(/^ArkOS isn't maintained/)
    expect(NOT_MAINTAINED).toMatch(/If this card has the original ArkOS/)
    expect(NOT_MAINTAINED).toMatch(/dArkOS/)
  })
})
