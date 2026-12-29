import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// The model pick is shown like the other suggestions: the folder is selected, with its reason on a line under it.
const ROOT = fileURLToPath(new URL('../', import.meta.url))

describe('model pick in the window', () => {
  const step = readFileSync(`${ROOT}src/renderer/src/move/StepHandheld.tsx`, 'utf8')

  it('the picked folder is the one selected when the list opens', () => {
    expect(step).toContain('checked={(selected ?? data.picked) === f.folder}')
  })

  it('the picked folder has its reason line beside it, until something is applied', () => {
    expect(step).toMatch(/data\.picked === f\.folder && !view\.model[\s\S]*Suggested: the board and the screen both match your old card/)
  })
})
