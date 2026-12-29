import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'
import { formatSize } from '../../format'
import './tool.css'

/* What the main process sends back. Ids and names only: no computer paths. */
interface PickRow {
  id: string
  title: string
  console: string
  consoleFolder: string
  bytes: number
  reason: string
  checks: string[]
}
interface Proposal {
  picks: PickRow[]
  counted: number
  leftOut: { id: string; title: string; reason: string }[]
  leftOutCount: number
  notes: string[]
  consoles: { folder: string; name: string; games: number }[]
  cardConsoles: { folder: string; name: string; games: number }[]
  cardGames: number
  withoutRating: number
  withoutGenre: number
  withoutEntry: number
  arcadePicked: boolean
}
interface Found {
  id: string
  title: string
  console: string
  bytes: number
}
interface Checked {
  counted: number
  games: number
  problems: string[]
  ok: boolean
}
interface Copied {
  status: 'done' | 'partly' | 'failed' | 'refused' | 'nothing'
  reason?: string
  folder?: string
  copied?: number
  notCopied?: { title: string; reason: string }[]
  notCopiedCount?: number
  notes?: string[]
}
interface Loaded {
  status: string
  reason?: string
  choices?: Choices
}
interface Choices {
  totalBytes: number | null
  perConsole: number | null
  consoles: string[] | null
  oneVersion: boolean
  always: string[]
  never: string[]
  seed: number
}

const DEFAULT_GB = 8
/** How many games are listed before "Show all". The copy always takes the whole set. */
const VISIBLE = 20
const GB = 1_000_000_000

function newSeed(): number {
  return Math.floor(Math.random() * 2_147_483_647)
}

/** Whole numbers only; blank means "no limit". Null when what was typed is not a usable number. */
function parseWhole(text: string, min: number, max: number): number | null | undefined {
  const t = text.trim()
  if (t === '') return null
  const n = Number(t)
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : undefined
}

function failed(reason: string): string {
  return reason === 'busy'
    ? 'Something else is using the card. Wait for it to finish, then try again.'
    : reason === 'card-gone'
      ? 'The card was taken out. Put it back in and try again.'
      : reason === 'cancelled'
        ? 'Stopped.'
        : "That didn't work. Try again, and check the card is still in."
}

function GameLists({
  label,
  ids,
  names,
  onAdd,
  onRemove,
  run
}: {
  label: string
  ids: string[]
  names: Map<string, string>
  onAdd: (found: Found) => void
  onRemove: (id: string) => void
  run: ToolScreenProps['run']
}) {
  const [text, setText] = useState('')
  const [results, setResults] = useState<Found[]>([])
  const inputId = useId()
  const runRef = useRef(run)
  runRef.current = run
  useEffect(() => {
    if (text.trim() === '') {
      setResults([])
      return
    }
    let stale = false
    const timer = setTimeout(async () => {
      const result = await runRef.current('search', { text })
      if (!stale && result.ok) setResults(result.value as Found[])
    }, 200)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [text])
  return (
    <div className="picker-list">
      <div className="field">
        <label htmlFor={inputId}>Find a game</label>
        <input id={inputId} type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Type part of a name" />
      </div>
      {results.length > 0 && (
        <ul className="rows">
          {results.map((f) => (
            <li key={f.id}>
              <div>
                <span className="row-name">{f.title}</span>
                <span className="muted small block">{f.console}</span>
              </div>
              <button type="button" className="link" onClick={() => onAdd(f)} aria-label={`${label}: ${f.title}`}>
                Add
              </button>
            </li>
          ))}
        </ul>
      )}
      {ids.length > 0 && (
        <ul className="rows">
          {ids.map((id) => (
            <li key={id}>
              <div>
                <span className="row-name">{names.get(id) ?? id}</span>
              </div>
              <button type="button" className="link" onClick={() => onRemove(id)} aria-label={`Remove ${names.get(id) ?? id}`}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Screen({ run, cancel, progress }: ToolScreenProps) {
  const [sizeText, setSizeText] = useState(String(DEFAULT_GB))
  const [perText, setPerText] = useState('')
  const [consoleFilter, setConsoleFilter] = useState<string[] | null>(null)
  const [oneVersion, setOneVersion] = useState(true)
  const [always, setAlways] = useState<string[]>([])
  const [never, setNever] = useState<string[]>([])
  const [names, setNames] = useState<Map<string, string>>(new Map())
  const [seed, setSeed] = useState(newSeed)
  const [proposal, setProposal] = useState<Proposal | null>(null)
  const [working, setWorking] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [removed, setRemoved] = useState<Set<string>>(new Set())
  const [added, setAdded] = useState<Found[]>([])
  const [checked, setChecked] = useState<Checked | null>(null)
  const [copying, setCopying] = useState(false)
  const [copied, setCopied] = useState<Copied | null>(null)
  const [showAll, setShowAll] = useState(false)
  // The window's run function changes on every render of the tab. Effects read it from here, so only real changes start them.
  const runRef = useRef(run)
  runRef.current = run

  const sizeGb = parseWhole(sizeText, 1, 2000)
  const perConsole = parseWhole(perText, 1, 100_000)
  const choices: Choices | null =
    sizeGb === undefined || perConsole === undefined
      ? null
      : {
          totalBytes: sizeGb === null ? null : sizeGb * GB,
          perConsole,
          consoles: consoleFilter,
          oneVersion,
          always,
          never,
          seed
        }
  const key = JSON.stringify(choices)

  // A new set whenever a choice changes. Ticks and additions start again from the new set.
  useEffect(() => {
    if (!choices) return
    let stale = false
    setWorking(true)
    const timer = setTimeout(async () => {
      const result = await runRef.current('propose', choices)
      if (stale) return
      setWorking(false)
      if (!result.ok) return setMessage(failed(result.reason))
      const value = result.value as Proposal & { status: string; reason?: string }
      if (value.status !== 'ok') return setMessage(value.reason ?? 'Those choices are not valid.')
      setMessage(null)
      setProposal(value)
      setRemoved(new Set())
      setAdded([])
      setCopied(null)
      setNames((prev) => {
        const next = new Map(prev)
        for (const p of value.picks) next.set(p.id, p.title)
        return next
      })
    }, 200)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [key])

  const shown = useMemo(() => {
    const rows = (proposal?.picks ?? []).filter((p) => !removed.has(p.id))
    return [
      ...rows,
      ...added.filter((a) => !rows.some((r) => r.id === a.id)).map((a) => ({ ...a, consoleFolder: '', reason: 'Added by you', checks: [] as string[] }))
    ]
  }, [proposal, removed, added])
  const ids = shown.map((s) => s.id)
  const idsKey = ids.join('\u0000')

  // Totals for the set as it is now, from the same rules the copy uses.
  useEffect(() => {
    if (!choices || !proposal) return
    if (removed.size === 0 && added.length === 0) {
      setChecked(null)
      return
    }
    let stale = false
    const timer = setTimeout(async () => {
      const result = await runRef.current('total', { ids, choices })
      if (!stale && result.ok) setChecked(result.value as Checked)
    }, 150)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [idsKey, key, proposal])

  const counted = checked?.counted ?? proposal?.counted ?? 0
  const problems = checked?.problems ?? []
  const sizeLimit = choices?.totalBytes ?? null

  const copy = async () => {
    if (!choices || ids.length === 0) return
    setCopying(true)
    setCopied(null)
    try {
      const result = await runRef.current('copy', { ids, choices })
      if (!result.ok) return setCopied({ status: 'failed', reason: failed(result.reason) })
      setCopied(result.value as Copied)
    } finally {
      setCopying(false)
    }
  }

  const useSaved = async () => {
    const result = await runRef.current('loadChoices')
    if (!result.ok) return setMessage(failed(result.reason))
    const value = result.value as Loaded
    if (value.status !== 'ok' || !value.choices) return setMessage(value.reason ?? 'Nothing was loaded.')
    const c = value.choices
    setSizeText(c.totalBytes === null ? '' : String(Math.round(c.totalBytes / GB)))
    setPerText(c.perConsole === null ? '' : String(c.perConsole))
    setConsoleFilter(c.consoles)
    setOneVersion(c.oneVersion)
    setAlways(c.always)
    setNever(c.never)
    setSeed(c.seed)
  }

  const startAgain = () => setSeed(newSeed())
  const addGame = (found: Found) => {
    setNames((prev) => new Map(prev).set(found.id, found.title))
    if (!shown.some((s) => s.id === found.id)) setAdded((prev) => [...prev, found])
    setChecked(null)
  }

  return (
    <div className="picker">
      <div className="picker-choices">
        <div className="field picker-size">
          <label htmlFor="picker-size">Size limit (GB)</label>
          <input
            id="picker-size"
            type="number"
            min={1}
            step={0.5}
            value={sizeText}
            onChange={(e) => setSizeText(e.target.value)}
            aria-invalid={sizeGb === undefined}
          />
          {sizeGb === undefined && <span className="muted small">Enter a whole number of GB.</span>}
        </div>
        <button type="button" className="outline" onClick={startAgain} disabled={!choices}>
          Pick again
        </button>
      </div>

      <div className="picker-summary" aria-live="polite">
        {working && !proposal && <p className="muted">Reading the card…</p>}
        {proposal && (
          <>
            <p>
              <strong>
                {ids.length.toLocaleString()} {ids.length === 1 ? 'game' : 'games'}
              </strong>{' '}
              <span className="muted">
                · {formatSize(counted)}
                {sizeLimit !== null ? ` of ${formatSize(sizeLimit)}` : ''}
                {proposal.consoles.length > 0 ? ` · ${proposal.consoles.length} ${proposal.consoles.length === 1 ? 'console' : 'consoles'}` : ''}
              </span>
            </p>
            {problems.map((p) => (
              <p key={p} className="picker-problem">
                {p}
              </p>
            ))}
            {proposal.leftOutCount > 0 && <p className="muted small">{proposal.leftOutCount.toLocaleString()} games were left out, because of the limits or because another version was picked.</p>}
          </>
        )}
        {message && <p className="picker-problem" role="alert">{message}</p>}
      </div>

      {proposal && (
        <ul className="rows picker-rows">
          {(showAll ? shown : shown.slice(0, VISIBLE)).map((row) => (
            <li key={row.id}>
              <label className="check picker-check">
                <input
                  type="checkbox"
                  checked
                  onChange={() => {
                    setChecked(null)
                    setRemoved((prev) => new Set(prev).add(row.id))
                    setAdded((prev) => prev.filter((a) => a.id !== row.id))
                  }}
                />
                <span>
                  <span className="row-name">{row.title}</span>
                  <span className="muted small block">
                    {row.console} · {row.reason}
                  </span>
                  {'checks' in row && row.checks.map((c) => (
                    <span key={c} className="muted small block">
                      {c}
                    </span>
                  ))}
                </span>
              </label>
              <span className="muted small">{formatSize(row.bytes)}</span>
            </li>
          ))}
        </ul>
      )}

      {proposal && shown.length > VISIBLE && !showAll && (
        <p>
          <button type="button" className="link" onClick={() => setShowAll(true)}>
            Show all {shown.length.toLocaleString()} games
          </button>
        </p>
      )}

      {proposal && (
        <div className="picker-copy">
          <p className="muted small">
            You'll choose a folder on this computer. A new folder is made inside it. The card is not changed.
          </p>
          {copying ? (
            <div className="picker-progress">
              <p>
                Copying… {progress ? `${Math.round((progress.done / Math.max(progress.total, 1)) * 100)}%` : ''}
              </p>
              <button type="button" className="outline" onClick={cancel}>
                Stop
              </button>
            </div>
          ) : (
            <button type="button" className="primary" onClick={copy} disabled={ids.length === 0 || problems.length > 0 || !choices}>
              Copy {ids.length.toLocaleString()} {ids.length === 1 ? 'game' : 'games'} to a new folder…
            </button>
          )}
        </div>
      )}

      {copied && <CopyResult copied={copied} />}

      {proposal && proposal.notes.length > 0 && (
        <ul className="muted small picker-notes">
          {proposal.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
      {proposal && (proposal.withoutRating > 0 || proposal.withoutGenre > 0) && (
        <p className="muted small">
          Your game list has no rating for {proposal.withoutRating.toLocaleString()} of {proposal.cardGames.toLocaleString()} games and no genre for{' '}
          {proposal.withoutGenre.toLocaleString()}. Those are picked by chance.
        </p>
      )}
      {proposal?.arcadePicked && <p className="muted small">Some arcade games need their parent or BIOS zips. Check they are on the card before you play them.</p>}

      <details className="picker-more">
        <summary>More choices</summary>
        <div className="picker-more-body">
          <div className="field">
            <label htmlFor="picker-per">Most games per console</label>
            <input id="picker-per" type="number" min={1} value={perText} onChange={(e) => setPerText(e.target.value)} placeholder="No limit" />
            {perConsole === undefined && <span className="muted small">Enter a whole number, or leave it blank.</span>}
          </div>
          <label className="check">
            <input type="checkbox" checked={oneVersion} onChange={(e) => setOneVersion(e.target.checked)} />
            <span>Only one version of each title (for example one region)</span>
          </label>
          <fieldset className="picker-consoles">
            <legend>Consoles to choose from</legend>
            <label className="check">
              <input type="checkbox" checked={consoleFilter === null} onChange={(e) => setConsoleFilter(e.target.checked ? null : [])} />
              <span>All consoles</span>
            </label>
            {consoleFilter !== null &&
              (proposal?.cardConsoles ?? []).map((c) => (
                <label key={c.folder} className="check">
                  <input
                    type="checkbox"
                    checked={consoleFilter.includes(c.folder.toLowerCase())}
                    onChange={(e) =>
                      setConsoleFilter((prev) => {
                        const list = prev ?? []
                        const folder = c.folder.toLowerCase()
                        return e.target.checked ? [...list, folder] : list.filter((f) => f !== folder)
                      })
                    }
                  />
                  <span>
                    {c.name} <span className="muted small">{c.games.toLocaleString()}</span>
                  </span>
                </label>
              ))}
          </fieldset>
          <h3>Always include</h3>
          <GameLists
            label="Always include"
            ids={always}
            names={names}
            run={run}
            onAdd={(f) => {
              setNames((prev) => new Map(prev).set(f.id, f.title))
              setAlways((prev) => (prev.includes(f.id) ? prev : [...prev, f.id]))
            }}
            onRemove={(id) => setAlways((prev) => prev.filter((x) => x !== id))}
          />
          <h3>Never include</h3>
          <GameLists
            label="Never include"
            ids={never}
            names={names}
            run={run}
            onAdd={(f) => {
              setNames((prev) => new Map(prev).set(f.id, f.title))
              setNever((prev) => (prev.includes(f.id) ? prev : [...prev, f.id]))
            }}
            onRemove={(id) => setNever((prev) => prev.filter((x) => x !== id))}
          />
          <h3>Add a game to this set</h3>
          <GameLists label="Add a game" ids={[]} names={names} run={run} onAdd={addGame} onRemove={() => {}} />
          <p>
            <button type="button" className="link" onClick={useSaved}>
              Load saved choices…
            </button>
          </p>
        </div>
      </details>
    </div>
  )
}

function CopyResult({ copied }: { copied: Copied }) {
  if (copied.status === 'refused' || copied.status === 'nothing') {
    return <p className="picker-problem" role="alert">{copied.status === 'nothing' ? 'Nothing was copied.' : copied.reason}</p>
  }
  const count = copied.copied ?? 0
  return (
    <div className="picker-result">
      <p>
        {copied.status === 'done'
          ? `Copied ${count.toLocaleString()} games to “${copied.folder}”.`
          : copied.status === 'partly'
            ? `Copied ${count.toLocaleString()} games to “${copied.folder}”. Some were not copied:`
            : `Nothing was copied.`}
      </p>
      {(copied.notCopied ?? []).length > 0 && (
        <ul className="rows">
          {(copied.notCopied ?? []).map((n, i) => (
            <li key={`${n.title}-${i}`}>
              <div>
                <span className="row-name">{n.title}</span>
                <span className="muted small block">{n.reason}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
      {(copied.notCopiedCount ?? 0) > (copied.notCopied ?? []).length && (
        <p className="muted small">{((copied.notCopiedCount ?? 0) - (copied.notCopied ?? []).length).toLocaleString()} more were not copied.</p>
      )}
      {(copied.notes ?? []).map((n) => (
        <p key={n} className="muted small">
          {n}
        </p>
      ))}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'game-picker',
  title: 'Pick a smaller set of games',
  summary: 'Builds a small, balanced set from your games and copies it to a new folder. The card is never changed.',
  group: 'Games',
  Screen
}
