import { useEffect, useRef, useState, type DragEvent } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'
import { useHelpLevel } from '../../help-level/useHelpLevel'
import type { CardTestResult } from '../../../../core/test-run/card-test'
import './tool.css'

interface PlanItem {
  id: number
  name: string
  bytes: number
  status: 'ready' | 'needs-choice' | 'refused'
  reason: string | null
  console: string | null
  to: string | null
  group: string | null
  /** False for the tracks of a set (a .bin of a .cue): they are copied with their sheet and not counted as games. */
  counts: boolean
  warning: string | null
  folderReason: string | null
  zipped: boolean
  zipKept: string | null
  /** Scanners warned, and the person may copy this one file anyway (#362). */
  copyAnyway: boolean
  /** The person chose to copy this file anyway, for this plan only. */
  chosen: boolean
}

/** One console whose cartridge games can be stored as .zip. Numbers are measured for the ticked consoles only. */
interface ZipOffer {
  folder: string
  name: string
  files: number
  chosen: boolean
  zippedFiles: number
  savedBytes: number
  savedPercent: number
}

interface TypeChoiceView {
  ext: string
  folder: string
  name: string
  reason: string | null
  options: { folder: string; name: string }[]
  files: number
}

interface NeedChoice {
  ext: string
  options: { folder: string; name: string }[]
  files: number
}

interface PlanView {
  planId: string
  partition: string
  /** Dropped things that were left out, and the one line that says so. */
  leftOutLine: string | null
  zipOffers: ZipOffer[]
  items: PlanItem[]
  needChoice: NeedChoice[]
  typeChoices: TypeChoiceView[]
  readyCount: number
  readyBytes: number
  neededBytes: number
  freeBytes: number
  blocked: string | null
  notes: string[]
}

/** Games copied in this run that the quick test can run. Only "Test after copy" reads it. */
interface CopyTestView {
  status: 'none' | 'running' | 'done'
  done?: number
  total?: number
  skipped?: number
  items?: { name: string; result: CardTestResult }[]
}

/** Plain files for Game Boy and GBA, the ones the quick test can run (see src/core/test-run/game-system.ts). */
const TESTABLE_GAME = /^(gb|gba)\/[^/]+\.(gb|gba)$/i

interface Outcome {
  status: string
  reason?: string
  message?: string
  partitions?: { index: number; label: string; size: number | null }[]
  copied?: number
  notCopied?: string[]
  undo?: string | null
  savedBytes?: number
  undoable?: boolean
  /** What Undo takes back, in a sentence. */
  undoText?: string
  /** The plan for the files that still need a console after a copy, or null. */
  next?: PlanView | null
  /** After Stop: the consoles already chosen, so they need not be chosen again. */
  keptChoices?: Record<string, string>
}

/** Sizes a person reads: KB under 1 MB, MB under 1 GB, GB after that. */
const mb = (bytes: number) =>
  bytes < 1e6 ? `${Math.max(1, Math.ceil(bytes / 1e3))} KB` : bytes < 1e9 ? `${Math.ceil(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`

function Screen({ driveId, run, cancel, progress, openTool, start, startId }: ToolScreenProps) {
  const help = useHelpLevel()
  // "Do it for me" shows the filled-in console with its reason and a Change control. Until the person has answered,
  // or in "Let me decide", every choice is shown open.
  const technical = help.level !== 'auto'
  const [openTypes, setOpenTypes] = useState<Record<string, boolean>>({})
  const [plan, setPlan] = useState<PlanView | null>(null)
  const [partitions, setPartitions] = useState<Outcome['partitions']>()
  const [choices, setChoices] = useState<Record<string, string>>({})
  const [zipFolders, setZipFolders] = useState<string[]>([])
  // Files chosen to copy anyway, by item id. Only for this plan: a new choose clears it.
  const [anyway, setAnyway] = useState<number[]>([])
  const [message, setMessage] = useState<string | null>(null)
  // True when the plan came from a drop: the first step is then not shown again.
  const [dropMode, setDropMode] = useState(false)
  // A drop that came while a copy runs: it is looked at when the copy ends.
  const waitingDrop = useRef(false)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [busy, setBusy] = useState(false)
  /** True while the copy runs, so the progress line says "Copying" and not "Reading". */
  const [copying, setCopying] = useState(false)
  // Off unless the person ticks it. The copy never waits for the test.
  const [testAfter, setTestAfter] = useState(false)
  const [tests, setTests] = useState<CopyTestView | null>(null)
  const watching = tests !== null && tests.status !== 'done' && tests.status !== 'none'

  useEffect(() => {
    if (!watching) return
    let live = true
    const look = () =>
      void run('testResults').then((result) => {
        if (!live || !result.ok) return
        const view = result.value as CopyTestView
        setTests(view)
      })
    look()
    const timer = window.setInterval(look, 2000)
    return () => {
      live = false
      window.clearInterval(timer)
    }
  }, [watching, run])

  const explain = (result: { ok: boolean; value?: unknown; reason?: string }): Outcome | null => {
    if (!result.ok) {
      setMessage(result.reason === 'busy' ? 'Something else is using the card. Wait for it to finish, then try again.' : 'Nothing was done. Try again.')
      return null
    }
    return result.value as Outcome
  }

  // Starts once, as the Games tab asked: its file dialog, or the files it staged from a drop.
  // Each request from the Games tab is a new object (startId), so each one starts the tool once.
  useEffect(() => {
    if (start === undefined) return
    void choose(null, start === 'dropped')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startId])

  /** A drop on this screen: the main process stages the paths (the window gets none back), then the plan shows them added. */
  const dropHere = async () => {
    const staged = await window.studio.dropGames(driveId)
    if (!staged.ok) {
      setMessage(staged.reason)
      return
    }
    if (busy || progress !== null) {
      waitingDrop.current = true
      setMessage('A copy is running. The files you dropped are looked at when it ends.')
      return
    }
    await choose(null, true)
  }

  /** Takes back the last copy (through History, in the main process). */
  const undo = async () => {
    setBusy(true)
    const value = explain(await run('undo'))
    setBusy(false)
    if (!value) return
    setOutcome({ status: value.status === 'done' ? 'undone' : 'undo-refused', message: value.message ?? value.reason })
  }

  /** Back to an empty screen for the next drop. Nothing is kept from the last one. */
  const dropMore = () => {
    setOutcome(null)
    setPlan(null)
    setDropMode(false)
    setMessage('Drop more games here, or choose files.')
  }

  /** Runs a drop that waited for the copy to end. */
  const afterCopy = () => {
    if (!waitingDrop.current) return
    waitingDrop.current = false
    void choose(null, true)
  }


  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!Array.from(event.dataTransfer.types).includes('Files')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!Array.from(event.dataTransfer.types).includes('Files')) return
    event.preventDefault()
    void dropHere()
  }

  const choose = async (partition: number | null, fromDrop = false) => {
    setBusy(true)
    setMessage(null)
    setOutcome(null)
    setDropMode(fromDrop)
    // A drop adds to the plan only when that plan is still on this screen (its planId is sent); otherwise it starts fresh.
    const args = { ...(partition === null ? {} : { partition }), ...(fromDrop ? { fromDrop: true, planId: plan?.planId } : {}) }
    const value = explain(await run('choose', args))
    setBusy(false)
    if (!value) return
    if (value.status === 'choose-partition') {
      setPartitions(value.partitions)
      setPlan(null)
      return
    }
    setPartitions(undefined)
    if (value.status === 'ok') {
      setPlan(value as unknown as PlanView)
      setChoices({})
      setZipFolders([])
      setAnyway([])
      setOpenTypes({})
      return
    }
    setPlan(null)
    setMessage(value.reason ?? (value.status === 'cancelled' ? null : 'Nothing was chosen.'))
  }

  const replan = async (next: Record<string, string>, zips: string[] = zipFolders, copyAnyway: number[] = anyway) => {
    if (!plan) return
    setBusy(true)
    const value = explain(await run('plan', { planId: plan.planId, choices: next, zipFolders: zips, anyway: copyAnyway }))
    setBusy(false)
    if (value?.status === 'ok') setPlan(value as unknown as PlanView)
    else if (value) setMessage(value.reason ?? 'The files could not be planned.')
  }

  const pick = (ext: string, folder: string) => {
    const next = { ...choices, [ext]: folder }
    setChoices(next)
    void replan(next)
  }

  /** Copy this one flagged file anyway, or take that back. Each press is one file, and nothing is remembered. */
  const toggleAnyway = (id: number) => {
    const next = anyway.includes(id) ? anyway.filter((x) => x !== id) : [...anyway, id].sort((a, b) => a - b)
    setAnyway(next)
    void replan(choices, zipFolders, next)
  }

  /** "Save room" for one console: ticked consoles store their cartridge games as checked .zip files. */
  const toggleZip = (folder: string, on: boolean) => {
    const next = on ? [...zipFolders.filter((f) => f !== folder), folder] : zipFolders.filter((f) => f !== folder)
    setZipFolders(next)
    void replan(choices, next)
  }

  const copy = async () => {
    if (!plan) return
    setBusy(true)
    setMessage(null)
    setTests(null)
    setCopying(true)
    const value = explain(await run('copy', { planId: plan.planId, choices, zipFolders, anyway, testAfter }))
    setCopying(false)
    setBusy(false)
    if (!value) return afterCopy()
    if (value.status === 'refused') {
      setMessage(value.reason ?? 'Nothing was copied.')
      return afterCopy()
    }
    setOutcome(value)
    // Files that still need a console stay on the screen, with their question: answering adds them.
    setPlan(value.next ?? null)
    setChoices(value.keptChoices ?? {})
    setZipFolders([])
    setAnyway([])
    setOpenTypes({})
    if (testAfter && (value.status === 'done' || value.status === 'partly')) setTests({ status: 'running', done: 0, total: 0 })
    afterCopy()
  }

  const canTest = plan?.items.some((i) => i.status === 'ready' && TESTABLE_GAME.test(i.to ?? '')) ?? false

  const readyNames = plan?.items.filter((i) => i.status === 'ready') ?? []
  // Ready games by console, with count and size: the one screen's summary before the one button.
  const totals = [...readyNames.reduce((m, i) => {
    const t = m.get(i.console ?? '') ?? { name: i.console ?? '', count: 0, bytes: 0 }
    if (i.counts) t.count += 1
    t.bytes += i.bytes
    return m.set(i.console ?? '', t)
  }, new Map<string, { name: string; count: number; bytes: number }>()).values()]

  // Not copied, by kind, with a count: a warned file, a file already on the card, and any other refusal.
  const warnedCount = plan?.items.filter((i) => i.copyAnyway && !i.chosen).length ?? 0
  const refusedItems = plan?.items.filter((i) => i.status === 'refused' && !(i.copyAnyway && !i.chosen)) ?? []
  const alreadyCount = refusedItems.filter((i) => /already on the card/.test(i.reason ?? '')).length
  const otherRefused = refusedItems.length - alreadyCount
  const openQuestions = plan?.needChoice.reduce((n, need) => n + need.files, 0) ?? 0
  const addCount = readyNames.filter((i) => i.counts).length

  return (
    <div className="importer" onDragOver={onDragOver} onDrop={onDrop}>
      <section className="importer-step">
        {!dropMode && (
          <>
            <h3>Choose files</h3>
            <p className="muted">Pick your game files. They are sorted into the right console folder on the card. Your originals stay where they are.</p>
            <button type="button" className={plan ? 'outline' : 'primary'} onClick={() => void choose(null)} disabled={busy || progress !== null}>
              Choose files
            </button>
            {openTool && (
              <p className="muted">
                Or add a whole folder of consoles, with saves and pictures:{' '}
                <button type="button" className="link" onClick={() => openTool('fill-from-folder')}>
                  A whole folder
                </button>
              </p>
            )}
          </>
        )}
        {partitions && (
          <div className="importer-partitions">
            <p>This card has two games partitions. Which one should the files go to?</p>
            {partitions.map((p) => (
              <button key={p.index} type="button" className="outline" onClick={() => void choose(p.index)} disabled={busy}>
                {p.label}
                {p.size ? `, ${mb(p.size)}` : ''}
              </button>
            ))}
          </div>
        )}
        {progress && (
          <p className="muted small">
            {copying ? 'Copying' : 'Reading'} {mb(progress.done)} of {mb(progress.total)}…{' '}
            {copying && (
              <button type="button" className="outline" onClick={cancel}>
                Stop
              </button>
            )}
          </p>
        )}
        {message && (
          <p role="status" className="importer-message">
            {message}
          </p>
        )}
      </section>

      {outcome && (
        <section className="importer-step" role="status">
          <h3>
            {outcome.status === 'done'
              ? `${outcome.copied} ${outcome.copied === 1 ? 'game' : 'games'} added`
              : outcome.status === 'undone'
                ? 'Taken back'
                : outcome.status === 'undo-refused'
                  ? 'Not taken back'
                  : 'Not finished'}
          </h3>
          {outcome.message && <p>{outcome.message}</p>}
          {outcome.undo && <p className="muted small">{outcome.undo}</p>}
          {outcome.status === 'done' && outcome.undoText && <p className="small">{outcome.undoText}</p>}
          {outcome.status === 'done' && (
            <div className="importer-after">
              <button type="button" className="outline" onClick={() => void undo()} disabled={busy}>
                Undo
              </button>
              <button type="button" className="outline" onClick={dropMore} disabled={busy}>
                Drop more
              </button>
            </div>
          )}
          {tests && <CopyTests tests={tests} />}
          {outcome.status === 'done' && (
            <p className="muted small">
              Before you switch the handheld off, close the game and use the handheld's own Shut down. Taking the card out while the handheld is on can lose files that were not yet written.
            </p>
          )}
        </section>
      )}

      {plan && (
        <section className="importer-step" aria-label="Games to add">
          {(plan.readyCount > 0 || openQuestions === 0) && <h3>{dropMode ? 'Add these games' : 'Preview'}</h3>}
          {plan.blocked && <p className="warning">{plan.blocked}</p>}
          {totals.length > 0 && (
            <ul className="importer-totals">
              {totals.map((t) => (
                <li key={t.name}>
                  {t.name}: {t.count} {t.count === 1 ? 'game' : 'games'}, {mb(t.bytes)}
                </li>
              ))}
            </ul>
          )}
          {plan.readyCount > 0 && (
            <p className="muted small">
              Free space {mb(plan.freeBytes)}. The copy needs {mb(plan.neededBytes)}, including 64 MB kept free.
            </p>
          )}
          {plan.leftOutLine && <p className="muted small">{plan.leftOutLine}</p>}
          {warnedCount > 0 && (
            <p className="small">
              {warnedCount} {warnedCount === 1 ? 'file is' : 'files are'} warned by a scanner, so not added. See Show each file to add one anyway.
            </p>
          )}
          {alreadyCount > 0 && <p className="small">{alreadyCount} already on the card, not added.</p>}
          {otherRefused > 0 && <p className="small">{otherRefused} not added. See Show each file for the reason.</p>}

          {plan.readyCount > 0 && (
            <div className="importer-add">
              <button type="button" className="primary" onClick={() => void copy()} disabled={busy || plan.blocked !== null}>
                Add {addCount} {addCount === 1 ? 'game' : 'games'}
              </button>
            </div>
          )}

          {openQuestions > 0 && (
            <div className="importer-questions">
              <h4>Open questions</h4>
              {plan.needChoice.map((need) => (
                <div key={need.ext} className="importer-choice">
                  <label htmlFor={`type-${need.ext}`}>
                    {need.files === 1 ? 'One' : need.files} {need.ext} file{need.files === 1 ? '' : 's'}: which console is this?
                  </label>
                  <select id={`type-${need.ext}`} value={choices[need.ext] ?? ''} onChange={(e) => pick(need.ext, e.target.value)}>
                    <option value="" disabled>
                      Choose a console
                    </option>
                    {need.options.map((o) => (
                      <option key={o.folder} value={o.folder}>
                        {o.name}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
              <p className="muted small">
                {openQuestions === 1 ? 'This file is' : `${openQuestions} files are`} not added yet. Answer and {openQuestions === 1 ? 'it is' : 'they are'} added with the rest.
              </p>
            </div>
          )}

          <details className="importer-details">
            <summary>Show each file</summary>
            {plan.typeChoices.map((type) => {
              const open = technical || openTypes[type.ext] === true
              const selectId = `console-${type.ext}`
              if (!open) {
                return (
                  <div key={`type-${type.ext}`} className="importer-choice filled-in">
                    <p>
                      {type.files === 1 ? 'One' : type.files} {type.ext} file{type.files === 1 ? ' goes' : 's go'} to <strong>{type.name}</strong>.
                    </p>
                    {type.reason && <p className="muted small">{type.reason}</p>}
                    <button type="button" className="link" onClick={() => setOpenTypes({ ...openTypes, [type.ext]: true })}>
                      Change
                    </button>
                  </div>
                )
              }
              return (
                <div key={`type-${type.ext}`} className="importer-choice">
                  <label htmlFor={selectId}>Console for {type.ext} files</label>
                  <select id={selectId} value={choices[type.ext] ?? type.folder} onChange={(e) => pick(type.ext, e.target.value)}>
                    {type.options.map((o) => (
                      <option key={o.folder} value={o.folder}>
                        {o.name}
                      </option>
                    ))}
                  </select>
                  {type.reason && <p className="muted small">{type.reason}</p>}
                </div>
              )
            })}
            <ul className="importer-list">
              {plan.items.map((item) => (
                <li key={item.id} className={`importer-item importer-${item.status}`}>
                  <div className="importer-head">
                    <span className="importer-name">{item.name}</span>
                    <span className="muted small">
                      {mb(item.bytes)}
                      {item.group ? ` · in ${item.group}` : ''}
                    </span>
                  </div>
                  <span className="small">
                    {item.status === 'ready' && `Goes to ${item.console} (${item.to}).`}
                    {item.status === 'ready' && technical && item.folderReason && ` ${item.folderReason}`}
                    {item.status === 'needs-choice' && (item.reason ?? 'Needs a console chosen above.')}
                    {item.status === 'refused' && `Not added: ${item.reason}`}
                  </span>
                  {item.zipKept && <p className="muted small">Stays as it is: {item.zipKept}</p>}
                  {item.warning && <p className="warning small">{item.warning}</p>}
                  {item.copyAnyway && (
                    <div className="importer-anyway">
                      <p className="muted small">A warning can be a false alarm. Copy it only when you know where the file is from.</p>
                      <button type="button" className="outline" onClick={() => toggleAnyway(item.id)} disabled={busy}>
                        {item.chosen ? 'Take back' : 'Copy anyway'}
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
            {plan.zipOffers.length > 0 && (
              <div className="importer-zip">
                <h4>Save room</h4>
                {plan.zipOffers.map((offer) => (
                  <div key={`zip-${offer.folder}`} className="importer-zip-row">
                    <label>
                      <input type="checkbox" checked={offer.chosen} disabled={busy} onChange={(e) => toggleZip(offer.folder, e.target.checked)} />{' '}
                      Store {offer.files === 1 ? 'the' : offer.files} {offer.name} {offer.files === 1 ? 'game' : 'games'} as .zip
                    </label>
                    {offer.chosen && offer.zippedFiles > 0 && (
                      <p className="muted small">
                        Measured: {offer.zippedFiles} {offer.zippedFiles === 1 ? 'game' : 'games'} stored as .zip, {mb(offer.savedBytes)} less on the card ({offer.savedPercent} % smaller). Each zip was unpacked again and checked byte by byte.
                      </p>
                    )}
                    {offer.chosen && offer.zippedFiles === 0 && (
                      <p className="muted small">None of these could be stored as .zip, so each stays as it is. The reason is on its line.</p>
                    )}
                  </div>
                ))}
                <p className="muted small">This saves space on the card only. Games do not start faster.</p>
              </div>
            )}
            {plan.readyCount > 0 && canTest && (
              <div className="importer-test">
                <label>
                  <input type="checkbox" checked={testAfter} onChange={(e) => setTestAfter(e.target.checked)} /> Test the games after the copy
                </label>
                <p className="muted small">Runs in the background, about a minute a game, on a copy. Nothing waits for it, and the copy is not changed by it.</p>
              </div>
            )}
          </details>
        </section>
      )}

    </div>
  )
}

/** The results of "Test the games after the copy", in plain words. Filled in as each test ends. */
function CopyTests({ tests }: { tests: CopyTestView }) {
  if (tests.status === 'none') return null
  const done = tests.done ?? 0
  const total = tests.total ?? 0
  return (
    <div className="importer-tests" aria-label="Tests after the copy">
      <p className="small">
        <strong>Tests</strong>
      </p>
      {tests.status === 'running' && (
        <p className="muted small" role="status">
          {total === 0 ? 'Looking at the copied games…' : `Testing ${Math.min(done + 1, total)} of ${total}…`} The copy is already done.
        </p>
      )}
      {(tests.items ?? []).map((entry) => (
        <div key={entry.name} className="importer-test-item">
          <p className="small">
            <span className="importer-name">{entry.name}</span>
          </p>
          {entry.result.ok ? (
            <>
              <p className="small">{entry.result.headline}.</p>
              {entry.result.lines.map((line) => (
                <p key={line} className="muted small">
                  {line}
                </p>
              ))}
            </>
          ) : (
            <p className="muted small">{entry.result.text}</p>
          )}
        </div>
      ))}
      {tests.status === 'done' && (tests.skipped ?? 0) > 0 && (
        <p className="muted small">{tests.skipped} more were not tested. Use Test this game on them in Games.</p>
      )}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'game-importer',
  title: 'Add games from this computer',
  summary: 'Copy game files into the right console folder on the card.',
  group: 'Games',
  Screen
}
