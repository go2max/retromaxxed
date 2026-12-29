import { useCallback, useEffect, useId, useState } from 'react'
import type { ConsoleCoresRead, ConsoleCoresSave } from '../../../core/console-cores-card'
import type { ConsoleEntry, ConsoleCore } from '../../../core/console-report'
import { checkTestedEntries, type TestedEntry } from '../../../core/console-tested'
import { testedNote } from '../../../core/console-report'
import testedJson from '../../../../data/console-core-tested.json'
import { consoleName } from '../../../core/consoles'
import { BUSY_TEXT, FAILED_TEXT, REMOVED_TEXT } from './text'

/*
 * The Handheld tab's "Emulator per console" section. Each console the handheld reported shows its current emulator and
 * core. A tick box changes one console; the preview says what will be written at the next start. Nothing is written
 * until Save. Undo puts back the choice that was on the card before the last save. "Tested" appears only from the
 * data file, for the same system, emulator, core and handheld version.
 */

type Ok = Extract<ConsoleCoresRead, { status: 'ok' }>
type Load = { kind: 'loading' } | { kind: 'removed' } | { kind: 'start-first' } | { kind: 'failed'; text: string } | { kind: 'ok'; data: Ok }
interface Pick {
  on: boolean
  emulator: string
  core: string
}
type Lines = { system: string; emulator: string; core: string }[]

const SAVE_TEXT: Record<string, string> = {
  invalid: 'Something in the choice is not right. Nothing was saved.',
  'not-listed': 'The handheld did not list that emulator or core for this console. Nothing was saved.',
  'card-full': 'The card is full, so nothing was saved.',
  'card-removed': REMOVED_TEXT,
  damaged: 'The handheld\u2019s system list could not be read, so nothing was saved. Start the handheld once and try again.',
}

const TESTED: TestedEntry[] = checkTestedEntries(testedJson).entries

function startPick(entry: ConsoleEntry, choice: Lines): Pick {
  const chosen = choice.find((c) => c.system === entry.system)
  const emulatorName = chosen?.emulator ?? entry.current?.emulator ?? entry.emulators[0]?.name ?? ''
  const group = entry.emulators.find((e) => e.name === emulatorName) ?? entry.emulators[0]
  const coreName = chosen?.core ?? entry.current?.core ?? ''
  const core = group?.cores.includes(coreName) ? coreName : group?.cores[0] ?? ''
  return { on: chosen !== undefined, emulator: group?.name ?? '', core }
}

export function ConsoleCores({ driveId }: { driveId: string }) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [picks, setPicks] = useState<Record<string, Pick>>({})
  const [saving, setSaving] = useState(false)
  const [note, setNote] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null)
  const [previous, setPrevious] = useState<Lines | null>(null)
  const groupId = useId()

  const apply = useCallback((data: Ok) => {
    const picksNow: Record<string, Pick> = {}
    for (const entry of data.report.status === 'ok' ? data.report.consoles : []) picksNow[entry.system] = startPick(entry, data.choice?.lines ?? [])
    setPicks(picksNow)
  }, [])

  const reload = useCallback(async () => {
    const result = await window.studio.readConsoleCores(driveId).catch(() => null)
    if (result === null) return setLoad({ kind: 'removed' })
    if (result.status === 'start-first') return setLoad({ kind: 'start-first' })
    if (result.status === 'failed') {
      return setLoad({ kind: 'failed', text: result.reason === 'damaged' ? `The handheld’s report could not be read. ${result.detail ?? ''}`.trim() : 'This card can’t be used for the emulator choice.' })
    }
    setLoad({ kind: 'ok', data: result })
    apply(result)
  }, [driveId, apply])

  useEffect(() => {
    void reload()
  }, [reload])

  async function save(lines: Lines, version: string | null, undo: boolean): Promise<void> {
    setSaving(true)
    setNote(null)
    const outcome: ConsoleCoresSave | { status: 'busy' } | null = await window.studio.saveConsoleCores(driveId, lines, version).catch(() => null)
    setSaving(false)
    if (outcome === null) return setNote({ tone: 'warn', text: REMOVED_TEXT })
    if (outcome.status === 'busy') return setNote({ tone: 'warn', text: BUSY_TEXT })
    if (outcome.status === 'changed') {
      await reload()
      return setNote({ tone: 'warn', text: 'The card changed since it was read. Nothing was saved. Look again, then save.' })
    }
    if (outcome.status === 'done') {
      if (!undo) setPrevious(load.kind === 'ok' ? load.data.choice?.lines ?? [] : [])
      else setPrevious(null)
      await reload()
      return setNote({ tone: 'ok', text: undo ? 'Undone. The handheld puts the old values back at its next start.' : 'Saved. The handheld sets these at its next start.' })
    }
    const text = outcome.reason === 'not-listed' && 'detail' in outcome && outcome.detail ? `${outcome.detail} Nothing was saved.` : SAVE_TEXT[outcome.reason] ?? FAILED_TEXT
    setNote({ tone: 'warn', text })
  }

  if (load.kind === 'loading') return null
  if (load.kind === 'removed') return <p className="callout">{REMOVED_TEXT}</p>

  const header = (
    <>
      <h2 id="hh-cores">Emulator per console</h2>
      <p>Choose the emulator and core each console uses on the handheld. Games with their own choice keep it.</p>
    </>
  )

  if (load.kind === 'start-first' || load.kind === 'failed') {
    return (
      <section className="section console-cores" aria-labelledby="hh-cores">
        {header}
        <p className="callout">{load.kind === 'start-first' ? 'Start the handheld once with this card, so it can list its emulators. Then come back here.' : load.text}</p>
      </section>
    )
  }

  const data = load.data
  const report = data.report
  if (report.status !== 'ok') {
    return (
      <section className="section console-cores" aria-labelledby="hh-cores">
        {header}
        <p className="callout">The handheld could not read its system list, so there is nothing to choose from. Start the handheld once, then look again.</p>
      </section>
    )
  }

  const consoles: ConsoleEntry[] = report.consoles
  const choiceNow = data.choice?.lines ?? []
  const changes: string[] = []
  for (const entry of consoles) {
    const pick = picks[entry.system]
    if (!pick) continue
    const was = choiceNow.find((c) => c.system === entry.system)
    if (pick.on && (!was || was.emulator !== pick.emulator || was.core !== pick.core)) {
      changes.push(`${consoleName(entry.system)}: ${pick.emulator} with ${pick.core}`)
    } else if (!pick.on && was) {
      changes.push(`${consoleName(entry.system)}: back to its old values`)
    }
  }
  const dirty = changes.length > 0

  function setPick(system: string, next: Partial<Pick>) {
    setPicks((prev) => ({ ...prev, [system]: { ...prev[system]!, ...next } }))
  }

  function chooseEmulator(entry: ConsoleEntry, emulator: string) {
    const group = entry.emulators.find((e) => e.name === emulator)
    setPick(entry.system, { emulator, core: group?.cores[0] ?? '' })
  }

  function saveNow() {
    const lines: Lines = []
    for (const entry of consoles) {
      const pick = picks[entry.system]
      if (pick?.on) lines.push({ system: entry.system, emulator: pick.emulator, core: pick.core })
    }
    void save(lines, data.version, false)
  }

  return (
    <section className="section console-cores" aria-labelledby="hh-cores">
      {header}
      {consoles.length === 0 && <p className="callout">The handheld found no consoles in its system list.</p>}
      <ul className="console-rows" aria-label="Consoles and their emulators">
        {consoles.map((entry) => {
          const pick = picks[entry.system]
          if (!pick) return null
          const id = `${groupId}-${entry.system}`
          const group = entry.emulators.find((e) => e.name === pick.emulator)
          const tested = pick.on ? testedNote(TESTED, entry.system, { emulator: pick.emulator, core: pick.core } as ConsoleCore, report.os) : null
          return (
            <li key={entry.system}>
              <div className="console-row">
                <label className="check-line">
                  <input type="checkbox" checked={pick.on} onChange={(event) => setPick(entry.system, { on: event.target.checked })} />
                  <span className="row-name">{consoleName(entry.system)}</span>
                </label>
                <span className="muted small">
                  Now: {entry.current ? `${entry.current.emulator} with ${entry.current.core}` : 'not set'}
                </span>
              </div>
              {pick.on && (
                <div className="console-pick">
                  <label htmlFor={`${id}-emu`} className="small">Emulator</label>{' '}
                  <select id={`${id}-emu`} value={pick.emulator} onChange={(event) => chooseEmulator(entry, event.target.value)}>
                    {entry.emulators.map((e) => (
                      <option key={e.name} value={e.name}>{e.name}</option>
                    ))}
                  </select>{' '}
                  <label htmlFor={`${id}-core`} className="small">Core</label>{' '}
                  <select id={`${id}-core`} value={pick.core} onChange={(event) => setPick(entry.system, { core: event.target.value })}>
                    {(group?.cores ?? []).map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                  {tested ? (
                    <p className="muted small">Tested on {tested.version} by {tested.tester}.</p>
                  ) : (
                    <p className="muted small">Not tested on this handheld version.</p>
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>

      {dirty && (
        <div className="preview" role="status" aria-label="What will change">
          {changes.map((line) => (
            <p key={line} className="muted small">{line}</p>
          ))}
        </div>
      )}

      <div className="console-save" role="region" aria-label="Save the emulator choice">
        <p className="console-save-state" aria-live="polite">{note?.text ?? (dirty ? 'Not saved yet' : '')}</p>
        {previous !== null && (
          <button type="button" className="link" disabled={saving} onClick={() => void reloadThenUndo(previous)}>
            Undo last save
          </button>
        )}
        <button type="button" className="primary" disabled={!dirty || saving} onClick={saveNow}>
          {saving ? 'Saving…' : 'Save emulator choice'}
        </button>
      </div>
    </section>
  )

  async function reloadThenUndo(lines: Lines) {
    const fresh = await window.studio.readConsoleCores(driveId).catch(() => null)
    if (!fresh || fresh.status !== 'ok') return setNote({ tone: 'warn', text: REMOVED_TEXT })
    await save(lines, fresh.version, true)
  }
}
