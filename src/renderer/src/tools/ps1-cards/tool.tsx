import { useEffect, useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '..'
import { problemText } from '..'
import './tool.css'

/* What the main process sends back. Checked by shape here. */
interface GameView {
  id: string
  title: string
  fileName: string
  card: string | null
  cardMatch: 'matched' | 'name-case' | 'none'
  verdict: 'fine' | 'likely-menu' | 'wont-start' | 'cannot-tell' | null
  reasons: string[]
  notes: string[]
  needsPlaylist: boolean
}
interface CardView {
  name: string
  bytes: number
  readable: boolean
  state: string
  saves: { productCode: string; title: string | null; titleState: string; blocks: number; bytes: number }[]
  problems: string[]
}
interface FixView {
  key: string
  label: string
  kind: string
}
interface ScanView {
  ok: boolean
  refusal: string | null
  notes: string[]
  games: GameView[]
  cards: CardView[]
  fixes: FixView[]
}
interface Preview {
  ok: boolean
  key?: string
  label?: string
  changes?: number
  note?: string
  reason?: string
}

const VERDICT_WORDS: Record<NonNullable<GameView['verdict']>, string> = {
  fine: 'Looks fine.',
  'likely-menu': 'Most likely the console opens its memory card or CD player menu instead of the game.',
  'wont-start': 'Most likely won’t start.',
  'cannot-tell': 'Can’t tell from the files.'
}

const CARD_WORDS: Record<GameView['cardMatch'], string> = {
  matched: 'Has its memory card.',
  'name-case': 'Its card name has other capitals. The handheld can’t find it.',
  none: 'No memory card yet.'
}

function Screen({ run, openTool }: ToolScreenProps) {
  const [view, setView] = useState<ScanView | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<(Preview & { key: string }) | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const look = async () => {
    setBusy(true)
    const outcome = await run('scan')
    setBusy(false)
    if (!outcome.ok) return setProblem(problemText(outcome))
    setProblem(null)
    setView(outcome.value as ScanView)
  }

  useEffect(() => {
    void look()
    // `run` changes on each render of the tab, so it is left out on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const askPreview = async (key: string) => {
    const outcome = await run('preview', { key })
    if (!outcome.ok) return setProblem(problemText(outcome))
    setPreview({ ...(outcome.value as Preview), key })
  }

  const apply = async (key: string) => {
    setBusy(true)
    const outcome = await run('apply', { key })
    setBusy(false)
    setPreview(null)
    if (!outcome.ok) return setProblem(problemText(outcome))
    const value = outcome.value as { status: string; reason?: string }
    setDone(value.status === 'done' ? 'Done. You can undo it in History.' : value.reason ?? 'It did not finish.')
    void look()
  }

  if (problem) return <p className="small">{problem}</p>
  if (!view) return <p className="muted small">Looking at the card…</p>
  if (!view.ok) return <p className="small">{view.refusal}</p>

  return (
    <div className="ps1-cards">
      <p className="small">
        PlayStation games and their memory cards. Nothing changes until you press a button and say yes. Every change can be undone in History.
      </p>
      {busy ? <p className="muted small">Working…</p> : null}
      {done ? <p className="small">{done}</p> : null}

      <section aria-labelledby="ps1-games">
        <h2 id="ps1-games">Games</h2>
        {view.games.length === 0 ? <p className="small">No PlayStation games in the psx folder.</p> : null}
        {view.games.map((g) => (
          <article key={g.id} className="ps1-game">
            <h3>{g.title}</h3>
            <p className="muted small">{g.fileName}</p>
            <p className="small">{g.verdict ? VERDICT_WORDS[g.verdict] : 'This kind of file is not checked.'}</p>
            {g.reasons.map((r) => (
              <p key={r} className="muted small">
                {r}
              </p>
            ))}
            <p className="small">{CARD_WORDS[g.cardMatch]}</p>
            {g.notes.map((n) => (
              <p key={n} className="muted small">
                {n}
              </p>
            ))}
            {g.needsPlaylist && openTool ? (
              <button type="button" onClick={() => openTool('disc-playlists')}>
                Make a playlist for these discs
              </button>
            ) : null}
          </article>
        ))}
      </section>

      <section aria-labelledby="ps1-fixes">
        <h2 id="ps1-fixes">Fixes that are certain</h2>
        {view.fixes.length === 0 ? <p className="small">None needed.</p> : null}
        {view.fixes.map((f) => (
          <div key={f.key} className="ps1-fix">
            <p className="small">{f.label}</p>
            {preview?.key === f.key ? (
              preview.ok ? (
                <>
                  <p className="small">
                    {preview.note ?? ''} {preview.changes} change{preview.changes === 1 ? '' : 's'}.
                  </p>
                  <button type="button" onClick={() => void apply(f.key)}>
                    Yes, do it
                  </button>{' '}
                  <button type="button" onClick={() => setPreview(null)}>
                    Not now
                  </button>
                </>
              ) : (
                <p className="small">{preview.reason}</p>
              )
            ) : (
              <button type="button" onClick={() => void askPreview(f.key)}>
                Show what would change
              </button>
            )}
          </div>
        ))}
      </section>

      <section aria-labelledby="ps1-cards">
        <h2 id="ps1-cards">Card files</h2>
        {view.cards.length === 0 ? <p className="small">No memory card files in the psx folder.</p> : null}
        {view.cards.map((c) => (
          <article key={c.name} className="ps1-card">
            <h3>{c.name}</h3>
            <p className="small">{c.readable ? `${c.saves.length} save${c.saves.length === 1 ? '' : 's'} read.` : 'Could not be read as a card.'}</p>
            {c.saves.map((s) => (
              <p key={`${s.productCode}-${s.bytes}`} className="muted small">
                {s.productCode} · {s.title ?? (s.titleState === 'cannot-decode' ? 'Title can’t be read here' : 'No title')} · {s.blocks} block{s.blocks === 1 ? '' : 's'}
              </p>
            ))}
            {c.problems.map((p) => (
              <p key={p} className="small">
                {p}
              </p>
            ))}
          </article>
        ))}
      </section>
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'ps1-cards',
  title: 'PlayStation games and memory cards',
  summary: 'Checks PS1 games and their memory cards on this card: whether a disc will start, and whether each card is named right and readable.',
  group: 'Check and repair',
  Screen
}
