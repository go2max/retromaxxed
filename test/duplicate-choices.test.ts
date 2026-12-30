import { describe, expect, it } from 'vitest'
import { validChosenDuplicates } from '../src/core/duplicate-choices'
import { duplicateLinesToKeep } from '../src/core/handheld'
import { LANGUAGE_CHOICES } from '../src/core/game-release'
import { REGIONS } from '../src/core/duplicates'

// The language the person picks on the Games page reaches the duplicate rules: the handheld save, Space Saver and the
// Games page itself. Values come from the window, so only names on the lists are accepted.

describe('the picks from the Games page', () => {
  it('accepts nothing picked, "No preference" and every name on the lists', () => {
    expect(validChosenDuplicates(undefined)).toEqual({ region: null, language: null })
    expect(validChosenDuplicates({ region: '', language: '' })).toEqual({ region: '', language: '' })
    for (const language of LANGUAGE_CHOICES) expect(validChosenDuplicates({ language })).toEqual({ region: null, language })
    for (const region of REGIONS) expect(validChosenDuplicates({ region })).toEqual({ region, language: null })
  })

  it('refuses a name off the lists, a path, or a value of the wrong shape', () => {
    expect(validChosenDuplicates({ language: 'Klingon' })).toBeNull()
    expect(validChosenDuplicates({ language: '../French' })).toBeNull()
    expect(validChosenDuplicates({ region: 'Narnia' })).toBeNull()
    expect(validChosenDuplicates({ language: 7 })).toBeNull()
    expect(validChosenDuplicates('French')).toBeNull()
    expect(validChosenDuplicates(['French'])).toBeNull()
  })

  it('a language the person picked is written; "No preference" is written as an empty line', () => {
    expect(duplicateLinesToKeep({ region: null, language: 'French' }, { region: 'USA', language: 'English' })).toEqual({ region: 'USA', language: 'French' })
    expect(duplicateLinesToKeep(null, { region: 'USA', language: '' })).toEqual({ region: 'USA', language: '' })
  })
})
