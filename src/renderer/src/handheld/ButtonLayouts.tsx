import { useCallback, useEffect, useId, useState } from 'react'
import type { ButtonLayoutsRead } from '../../../core/button-layouts-card'
import {
  BUTTON_LABELS,
  REMAP_BUTTONS,
  changeSentences,
  checkValues,
  defaultValues,
  effectiveLayout,
  isLayoutName,
  layoutProblems,
  swapButtons,
  withTarget,
  type LayoutLine,
  type LayoutScope,
  type RemapButton
} from '../../../core/button-layouts'
import { BUSY_TEXT, FAILED_TEXT, REMOVED_TEXT } from './text'

/*
 * The Handheld tab's "Button layouts" section. Pick a console (or a game in it), press a button on the picture, and
 * choose the job it should do. The preview says what changes; Save writes the card's file, and the handheld applies it
 * at its next start. "Back to normal" removes the layout for this console or game. Not checked on a real handheld yet.
 */

// The picture: physical buttons (indexes into REMAP_BUTTONS) placed on a grid. Their names are the handheld's own.
const PICTURE: { area: string; phys: RemapButton }[] = [
  { area: 'l2', phys: 'l2' }, { area: 'l', phys: 'l' }, { area: 'r', phys: 'r' }, { area: 'r2', phys: 'r2' },
  { area: 'up', phys: 'up' }, { area: 'left', phys: 'left' }, { area: 'right', phys: 'right' }, { area: 'down', phys: 'down' },
  { area: 'y', phys: 'y' }, { area: 'x', phys: 'x' }, { area: 'b', phys: 'b' }, { area: 'a', phys: 'a' },
  { area: 'select', phys: 'select' }, { area: 'start', phys: 'start' }, { area: 'l3', phys: 'l3' }, { area: 'r3', phys: 'r3' }
]

const CORES = ['Snes9x', 'FCEUmm', 'Gambatte', 'Genesis Plus GX', 'PCSX ReARMed']

const SAVE_TEXT: Record<string, string> = {
  invalid: 'Something in the layout is not right. Nothing was saved.',
  'card-full': 'The card is full, so nothing was saved.',
  'card-removed': REMOVED_TEXT,
  damaged: 'The layout file on the card could not be read, so nothing was saved. Remove it or fix it, then try again.',
  changed: 'The card changed since it was read. Nothing was saved. Look again, then save.'
}

type Load = { kind: 'loading' } | { kind: 'removed' } | { kind: 'failed'; text: string } | { kind: 'ok'; lines: LayoutLine[]; version: string | null }

export function ButtonLayouts({ driveId }: { driveId: string }) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [scope, setScope] = useState<LayoutScope>('core')
  const [core, setCore] = useState(CORES[0]!)
  const [game, setGame] = useState('')
  const [working, setWorking] = useState<number[]>(defaultValues())
  const [picked, setPicked] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const [note, setNote] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null)
  const idBase = useId()

  const target = { scope, core, target: scope === 'game' ? game : '-' }
  const nameOk = isLayoutName(core, target.target, scope)

  const reload = useCallback(async () => {
    const result: ButtonLayoutsRead | null = await window.studio.readButtonLayouts(driveId).catch(() => null)
    if (result === null) return setLoad({ kind: 'removed' })
    if (result.status === 'failed') return setLoad({ kind: 'failed', text: `The layout file on the card could not be read. ${result.detail ?? ''}`.trim() })
    setLoad({ kind: 'ok', lines: result.lines, version: result.version })
  }, [driveId])

  useEffect(() => {
    void reload()
  }, [reload])

  // Starting point for the picture: the layout in effect for this console or game.
  const lines = load.kind === 'ok' ? load.lines : []
  const effective = effectiveLayout(lines, core, scope === 'game' && game ? game : undefined)
  useEffect(() => {
    setWorking(effective.values)
    setPicked(null)
    // Only when the target changes. The picture is then the person's own work until they save or go back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [core, scope, game, load.kind])

  if (load.kind === 'loading') return null
  if (load.kind === 'removed') return <p className="callout">{REMOVED_TEXT}</p>

  const header = (
    <>
      <h2 id="hh-layouts">Button layouts</h2>
      <p>Choose what each button does for one console or one game. Pick a button on the picture, then its new job.</p>
    </>
  )
  if (load.kind === 'failed') return <section className="section button-layouts" aria-labelledby="hh-layouts">{header}<p className="callout">{load.text}</p></section>

  const problems = layoutProblems(working)
  const valuesOk = checkValues(working).ok
  const isDefault = working.every((v, i) => v === i)
  const sentences = changeSentences(working)
  const jobOf = (phys: number) => working.findIndex((v) => v === phys)
  const canSave = nameOk && valuesOk && problems.length === 0 && !saving

  async function save(values: number[] | null): Promise<void> {
    setSaving(true)
    setNote(null)
    const next = withTarget(lines, target, values)
    const outcome = await window.studio.saveButtonLayouts(driveId, next, load.kind === 'ok' ? load.version : null).catch(() => null)
    setSaving(false)
    if (outcome === null) return setNote({ tone: 'warn', text: REMOVED_TEXT })
    if (outcome.status === 'busy') return setNote({ tone: 'warn', text: BUSY_TEXT })
    if (outcome.status === 'done') {
      await reload()
      return setNote({ tone: 'ok', text: values === null ? 'Back to normal. The handheld removes this layout at its next start.' : 'Saved. The handheld sets this layout at its next start.' })
    }
    if (outcome.status === 'changed') {
      await reload()
    }
    setNote({ tone: 'warn', text: SAVE_TEXT[outcome.status === 'failed' ? outcome.reason : outcome.status] ?? FAILED_TEXT })
  }

  function chooseJob(job: RemapButton): void {
    if (picked === null) return
    const from = REMAP_BUTTONS[jobOf(picked)]
    if (!from) return
    setWorking(swapButtons(working, from, job))
  }

  return (
    <section className="section button-layouts" aria-labelledby="hh-layouts">
      {header}
      <fieldset className="layout-target">
        <legend className="small">For</legend>
        <label className="check-line">
          <input type="radio" name={`${idBase}-scope`} checked={scope === 'core'} onChange={() => setScope('core')} /> <span>A console</span>
        </label>{' '}
        <label className="check-line">
          <input type="radio" name={`${idBase}-scope`} checked={scope === 'game'} onChange={() => setScope('game')} /> <span>One game</span>
        </label>
        <div className="layout-fields">
          <label htmlFor={`${idBase}-core`} className="small">Console</label>{' '}
          <input id={`${idBase}-core`} list={`${idBase}-cores`} value={core} onChange={(e) => setCore(e.target.value)} />
          <datalist id={`${idBase}-cores`}>{CORES.map((c) => <option key={c} value={c} />)}</datalist>
          {scope === 'game' && (
            <>
              {' '}
              <label htmlFor={`${idBase}-game`} className="small">Game file name, without its folder or extension</label>{' '}
              <input id={`${idBase}-game`} value={game} onChange={(e) => setGame(e.target.value)} />
            </>
          )}
        </div>
        {!nameOk && <p className="muted small">Type a console name and, for a game, the game’s name.</p>}
      </fieldset>

      <p className="small">
        Layout in effect: {effective.source === 'game' ? 'this game’s own layout' : effective.source === 'console' ? 'the console’s layout' : 'the normal one'}.
      </p>

      <div className="button-picture" role="group" aria-label="The handheld’s buttons. Press one to choose it.">
        {PICTURE.map(({ area, phys }) => {
          const physIndex = REMAP_BUTTONS.indexOf(phys)
          const k = jobOf(physIndex)
          const job = k >= 0 ? REMAP_BUTTONS[k] : undefined
          return (
            <button
              key={area}
              type="button"
              className={`picture-button${picked === physIndex ? ' is-picked' : ''}`}
              style={{ gridArea: area }}
              aria-pressed={picked === physIndex}
              onClick={() => setPicked(physIndex)}
            >
              <span className="picture-name">{BUTTON_LABELS[phys]}</span>
              <span className="picture-job small">{job ? `does ${BUTTON_LABELS[job]}` : 'no job'}</span>
            </button>
          )
        })}
      </div>

      <div className="layout-job">
        <label htmlFor={`${idBase}-job`} className="small">
          {picked === null ? 'Press a button on the picture first.' : `${BUTTON_LABELS[REMAP_BUTTONS[picked] ?? 'a']} should do`}
        </label>{' '}
        <select id={`${idBase}-job`} disabled={picked === null} value={picked === null ? '' : REMAP_BUTTONS[jobOf(picked)] ?? ''} onChange={(e) => chooseJob(e.target.value as RemapButton)}>
          <option value="" disabled>Choose a job</option>
          {REMAP_BUTTONS.map((job) => <option key={job} value={job}>{BUTTON_LABELS[job]}</option>)}
        </select>
      </div>

      {problems.map((p) => <p key={p} className="callout">{p} Save is off until this is fixed.</p>)}

      <div className="preview" role="status" aria-label="What will change">
        {sentences.length === 0 ? <p className="muted small">No change: every button does its normal job.</p> : sentences.map((line) => <p key={line} className="muted small">{line}</p>)}
      </div>

      <p className="muted small">Not checked on a real handheld yet. The picture assumes the handheld’s button names match RetroArch’s.</p>

      <div className="console-save" role="region" aria-label="Save the button layout">
        <p className="console-save-state" aria-live="polite">{note?.text ?? ''}</p>
        <button type="button" className="link" disabled={saving || !nameOk} onClick={() => void save(null)}>Back to normal</button>
        <button type="button" className="primary" disabled={!canSave || isDefault} onClick={() => void save(working)}>
          {saving ? 'Saving…' : 'Save button layout'}
        </button>
      </div>
    </section>
  )
}
