import { useEffect, useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '..'
import { problemText } from '..'
import { MoreChoices } from '../../help-level/MoreChoices'
import './tool.css'

/* What the main process sends back. Checked by shape here. */
interface GameView {
  words: { outcome: string; why: string; can: string }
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
  halfRenamed?: { from: string; to: string; taken: boolean; label: string }[]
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

  // A failed or refused look gets "Try again": the screen would otherwise stay stuck until the tool is left.
  const retry = (
    <p>
      <button type="button" className="outline" onClick={() => void look()}>
        Try again
      </button>
    </p>
  )
  if (problem)
    return (
      <div>
        <p className="small">{problem}</p>
        {retry}
      </div>
    )
  if (!view) return <p className="muted small">Looking at the card…</p>
  if (!view.ok)
    return (
      <div>
        <p className="small">{view.refusal}</p>
        {retry}
      </div>
    )

  return (
    <div className="ps1-cards">
      <p className="muted small">Nothing changes until you press a button and say yes. Every change can be undone in History.</p>
      {busy ? <p className="muted small">Working…</p> : null}
      {done ? <p className="small">{done}</p> : null}

      <section aria-labelledby="ps1-games">
        <h2 id="ps1-games">Games</h2>
        {view.games.length === 0 ? <p className="small">No PlayStation games in the psx folder.</p> : null}
        {view.games.map((g) => (
          <article key={g.id} className="ps1-game">
            <h3>{g.title}</h3>
            <p className="small ps1-outcome">{g.words.outcome}</p>
            <p className="small">{g.words.why}</p>
            <p className="small">{g.words.can}</p>
            {g.needsPlaylist && openTool ? (
              <button type="button" className="outline" onClick={() => openTool('disc-playlists')}>
                Make a playlist for these discs
              </button>
            ) : null}
            <MoreChoices title="Details">
              <p className="muted small">File: {g.fileName}</p>
              <p className="muted small">Memory card: {CARD_WORDS[g.cardMatch]}{g.card ? ` (${g.card})` : ''}</p>
              {g.verdict ? <p className="muted small">Check result: {VERDICT_WORDS[g.verdict]}</p> : null}
              {g.reasons.map((r) => (
                <p key={r} className="muted small">
                  {r}
                </p>
              ))}
              {g.notes.map((n) => (
                <p key={n} className="muted small">
                  {n}
                </p>
              ))}
            </MoreChoices>
          </article>
        ))}
      </section>

      {(view.halfRenamed ?? []).map((h) => (
        <section key={h.from} aria-labelledby="ps1-half">
          <h2 id="ps1-half">A memory card was left half renamed</h2>
          <p className="small">{h.label}</p>
          {!h.taken && view.fixes.some((f) => f.kind === 'put-back' && f.key === `put-back:${h.from}`) ? (
            <button type="button" onClick={() => void apply(`put-back:${h.from}`)}>
              Put it back
            </button>
          ) : null}
        </section>
      ))}

      <section aria-labelledby="ps1-fixes">
        <h2 id="ps1-fixes">Fixes that are certain</h2>
        {view.fixes.filter((f) => f.kind !== 'put-back').length === 0 ? <p className="small">None needed.</p> : null}
        {view.fixes.filter((f) => f.kind !== 'put-back').map((f) => (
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
        <h2 id="ps1-cards">Memory card files</h2>
        <p className="muted small">Saves the games keep. Open a card to see what is in it.</p>
        {view.cards.length === 0 ? <p className="small">No memory card files in the psx folder.</p> : null}
        {view.cards.map((c) => (
          <article key={c.name} className="ps1-card">
            <h3>{c.name}</h3>
            <p className="small">{c.readable ? (c.problems.length ? 'Something in this card is wrong.' : 'This card reads fine.') : 'This file is not a memory card the app can read.'}</p>
            <MoreChoices title="Details">
              {c.saves.map((s) => (
                <p key={`${s.productCode}-${s.bytes}`} className="muted small">
                  {s.productCode} · {s.title ?? (s.titleState === 'cannot-decode' ? 'Title can’t be read here' : 'No title')} · {s.blocks} block{s.blocks === 1 ? '' : 's'}
                </p>
              ))}
              {c.problems.map((p) => (
                <p key={p} className="muted small">
                  {p}
                </p>
              ))}
            </MoreChoices>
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
