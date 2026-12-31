import { readFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { GAME_CONSOLES, GAME_LICENCES, gameItemFor, parseMarkForm, type GameForm } from '../library/robot/src/games'
import { INDIE_MAX_BYTES, OPEN_LICENCES } from '../src/core/indie-games'
import { checkGame, INDIE_FOLDERS, TESTER_TEMPLATE, testerFormUrl } from '../src/core/indie-library'

/*
 * The app and the library's robot are built apart, and each has its own tests. These compare the two (#302): what the
 * robot lists must be readable by the app, and the form the app opens must be the one the robot reads.
 */

const form = (name: string): GameForm =>
  ({ title: 'Made-up Quest', console: name, licence: 'MIT', source: 'https://github.com/example/quest', players: 2 }) as GameForm

describe('the app and the library robot', () => {
  it.each(Object.keys(GAME_CONSOLES))('the app reads a %s game exactly as the robot lists it', (name) => {
    const bytes = Buffer.from(`made up ${name}`)
    const item = gameItemFor(form(name), bytes, createHash('sha256').update(bytes).digest('hex'), 'example', '2026-12-31')
    expect(checkGame(item)).toMatchObject({ id: item.id, title: item.title, console: GAME_CONSOLES[name]!.folder, state: 'waiting', sha256: item.sha256 })
  })

  it('both take the same consoles, sizes and licences', () => {
    const robot = Object.fromEntries(Object.entries(GAME_CONSOLES).map(([name, c]) => [c.folder, { name, max: c.maxBytes }]))
    const app = Object.fromEntries(Object.entries(INDIE_FOLDERS).map(([folder, name]) => [folder, { name, max: INDIE_MAX_BYTES[name] }]))
    expect(robot).toEqual(app)
    expect([...GAME_LICENCES].sort()).toEqual([...OPEN_LICENCES].sort())
  })

  it('the app opens a form that exists, with fields and answers the form has', () => {
    const path = fileURLToPath(new URL(`../library/issue-template/${TESTER_TEMPLATE}`, import.meta.url))
    expect(existsSync(path)).toBe(true)
    const text = readFileSync(path, 'utf8')
    const ids = [...text.matchAll(/^ {4}id: (\S+)$/gm)].map((m) => m[1]!)
    const options = [...text.matchAll(/^ {8}- (.+)$/gm)].map((m) => m[1]!)
    const labels = [...text.matchAll(/^ {6}label: (.+)$/gm)].map((m) => m[1]!)
    const bytes = Buffer.from('made up')
    const game = checkGame(gameItemFor(form('Game Boy'), bytes, createHash('sha256').update(bytes).digest('hex'), 'example', '2026-12-31'))!
    for (const choice of ['works', 'problem'] as const) {
      const asked = new URL(testerFormUrl('example/library', game, choice)).searchParams
      asked.delete('title')
      asked.delete('template')
      for (const key of asked.keys()) expect(ids).toContain(key)
      expect(options).toContain(asked.get('result'))
      // What GitHub makes of the sent form, read by the robot.
      const value: Record<string, string> = { game: asked.get('game')!, result: asked.get('result')!, handheld: 'R36S', system: 'dArkOS' }
      const body = ids.map((id, i) => `### ${labels[i]}\n\n${value[id]}`).join('\n\n')
      expect(parseMarkForm(body)).toMatchObject({ ok: true })
    }
  })
})
