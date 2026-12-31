import { useEffect, useRef, useState } from 'react'
import { formatSize } from '../format'
import { cardMatches, sortCards } from '../../../core/card-find'
import { labelsFor } from '../../../core/card-label'
import { countWords } from '../../../core/job-time'
import { useLanguage } from '../i18n'
import './my-cards.css'

/* The window never imports the core. These shapes match src/core/my-cards.ts and src/main/tools/my-cards.ts. */
type Out = { ok: true; value: any } | { ok: false; reason: string; text: string }
type Card = {
  id: string
  name: string
  note: string | null
  kind: string
  games: number
  saves: number
  sizeBytes: number | null
  lastSeen: string | null
  lastUpdate: 'complete' | 'unfinished'
  problems: string[]
  plugged: boolean
  consoles: string[]
  rememberedAt: string
}
type Clash = {
  console: string
  save: string
  a: { cardId: string; cardName: string; modifiedAt: string }
  b: { cardId: string; cardName: string; modifiedAt: string }
}
type Hit = { cardId: string; cardName: string; console: string; file: string; plugged: boolean; lastSeen: string | null; lastUpdate: string }
type Ask = { driveId: string; reason: 'content-differs' | 'several-fit' | 'older-record'; candidates: Card[] }
type Editing =
  | { mode: 'remember'; driveId: string }
  | { mode: 'rename'; id: string }
  | { mode: 'merge'; id: string }
  | { mode: 'forget'; id: string }
  | null

export interface PluggedCard {
  id: string
  name: string
}

const MAX_HITS_SHOWN = 200
const RETRY_MS = 5000
const MAX_RETRIES = 24

const PROBLEMS: Partial<Record<string, string>> = {
  busy: 'Something else is using the card. This will be tried again.',
  'card-gone': 'The card was taken out.',
  cancelled: 'Stopped.',
  failed: "That didn't work. Nothing on the card was changed."
}

/** Turns a tool result into the answer, or a plain sentence when it didn't work. */
function unwrap(result: unknown): Out {
  const r = result as { ok: boolean; value?: unknown; reason?: string }
  if (!r || typeof r !== 'object') return { ok: false, reason: 'failed', text: PROBLEMS.failed ?? '' }
  if (!r.ok) {
    const reason = r.reason ?? 'failed'
    return { ok: false, reason, text: PROBLEMS[reason] ?? PROBLEMS.failed ?? "That didn't work." }
  }
  return r.value as Out
}

function dateText(iso: string | null | undefined): string {
  if (!iso) return 'never'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? 'unknown date' : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

export function MyCards({
  drives,
  onPlugged,
  suggest
}: {
  drives: PluggedCard[] | null
  onPlugged?: (names: { driveId: string; name: string; since: string }[]) => void
  /** A plain suggested name for a card, from its content. Shown as the starting text, never applied by itself. */
  suggest?: (driveId: string) => string
}) {
  const { t } = useLanguage()
  const [cards, setCards] = useState<Card[] | null>(null)
  const [clashes, setClashes] = useState<Clash[]>([])
  const [setAside, setSetAside] = useState(0)
  const [query, setQuery] = useState('')
  const [find, setFind] = useState('')
  const [sortBy, setSortBy] = useState<'name' | 'lastSeen'>('name')
  const [hits, setHits] = useState<{ list: Hit[]; total: number } | null>(null)
  const [unremembered, setUnremembered] = useState<Set<string>>(new Set())
  const [asks, setAsks] = useState<Ask[]>([])
  const [editing, setEditing] = useState<Editing>(null)
  const [draft, setDraft] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const pluggedIds = (drives ?? []).map((d) => d.id)
  const pluggedKey = pluggedIds.join('\n')
  const seen = useRef<Set<string>>(new Set())
  const queue = useRef<{ driveId: string; tries: number }[]>([])
  const running = useRef(false)
  const pluggedRef = useRef(pluggedIds)
  pluggedRef.current = pluggedIds

  const reload = async () => {
    const out = unwrap(await window.studio.myCards('list', { pluggedIds: pluggedRef.current }))
    if (!out.ok) return setMessage(out.text)
    setCards(out.value.cards)
    onPlugged?.(out.value.plugged ?? [])
    setClashes(out.value.clashes)
    setSetAside(out.value.setAside.length)
  }

  useEffect(() => {
    void reload()
    // reload is stable enough: it reads only refs and the bridge.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Search runs over every remembered card, as the person types.
  useEffect(() => {
    let stale = false
    void (async () => {
      const out = unwrap(await window.studio.myCards('search', { query, pluggedIds: pluggedRef.current }))
      if (stale) return
      if (!out.ok) return setMessage(out.text)
      setHits(query.trim() ? { list: out.value.hits, total: out.value.total } : null)
    })()
    return () => {
      stale = true
    }
  }, [query])

  // On each plug-in, the card is read again in the background, one card at a time.
  useEffect(() => {
    if (!drives) return
    const present = new Set(drives.map((d) => d.id))
    for (const d of drives) {
      if (seen.current.has(d.id)) continue
      seen.current.add(d.id)
      queue.current.push({ driveId: d.id, tries: 0 })
    }
    for (const id of [...seen.current]) if (!present.has(id)) seen.current.delete(id)
    void pump()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pluggedKey])

  const pump = async () => {
    if (running.current) return
    running.current = true
    try {
      while (queue.current.length > 0) {
        const job = queue.current.shift()!
        if (!pluggedRef.current.includes(job.driveId)) continue
        const out = unwrap(await window.studio.runTool(job.driveId, 'my-cards', 'refresh'))
        if (!out.ok && out.reason === 'busy' && job.tries < MAX_RETRIES) {
          queue.current.push({ driveId: job.driveId, tries: job.tries + 1 })
          await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
          continue
        }
        if (!out.ok) {
          setMessage(out.text)
          continue
        }
        if (out.value.status === 'not-remembered') setUnremembered((s) => new Set(s).add(job.driveId))
        else if (out.value.status === 'ask') setAsks((a) => [...a.filter((x) => x.driveId !== job.driveId), { driveId: job.driveId, reason: out.value.reason, candidates: out.value.candidates }])
        else {
          setUnremembered((s) => without(s, job.driveId))
          if (out.value.status === 'unfinished') setMessage('A card was taken out before its read finished. Its last full copy is kept, and is marked.')
          await reload()
        }
      }
    } finally {
      running.current = false
    }
  }

  const act = async (run: () => Promise<Out>, after?: (value: any) => void) => {
    const out = await run()
    if (!out.ok) return setMessage(out.text)
    setMessage(null)
    after?.(out.value)
    await reload()
  }

  const finishDraft = () => {
    setEditing(null)
    setDraft('')
  }

  const answer = (ask: Ask, how: 'same' | 'different', recordId?: string) => {
    const name = how === 'different' ? draft.trim() : undefined
    return act(
      async () => unwrap(await window.studio.runTool(ask.driveId, 'my-cards', 'resolve', { answer: how, recordId, name })),
      (v) => {
        if (v.status === 'remembered' || v.status === 'updated') {
          setAsks((a) => a.filter((x) => x.driveId !== ask.driveId))
          setUnremembered((s) => without(s, ask.driveId))
        }
      }
    )
  }

  const shown = hits?.list.slice(0, MAX_HITS_SHOWN) ?? []
  const shownCards = sortCards(cards ?? [], sortBy).filter((c) => cardMatches(c, find))
  // Cards with the same name are told apart by size, then by the day remembered (see core/card-label.ts).
  const listed = labelsFor((cards ?? []).map((c) => ({ id: c.id, name: c.name, layout: null, sizeBytes: c.sizeBytes, since: c.rememberedAt.slice(0, 10) })))

  return (
    <section className="my-cards" aria-labelledby="my-cards-title">
      {/* moved:start */}
      <h2 id="my-cards-title">{t('start.cards.title')}</h2>
      <p className="muted">{t('start.cards.text')}</p>
      {/* moved:end */}

      {message && (
        <p className="callout my-cards-note" role="status">
          {message}
        </p>
      )}

      {setAside > 0 && (
        <p className="callout my-cards-note">
          {setAside === 1 ? 'One card record' : `${setAside} card records`} couldn't be read. {setAside === 1 ? 'It was' : 'They were'} set aside in the my-cards damaged folder, and nothing was lost.
        </p>
      )}

      {asks.map((ask) => (
        <div className="my-cards-ask" key={ask.driveId} role="group" aria-label="Which card is this?">
          {ask.reason === 'several-fit' ? (
            <p>More than one card you remembered could be this one. Which is it?</p>
          ) : ask.reason === 'older-record' ? (
            <p>Is this the card called “{ask.candidates[0]?.name}”? It is the same size and most of its contents match, but it was remembered before cards of one size could be told apart.</p>
          ) : (
            <p>
              This card is the same size as “{ask.candidates[0]?.name}”, but most of its contents are different. Is it the same card?
            </p>
          )}
          <div className="my-cards-row-actions">
            {ask.candidates.map((c) => (
              <button key={c.id} className="outline" onClick={() => void answer(ask, 'same', c.id)}>
                {ask.reason === 'several-fit' ? `This is ${c.name}` : ask.reason === 'older-record' ? 'Yes, the same card' : 'Same card'}
              </button>
            ))}
            <button className="link" onClick={() => { setEditing({ mode: 'remember', driveId: ask.driveId }); setDraft(suggest?.(ask.driveId) ?? '') }}>
              This is a different card
            </button>
          </div>
          {editing?.mode === 'remember' && editing.driveId === ask.driveId && (
            <NameForm
              label="Name this different card"
              value={draft}
              onChange={setDraft}
              submit="Remember this card"
              onSubmit={() => void answer(ask, 'different')}
              onCancel={finishDraft}
            />
          )}
        </div>
      ))}

      <div className="my-cards-search">
        <label htmlFor="my-cards-query">Search the games on all my cards</label>
        <input id="my-cards-query" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="A game's file name" />
        {hits && (
          <>
            <p className="muted" aria-live="polite">
              {hits.total === 0 ? 'No game with that name.' : `${hits.total} found${hits.total > shown.length ? `, showing the first ${shown.length}` : ''}.`}
            </p>
            <ul className="my-cards-list">
              {shown.map((h, i) => (
                <li key={`${h.cardId}-${h.console}-${h.file}-${i}`}>
                  <span className="my-cards-game">{h.file}</span>
                  <span className="muted">
                    {h.console} · on “{h.cardName}” · {h.plugged ? 'in the reader now' : 'not plugged in'}
                    {!h.plugged && h.lastSeen ? `, last seen ${dateText(h.lastSeen)}` : ''}
                    {h.lastUpdate === 'unfinished' ? ', last update didn’t finish' : ''}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      {[...unremembered].map((driveId) => {
        const drive = drives?.find((d) => d.id === driveId)
        if (!drive) return null
        return (
          <div className="my-cards-remember" key={driveId}>
            <p>This card isn’t remembered yet.</p>
            {editing?.mode === 'remember' && editing.driveId === driveId ? (
              <NameForm
                label="Name this card"
                value={draft}
                onChange={setDraft}
                submit="Remember this card"
                onSubmit={() =>
                  void act(
                    async () => unwrap(await window.studio.runTool(driveId, 'my-cards', 'remember', { name: draft.trim() })),
                    (v) => {
                      if (v.status === 'remembered' || v.status === 'already') setUnremembered((s) => without(s, driveId))
                      if (v.status === 'ask') setAsks((a) => [...a, { driveId, reason: v.reason, candidates: v.candidates }])
                      finishDraft()
                    }
                  )
                }
                onCancel={finishDraft}
              />
            ) : (
              <button className="outline" onClick={() => { setEditing({ mode: 'remember', driveId }); setDraft(suggest?.(driveId) ?? '') }}>
                Remember this card
              </button>
            )}
          </div>
        )
      })}

      {cards === null ? (
        <p className="muted">Loading…</p>
      ) : cards.length === 0 ? (
        /* moved:start */ <p className="muted">{t('start.cards.empty')}</p> /* moved:end */
      ) : (
        <>
        <div className="my-cards-find">
          <label htmlFor="my-cards-find">Find a card</label>
          <input id="my-cards-find" type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Name, console or date" />
          <label htmlFor="my-cards-sort">Order</label>
          <select id="my-cards-sort" value={sortBy} onChange={(e) => setSortBy(e.target.value as 'name' | 'lastSeen')}>
            <option value="name">By name</option>
            <option value="lastSeen">Last seen, newest first</option>
          </select>
        </div>
        {shownCards.length === 0 && <p className="muted" aria-live="polite">No card matches “{find.trim()}”.</p>}
        <ul className="my-cards-list cards">
          {shownCards.map((card) => (
            <li key={card.id}>
              <div className="my-cards-head">
                <strong>{listed.get(card.id) ?? card.name}</strong>
                <span className="muted">{card.plugged ? 'In the reader now' : 'Not plugged in'}</span>
              </div>
              <p className="muted">
                {card.kind} · {countWords(card.games, 'game')} · {countWords(card.saves, 'save')}
                {listed.get(card.id)?.includes(formatSize(card.sizeBytes)) ? '' : ` · ${formatSize(card.sizeBytes)}`} · last seen {dateText(card.lastSeen)}
                {card.note ? ` · ${card.note}` : ''}
              </p>
              {card.lastUpdate === 'unfinished' && (
                <p className="warn-text">Last update didn’t finish. This copy is from {dateText(card.lastSeen)}.</p>
              )}
              {card.problems.map((p) => (
                <p className="muted" key={p}>
                  {p}
                </p>
              ))}
              <div className="my-cards-row-actions">
                <button className="link" onClick={() => { setEditing({ mode: 'rename', id: card.id }); setDraft(card.name) }}>
                  Rename
                </button>
                {cards.length > 1 && (
                  <button className="link" onClick={() => setEditing({ mode: 'merge', id: card.id })}>
                    Merge
                  </button>
                )}
                <button className="link" onClick={() => setEditing({ mode: 'forget', id: card.id })}>
                  Forget
                </button>
              </div>
              {editing && 'id' in editing && editing.id === card.id && editing.mode === 'rename' && (
                <NameForm
                  label="New name"
                  value={draft}
                  onChange={setDraft}
                  submit="Save name"
                  onSubmit={() => void act(async () => unwrap(await window.studio.myCards('rename', { recordId: card.id, name: draft.trim() }))).then(finishDraft)}
                  onCancel={finishDraft}
                />
              )}
              {editing && 'id' in editing && editing.id === card.id && editing.mode === 'merge' && (
                <div className="my-cards-confirm">
                  <p>Merge into one of the other cards? The other card’s record is moved to the merged folder, not deleted. The card itself is not changed.</p>
                  <div className="my-cards-row-actions">
                    {cards
                      .filter((c) => c.id !== card.id)
                      .map((c) => (
                        <button
                          key={c.id}
                          className="outline"
                          onClick={() => void act(async () => unwrap(await window.studio.myCards('merge', { fromId: card.id, intoId: c.id }))).then(finishDraft)}
                        >
                          Merge {card.name} into {c.name}
                        </button>
                      ))}
                    <button className="link" onClick={finishDraft}>
                      Keep both
                    </button>
                  </div>
                </div>
              )}
              {editing && 'id' in editing && editing.id === card.id && editing.mode === 'forget' && (
                <div className="my-cards-confirm">
                  <p>Forget “{card.name}”? Its record is removed from this computer. The card itself is not changed.</p>
                  <div className="my-cards-row-actions">
                    <button className="outline" onClick={() => void act(async () => unwrap(await window.studio.myCards('forget', { recordId: card.id }))).then(finishDraft)}>
                      Forget this card
                    </button>
                    <button className="link" onClick={finishDraft}>
                      Keep it
                    </button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
        </>
      )}

      {clashes.length > 0 && (
        <div className="my-cards-clashes">
          <h3>The same save is on two cards</h3>
          <p className="muted">Their contents are different. Nothing was changed.</p>
          <ul className="my-cards-list">
            {clashes.map((c, i) => (
              <li key={`${c.a.cardId}-${c.b.cardId}-${c.console}-${c.save}-${i}`}>
                <span className="my-cards-game">{c.save}</span>
                <span className="muted">
                  {c.console}: “{c.a.cardName}” saved {dateText(c.a.modifiedAt)}, and “{c.b.cardName}” saved {dateText(c.b.modifiedAt)}.
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}

function without(set: Set<string>, id: string): Set<string> {
  const next = new Set(set)
  next.delete(id)
  return next
}

function NameForm(props: { label: string; value: string; onChange: (v: string) => void; submit: string; onSubmit: () => void; onCancel: () => void }) {
  return (
    <form
      className="my-cards-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (props.value.trim()) props.onSubmit()
      }}
    >
      <label>
        {props.label}
        <input value={props.value} maxLength={60} onChange={(e) => props.onChange(e.target.value)} autoFocus />
      </label>
      <div className="my-cards-row-actions">
        <button className="primary" type="submit" disabled={!props.value.trim()}>
          {props.submit}
        </button>
        <button className="link" type="button" onClick={props.onCancel}>
          Cancel
        </button>
      </div>
    </form>
  )
}
