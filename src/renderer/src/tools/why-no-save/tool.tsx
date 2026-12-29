import { useEffect, useId, useMemo, useState, type FormEvent } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'
import { problemText } from '../index'
import type {
  CardCheck,
  GameChoice,
  Scope,
  SaveFinding,
  SaveListItem,
  SwitchOff,
  WhatSaved
} from '../../../../core/why-no-save'
import type { ToolResult } from '../../../../core/tool-types'
import { formatSize } from '../../format'
import './tool.css'

type Outcome =
  | { status: 'refused'; reason: string }
  | { status: 'unknown-game' }
  | { status: 'checked'; result: CardCheck }

const WHAT: { value: WhatSaved; label: string }[] = [
  { value: 'in-game', label: "The game's own save" },
  { value: 'save-state', label: 'A save state (a snapshot the emulator made)' },
  { value: 'both', label: 'Both' },
  { value: 'unsure', label: 'Not sure' }
]
const SWITCH: { value: SwitchOff; label: string }[] = [
  { value: 'menu', label: 'From the menu (Quit, then Shutdown)' },
  { value: 'other', label: 'Pulling the power, or the battery running out' },
  { value: 'unsure', label: 'Not sure' }
]
const PICK_LIMIT = 200
const WHEN = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

const PROBLEMS: Record<'busy' | 'card-gone' | 'cancelled' | 'failed', string> = {
  busy: 'Something else is using the card. Wait for it to finish, then try again.',
  'card-gone': 'The card was taken out. Put it back in and try again.',
  cancelled: 'Stopped.',
  failed: "That didn't work. Try again, and check the card is still in."
}

const HEADLINE: Record<CardCheck['verdict'], string> = {
  'no-problem': 'No problem found on the card.',
  'likely-cause': 'Likely cause found.',
  'several-causes': 'Several possible causes.',
  'cannot-tell': 'Cannot tell from the card.'
}

const HEADLINE_DETAIL: Record<CardCheck['verdict'], string> = {
  'no-problem':
    "The checks that can see the card found nothing wrong with it. That doesn't mean saving will work. The card can't show the things listed below.",
  'likely-cause': 'One thing on the card could stop saving. Check it first.',
  'several-causes': 'More than one thing on the card could stop saving. None of them is proved. Check each in turn.',
  'cannot-tell': 'The card shows only clues, and none of them proves a cause. Here is what to check.'
}

const SAFE_SHUTDOWN =
  'To switch off safely, open the menu, choose Quit, then Shutdown (on dArkOS: Options, then Quit, then Shutdown). Wait until the screen goes dark before you take the card out.'

function problemFrom(result: Exclude<ToolResult, { ok: true }>): string {
  return PROBLEMS[result.reason]
}

function when(ms: number): string {
  return WHEN.format(new Date(ms))
}

function SaveRow({ item }: { item: SaveListItem }) {
  const flags = [
    item.empty ? 'Empty' : null,
    item.odd ? 'Unusual size' : null,
    item.dated === 'future' ? 'Date in the future' : item.dated === 'early' ? 'Date before 2020' : null
  ].filter(Boolean)
  return (
    <li>
      <div>
        <span className="row-name">{item.title ?? 'No matching game'}</span>
        <span className="muted small block">{item.file}</span>
        {flags.length > 0 && <span className="small block warn-text">{flags.join(' · ')}</span>}
      </div>
      <span className="muted small">
        {item.kind === 'in-game' ? 'In-game save' : 'Save state'} · {formatSize(item.bytes)} · {when(item.modifiedMs)}
      </span>
    </li>
  )
}

const TONE_DOT: Record<SaveFinding['tone'], string | undefined> = { strong: 'bad', possible: 'unknown', hint: undefined }
const TONE_TEXT: Record<SaveFinding['tone'], string> = {
  strong: 'Strong evidence on the card.',
  possible: 'A possible cause, not proof.',
  hint: 'A clue, not proof.'
}

function FindingRow({ finding }: { finding: SaveFinding }) {
  return (
    <li className="finding">
      <h3 className="finding-title">
        <span className="dot" data-tone={TONE_DOT[finding.tone]} aria-hidden="true" />
        <span>{finding.title}</span>
      </h3>
      {finding.bytes !== undefined && <p className="small">Free space: {formatSize(finding.bytes)}</p>}
      <p className="muted finding-meaning">{finding.detail}</p>
      <p className="muted small">
        <span className="accent">Next:</span> {finding.next}
      </p>
      <p className="muted small">{TONE_TEXT[finding.tone]}</p>
    </li>
  )
}

function Result({ outcome, onAgain }: { outcome: Outcome; onAgain: () => void }) {
  if (outcome.status === 'refused') {
    return (
      <div className="callout result" role="status">
        <p>{outcome.reason}</p>
        <p>
          <button type="button" className="outline" onClick={onAgain}>
            Start again
          </button>
        </p>
      </div>
    )
  }
  if (outcome.status === 'unknown-game') {
    return (
      <div className="callout result" role="status">
        <p>That game isn't on the card any more. Choose it again.</p>
        <p>
          <button type="button" className="outline" onClick={onAgain}>
            Start again
          </button>
        </p>
      </div>
    )
  }
  const { result } = outcome
  return (
    <section className="why-result" aria-live="polite">
      <h3 className="result-verdict">{HEADLINE[result.verdict]}</h3>
      <p className="muted">{HEADLINE_DETAIL[result.verdict]}</p>

      {result.findings.length > 0 && (
        <>
          <h3>What the check found</h3>
          <ul className="findings">
            {result.findings.map((finding) => (
              <FindingRow key={finding.id + finding.title} finding={finding} />
            ))}
          </ul>
        </>
      )}

      {result.saves.length > 0 && (
        <>
          <h3>{result.chosenTitle ? `Saves for ${result.chosenTitle}` : 'Saves to look at'}</h3>
          <ul className="rows">
            {result.saves.map((item) => (
              <SaveRow key={item.file} item={item} />
            ))}
          </ul>
        </>
      )}

      <h3>How saves are written</h3>
      <p className="small">
        Most games write their save when you save in the game, or when you close the game properly. If the handheld is switched
        off while a game is open, whatever was not written yet is lost. On ArkOS, press Hotkey + X to open the emulator menu, close the game from there, then switch off. The button for closing is not on our list yet, so check it in a game.
      </p>
      <p className="small muted">
        For PlayStation games, the handheld settings have a setting, "Write in-game saves to the card", that writes them every so often.
      </p>

      <h3>What the check looked at</h3>
      <ul className="plain-list">
        {result.checked.map((line) => (
          <li key={line} className="muted">
            {line}
          </li>
        ))}
      </ul>

      {result.notes.length > 0 && (
        <>
          <h3>Could not be read</h3>
          <ul className="plain-list">
            {result.notes.map((note) => (
              <li key={note} className="muted">
                {note}
              </li>
            ))}
          </ul>
        </>
      )}

      <h3>What the card can't show</h3>
      <ul className="plain-list">
        {result.cannotShow.map((line) => (
          <li key={line} className="muted">
            {line}
          </li>
        ))}
      </ul>

      <h3>Before you change anything</h3>
      <p className="muted">
        Make a backup first, in the Backup tab. Then, if you change a game or a save, the History tab can undo it.
      </p>
      <p className="muted">{SAFE_SHUTDOWN}</p>

      <p>
        <button type="button" className="outline" onClick={onAgain}>
          Check again
        </button>
      </p>
    </section>
  )
}

interface SameTitleRow {
  console: string
  members: { fileName: string; id: string; saved: boolean }[]
  outcome: string
  newest: string | null
  can: string
}

/** The same game twice in one folder: which copy has the newer save, and hiding the other in the menu (one Undo). */
function SameTitles({ run }: { run: ToolScreenProps['run'] }) {
  const [rows, setRows] = useState<SameTitleRow[] | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const load = () => {
    void run('sameTitles').then((outcome) => {
      if (outcome.ok && Array.isArray(outcome.value)) setRows(outcome.value as SameTitleRow[])
      else setRows([])
    })
  }
  useEffect(() => {
    load()
    // `run` changes on each render of the tab, so it is left out on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  if (rows === null || rows.length === 0) return null
  return (
    <section className="same-titles" aria-labelledby="same-titles-heading">
      <h2 id="same-titles-heading">The same game is here twice</h2>
      {note ? <p className="small" role="status">{note}</p> : null}
      {rows.map((row) => {
        const keep = row.newest ? row.members.find((m) => m.fileName === row.newest) : null
        const hide = keep ? row.members.find((m) => m.id !== keep.id) : null
        return (
          <article key={row.console + row.members.map((m) => m.id).join('|')} className="same-title-row">
            <p className="small">{row.outcome}</p>
            <p className="small">{row.can}</p>
            {keep && hide ? (
              <button
                type="button"
                className="outline"
                onClick={() =>
                  void run('keepOne', { console: row.console, hideId: hide.id }).then((outcome) => {
                    if (!outcome.ok) return setNote(problemText(outcome))
                    const value = outcome.value as { status: string; reason?: string }
                    setNote(value.status === 'done' ? `Hidden ${hide.fileName} in the menu. Undo is in History.` : value.reason ?? 'It did not finish.')
                    load()
                  })
                }
              >
                Keep {keep.fileName} in the menu, hide {hide.fileName}
              </button>
            ) : null}
          </article>
        )
      })}
    </section>
  )
}

function Screen({ driveId, run, cancel, progress }: ToolScreenProps) {
  void driveId
  const [what, setWhat] = useState<WhatSaved>('in-game')
  const [scope, setScope] = useState<Scope>('all')
  const [switchOff, setSwitchOff] = useState<SwitchOff>('menu')
  const [allFail, setAllFail] = useState(false)
  const [games, setGames] = useState<GameChoice[] | null>(null)
  const [query, setQuery] = useState('')
  const [gameId, setGameId] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const groupName = useId()
  const searchId = useId()
  const pickId = useId()

  useEffect(() => {
    let alive = true
    run('games').then((result) => {
      if (!alive) return
      if (result.ok && Array.isArray(result.value)) setGames(result.value as GameChoice[])
      else setGames([])
    })
    return () => {
      alive = false
    }
  }, [run])

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const list = games ?? []
    const found = needle ? list.filter((g) => g.title.toLowerCase().includes(needle)) : list
    return found.slice(0, PICK_LIMIT)
  }, [games, query])

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (scope === 'one' && !gameId) {
      setProblem('Choose a game first, or check all games.')
      return
    }
    setProblem(null)
    setBusy(true)
    const result = await run('check', { what, scope, gameId: scope === 'one' ? gameId : null, switchOff, allFail: scope === 'all' && allFail })
    setBusy(false)
    if (!result.ok) {
      setOutcome(null)
      setProblem(problemFrom(result))
      return
    }
    setOutcome(result.value as Outcome)
  }

  if (outcome) return <Result outcome={outcome} onAgain={() => setOutcome(null)} />

  return (
    <>
    <SameTitles run={run} />
    <form onSubmit={onSubmit} className="why-form">
      <p className="muted">
        This check only reads the card. It changes nothing, and it writes no test file. Before you start, make a backup
        in the Backup tab. It is the safe first step.
      </p>

      <fieldset className="why-question">
        <legend>What didn't save?</legend>
        {WHAT.map((option) => (
          <label key={option.value} className="check">
            <input
              type="radio"
              name={`${groupName}-what`}
              value={option.value}
              checked={what === option.value}
              onChange={() => setWhat(option.value)}
            />
            {option.label}
          </label>
        ))}
      </fieldset>

      <fieldset className="why-question">
        <legend>One game, or all of them?</legend>
        <label className="check">
          <input type="radio" name={`${groupName}-scope`} checked={scope === 'all'} onChange={() => setScope('all')} />
          All games on the card
        </label>
        <label className="check">
          <input type="radio" name={`${groupName}-scope`} checked={scope === 'one'} onChange={() => setScope('one')} />
          One game
        </label>
        {scope === 'all' && (
          <label className="check">
            <input type="checkbox" checked={allFail} onChange={(event) => setAllFail(event.target.checked)} />
            Every game I try fails to save
          </label>
        )}
      </fieldset>

      {scope === 'one' && (
        <div className="why-pick">
          <label htmlFor={searchId} className="muted small block">
            Find the game by its name
          </label>
          <input
            id={searchId}
            type="search"
            className="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Type part of the name"
          />
          <label htmlFor={pickId} className="muted small block">
            {games === null ? 'Loading games…' : `${matches.length} shown`}
          </label>
          <select id={pickId} value={gameId} onChange={(event) => setGameId(event.target.value)} size={Math.min(8, Math.max(3, matches.length))}>
            <option value="">Choose a game</option>
            {matches.map((g) => (
              <option key={g.id} value={g.id}>
                {g.title} ({g.consoleName})
              </option>
            ))}
          </select>
        </div>
      )}

      <fieldset className="why-question">
        <legend>How do you usually switch off?</legend>
        {SWITCH.map((option) => (
          <label key={option.value} className="check">
            <input
              type="radio"
              name={`${groupName}-switch`}
              value={option.value}
              checked={switchOff === option.value}
              onChange={() => setSwitchOff(option.value)}
            />
            {option.label}
          </label>
        ))}
      </fieldset>

      {problem && (
        <p className="callout result" role="alert">
          {problem}
        </p>
      )}

      <p>
        <button type="submit" className="primary" disabled={busy}>
          {busy ? 'Checking…' : 'Check the card'}
        </button>{' '}
        {busy ? (
          <button type="button" className="outline" onClick={cancel}>
            Stop
          </button>
        ) : null}
        {progress && busy && (
          <span className="muted small">
            {' '}
            {progress.done.toLocaleString()} of {progress.total.toLocaleString()}
          </span>
        )}
      </p>
    </form>
    </>
  )
}

export const tool: ToolScreen = {
  id: 'why-no-save',
  title: "Why won't it save?",
  summary: 'A read-only check that looks for the usual causes and explains what it finds.',
  group: 'Check and repair',
  Screen
}
