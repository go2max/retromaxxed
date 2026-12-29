import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/*
 * The app must not hold a quit while work runs. Checked on the source: the window and the process are not started here.
 * The real app is also checked by the run in the work folder (the process must be gone after "Stop and quit").
 */
const main = join(__dirname, '..', 'src', 'main')
const index = readFileSync(join(main, 'index.ts'), 'utf8')
const tools = readFileSync(join(main, 'tools.ts'), 'utf8')

function between(text: string, start: string, end: string): string {
  const from = text.indexOf(start)
  expect(from, `missing: ${start}`).toBeGreaterThan(-1)
  const to = text.indexOf(end, from + start.length)
  expect(to, `missing: ${end}`).toBeGreaterThan(from)
  return text.slice(from, to)
}

describe('quitting while a fill runs', () => {
  it('stops every running tool when the person picks "Stop and quit"', () => {
    // Every run of every tool on every card.
    expect(tools).toMatch(/export function cancelAllTools\(\): void \{\s*for \(const set of running\.values\(\)\) for \(const controller of set\) controller\.abort\(\)/)
    const stop = between(index, 'function stopAndQuit(): void {', '\n}\n')
    expect(stop).toMatch(/cancelAllTools\(\)/)
    expect(stop).toMatch(/app\.quit\(\)/)
  })

  it('asks in plain words, with "Keep going" as the default button', () => {
    const ask = between(index, 'async function askStopOrKeepGoing', '\n}\n')
    expect(ask).toMatch(/buttons: \['Keep going', 'Stop and quit'\]/)
    expect(ask).toMatch(/defaultId: 0/)
    expect(ask).toMatch(/cancelId: 0/)
    expect(ask).toMatch(/choice\.response === 1\) stopAndQuit\(\)/)
    expect(ask).toMatch(/Files already copied stay on the card/)
  })

  it('a card that is being written is not promised a stop: the app offers to quit when it is finished', () => {
    const ask = between(index, 'async function askStopOrKeepGoing', '\n}\n')
    const wait = between(ask, 'if (!toolsRunning()) {', 'return\n')
    expect(wait).toMatch(/buttons: \['Keep going', 'Quit when finished'\]/)
    expect(wait).toMatch(/could leave the card half done/)
  })

  it('a close while work runs asks, and a second close does not ask again', () => {
    const close = between(index, "window.on('close', (event) => {", '\n  })')
    expect(close).toMatch(/if \(!busy\) return/)
    expect(close).toMatch(/event\.preventDefault\(\)/)
    expect(close).toMatch(/askingToQuit/)
    expect(close).toMatch(/askStopOrKeepGoing\(window\)/)
  })

  it('a system quit stops the work too, so a long copy does not hold the shutdown', () => {
    const system = between(index, 'function askToQuitForSystem(): void {', '\n}\n')
    expect(system).toMatch(/stopAndQuit\(\)/)
    expect(system).not.toMatch(/setInterval/)
  })
})
