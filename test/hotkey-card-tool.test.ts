import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { tool } from '../src/main/tools/hotkey-card'
import type { ToolContext } from '../src/core/tool-types'

/** The tool's action by name. The names are fixed in the tool, so a missing one is a test failure. */
const act = (name: 'list' | 'show' | 'save') => tool.actions[name]!

const dirs: string[] = []
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true })
})

/** A context that fails the test if the tool touches the card: no change, no record, no open. */
function context(savePath: string | null, asked: string[] = []): ToolContext {
  const forbidden = (name: string) => () => {
    throw new Error(`The shortcut sheet must not ${name}`)
  }
  return {
    drive: undefined as never,
    vault: '',
    signal: new AbortController().signal,
    progress: () => undefined,
    change: forbidden('change the card') as never,
    record: forbidden('write the ledger') as never,
    askSave: async (name) => {
      asked.push(name)
      return savePath
    },
    askOpen: forbidden('open files') as never
  }
}

describe('button shortcut tool', () => {
  it('lists sheets as ids and names only', async () => {
    const list = (await act('list')(context(null), undefined)) as Array<Record<string, unknown>>
    expect(list.map((s) => s.id).sort()).toEqual(['arkos4clone', 'darkosen-r36s', 'darkosre'])
    for (const item of list) {
      expect(Object.keys(item).sort()).toEqual(['firmware', 'forHandhelds', 'id'])
      expect(JSON.stringify(item)).not.toMatch(/[\\/]/)
    }
  })

  it('shows one sheet by id, and nothing for an unknown id', async () => {
    expect((await act('show')(context(null), { id: 'darkosre' })) as { id: string }).toMatchObject({ id: 'darkosre' })
    expect(await act('show')(context(null), { id: '../../secret' })).toBeNull()
    expect(await act('show')(context(null), 'darkosre')).toBeNull()
  })

  it('does not guess a firmware: an id it does not know gets no sheet, and no save is offered', async () => {
    const asked: string[] = []
    for (const firmware of ['unknown-firmware', 'ArkOS', '']) {
      expect(await act('show')(context(null), { id: firmware })).toBeNull()
      expect(await act('save')(context('/never-used.html', asked), { id: firmware, format: 'print' })).toEqual({ saved: false })
    }
    expect(asked).toEqual([])
  })

  it('saves a web page where the person picked, and only then', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hotkey-card-'))
    dirs.push(dir)
    const target = join(dir, 'sheet.html')
    const asked: string[] = []
    const result = await act('save')(context(target, asked), { id: 'arkos4clone', format: 'print' })
    expect(result).toEqual({ saved: true })
    expect(asked).toEqual(['button-shortcuts-arkos4clone-print.html'])
    const html = await readFile(target, 'utf8')
    expect(html).toContain('ArkOS (ArkOS4Clone)')
    expect(html).toContain('@page')
  })

  it('writes nothing when the person cancels the save', async () => {
    const result = await act('save')(context(null), { id: 'darkosre', format: 'phone' })
    expect(result).toEqual({ saved: false })
  })

  it('refuses ids, formats and paths it does not know, and asks nothing', async () => {
    const asked: string[] = []
    const bad = [
      { id: 'darkosre', format: 'pdf' },
      { id: 'nope', format: 'print' },
      { id: '../x', format: 'print' },
      { id: 'darkosre' },
      { format: 'print' },
      'darkosre',
      null
    ]
    for (const args of bad) {
      expect(await act('save')(context('/unused', asked), args)).toEqual({ saved: false })
    }
    expect(asked).toEqual([])
  })
})
