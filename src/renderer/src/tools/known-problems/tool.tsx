import { useEffect, useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '..'
import { problemText } from '..'
import './tool.css'

/* The entries the main process sends. Checked by shape here. */
interface Entry {
  id: string
  title: string
  seen: string
  cause: string
  proof: string
  system: string
  emulator: string
  change: { kind: string; tool?: string; steps?: string[]; setting?: string; value?: string }
  check: string
  undo: string
  state: string
  readOnly: boolean
  sources: { title: string; url: string }[]
}
interface ListView {
  entries: Entry[]
  refused: number
}
interface SearchView {
  entries: Entry[]
}
interface FitsView {
  ids: string[]
}

const STATE_WORDS: Record<string, string> = {
  idea: 'Idea. Only to read. Not tried on a handheld yet.',
  'repaired-on-copy': 'Repaired on a copy. Not yet tried on a handheld.',
  'tried-on-handheld': 'Tried on a handheld. Not yet confirmed by a person.',
  confirmed: 'Confirmed by a person.'
}

function Entry({ entry, fits }: { entry: Entry; fits: boolean }) {
  return (
    <article className="known-entry">
      <h3>{entry.title}</h3>
      {fits && <p className="known-fits">This fits this card, most likely.</p>}
      <p className="small">You see: {entry.seen}</p>
      <p className="small">Most likely cause: {entry.cause}</p>
      <p className="muted small">How we know: {entry.proof}</p>
      <p className="muted small">For: {entry.system}, {entry.emulator}</p>
      <p className="small">{STATE_WORDS[entry.state] ?? entry.state}</p>
      {entry.readOnly ? <p className="muted small">This entry is for reading. The app does not offer it as a fix yet.</p> : null}
      {entry.change.kind === 'steps' && entry.change.steps ? (
        <ol className="small">
          {entry.change.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      ) : null}
      {entry.change.kind === 'setting' ? <p className="small">Setting: {entry.change.setting} to {entry.change.value}. Changed in the handheld settings, never here.</p> : null}
      <p className="small">Check: {entry.check}</p>
      <p className="small">Undo: {entry.undo}</p>
      <ul className="muted small known-sources">
        {entry.sources.map((s) => (
          <li key={s.url}>
            {s.title}: {s.url}
          </li>
        ))}
      </ul>
    </article>
  )
}

function Screen({ run, openTool }: ToolScreenProps) {
  const [list, setList] = useState<ListView | null>(null)
  const [fits, setFits] = useState<string[]>([])
  const [problem, setProblem] = useState<string | null>(null)
  const [typed, setTyped] = useState('')
  const [found, setFound] = useState<Entry[] | null>(null)

  useEffect(() => {
    let alive = true
    void run('list').then((outcome) => {
      if (!alive) return
      if (!outcome.ok) return setProblem(problemText(outcome))
      setList(outcome.value as ListView)
    })
    void run('fits').then((outcome) => {
      if (alive && outcome.ok) setFits((outcome.value as FitsView).ids)
    })
    return () => {
      alive = false
    }
    // `run` changes on each render of the tab, so it is left out on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const search = async () => {
    const outcome = await run('search', { text: typed })
    if (!outcome.ok) return setProblem(problemText(outcome))
    setFound((outcome.value as SearchView).entries)
  }

  if (problem) return <p className="small">{problem}</p>
  if (!list) return <p className="muted small">Loading…</p>

  return (
    <div className="known-problems">
      <p className="small">
        Fixes found on real cards. Each one says what the screen shows, why it happens, how we know, and how to undo it.
        {list.refused > 0 ? ` ${list.refused} entries were left out because they could not be read.` : ''}
      </p>

      <section aria-labelledby="known-see">
        <h2 id="known-see">I see an error</h2>
        <label className="small" htmlFor="known-typed">
          Type the words on the screen
        </label>
        <div className="known-search">
          <input id="known-typed" value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void search()} />
          <button type="button" onClick={() => void search()}>
            Find
          </button>
        </div>
        {found !== null && found.length === 0 ? <p className="small">Nothing in the list matches those words yet.</p> : null}
        {found?.map((entry) => (
          <Entry key={entry.id} entry={entry} fits={fits.includes(entry.id)} />
        ))}
      </section>

      <section aria-labelledby="known-card">
        <h2 id="known-card">What fits this card</h2>
        {fits.length === 0 ? <p className="small">Nothing on this card matches a known problem, as far as the app can see.</p> : null}
        {list.entries
          .filter((e) => fits.includes(e.id))
          .map((entry) => (
            <Entry key={entry.id} entry={entry} fits={true} />
          ))}
        {openTool ? (
          <button type="button" onClick={() => openTool('ps1-cards')}>
            Open PlayStation memory cards
          </button>
        ) : null}
      </section>

      <section aria-labelledby="known-all">
        <h2 id="known-all">All entries</h2>
        {list.entries.map((entry) => (
          <Entry key={entry.id} entry={entry} fits={fits.includes(entry.id)} />
        ))}
      </section>
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'known-problems',
  title: 'Known problems',
  summary: 'Fixes found on real cards, with what the screen shows and how to undo them. Type the words you see to find one.',
  group: 'Check and repair',
  Screen
}
