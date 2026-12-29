import { useEffect, useMemo, useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'
import type { CameBack, DamagedList, FavoriteRow, FavoritesPreview, FavoritesView } from '../../../../core/favorites'
import type { ToolResult } from '../../../../core/tool-types'

const DAY = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

const PROBLEMS: Record<Exclude<ToolResult, { ok: true }>['reason'], string> = {
  busy: 'Something else is using the card. Wait for it to finish, then try again.',
  'card-gone': 'The card was taken out. Put it back in and try again.',
  cancelled: 'Stopped.',
  failed: "That didn't work. Try again, and check the card is still in."
}

function countText(count: number, one: string, many: string): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`
}

function dayText(value: string): string {
  const date = new Date(`${value}T00:00:00`)
  return Number.isNaN(date.getTime()) ? value : DAY.format(date)
}

function FavoritesScreen({ run, progress }: ToolScreenProps) {
  const [view, setView] = useState<FavoritesView | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  /** Ids of the favorites the owner has unticked. Each one is cleared when the change is saved. */
  const [unticked, setUnticked] = useState<Set<string>>(() => new Set())
  const [tidy, setTidy] = useState(true)
  const [preview, setPreview] = useState<FavoritesPreview | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [working, setWorking] = useState(false)

  const load = async () => {
    setWorking(true)
    const result = await run('list')
    setWorking(false)
    setUnticked(new Set())
    setPreview(null)
    if (result.ok) {
      setLoadError(null)
      setView(result.value as FavoritesView)
    } else {
      setView(null)
      setLoadError(PROBLEMS[result.reason])
    }
  }

  useEffect(() => {
    void load()
    // Read once when the tool opens. Each change re-reads the card itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const groups = useMemo(() => {
    const byConsole = new Map<string, { name: string; rows: FavoriteRow[] }>()
    for (const row of view?.rows ?? []) {
      const group = byConsole.get(row.console) ?? { name: row.consoleName, rows: [] }
      group.rows.push(row)
      byConsole.set(row.console, group)
    }
    return [...byConsole.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name))
  }, [view])

  const changeSelection = (next: Set<string>) => {
    setUnticked(next)
    setPreview(null)
    setMessage(null)
  }

  const toggle = (id: string) => {
    const next = new Set(unticked)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    changeSelection(next)
  }

  const untickConsole = (rows: FavoriteRow[]) => {
    const next = new Set(unticked)
    for (const row of rows) next.add(row.id)
    changeSelection(next)
  }

  const askPreview = async () => {
    setWorking(true)
    setMessage(null)
    const result = await run('preview', { unticked: [...unticked], tidy })
    setWorking(false)
    if (result.ok) setPreview(result.value as FavoritesPreview)
    else setMessage(PROBLEMS[result.reason])
  }

  const save = async () => {
    if (!preview) return
    setWorking(true)
    const result = await run('apply', { unticked: [...unticked], tidy, version: preview.version })
    setWorking(false)
    if (!result.ok) {
      setMessage(PROBLEMS[result.reason])
      return
    }
    const outcome = result.value as { status: string; cleared?: number; removed?: number }
    if (outcome.status === 'done') {
      const done = [
        (outcome.cleared ?? 0) > 0 ? `${countText(outcome.cleared ?? 0, 'favorite', 'favorites')} cleared` : '',
        (outcome.removed ?? 0) > 0 ? `${countText(outcome.removed ?? 0, 'repeated entry', 'repeated entries')} removed` : ''
      ].filter(Boolean)
      setMessage(`Saved: ${done.join(' and ')}. You can undo this in History.`)
      await load()
    } else if (outcome.status === 'nothing') {
      setMessage('Nothing to change.')
      await load()
    } else if (outcome.status === 'changed') {
      setMessage('The card changed since you looked. Reading it again. Check the list, then preview again.')
      await load()
    } else {
      setMessage(PROBLEMS.failed)
    }
  }

  if (loadError) return <p role="alert">{loadError}</p>
  if (!view) return <p className="muted">{working ? 'Reading the card…' : ''}</p>

  const total = view.rows.length
  const kept = total - unticked.size
  const busy = working || progress !== null

  return (
    <div className="favorites">
      {view.cameBack.length > 0 && <CameBackNote items={view.cameBack} />}
      {view.damaged.length > 0 && <DamagedNote lists={view.damaged} />}

      <p>
        {total === 0
          ? 'No favorites on this card.'
          : `${countText(total, 'favorite', 'favorites')} on this card. ${kept.toLocaleString()} will stay marked if you save now.`}
      </p>

      {total > 0 && (
        <p className="favorites-controls">
          <button type="button" className="outline" onClick={() => changeSelection(new Set(view.rows.map((r) => r.id)))} disabled={busy}>
            Clear all
          </button>{' '}
          <button type="button" className="outline" onClick={() => changeSelection(new Set())} disabled={busy || unticked.size === 0}>
            Keep all
          </button>
        </p>
      )}

      {total > 0 && (
        <label className="check">
          <input type="checkbox" checked={tidy} onChange={(event) => { setTidy(event.target.checked); setPreview(null) }} disabled={busy} />
          <span>Remove repeated entries, keeping the one with more details. The game file is never touched.</span>
        </label>
      )}

      {groups.map(([folder, group]) => (
        <section key={folder} aria-label={group.name}>
          <h3>
            {group.name}{' '}
            <button type="button" className="link small" onClick={() => untickConsole(group.rows)} disabled={busy}>
              Clear all in {group.name}
            </button>
          </h3>
          <ul className="rows">
            {group.rows.map((row) => (
              <li key={row.id}>
                <label className="check">
                  <input type="checkbox" checked={!unticked.has(row.id)} onChange={() => toggle(row.id)} disabled={busy} />
                  <span>
                    {row.title}
                    {row.copies > 1 && <span className="muted small"> · listed {row.copies} times</span>}
                    {row.fileMissing && <span className="muted small"> · game file not found</span>}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </section>
      ))}

      {total > 0 && (
        <p className="favorites-actions">
          <button type="button" className="outline" onClick={askPreview} disabled={busy || (unticked.size === 0 && !tidy)}>
            Preview changes
          </button>{' '}
          <button type="button" className="primary" onClick={save} disabled={busy || !preview || preview.lines.length === 0}>
            Save changes
          </button>
        </p>
      )}

      {preview && <PreviewList preview={preview} />}
      {message && <p role="status" className="muted">{message}</p>}
    </div>
  )
}

function CameBackNote({ items }: { items: CameBack[] }) {
  return (
    <div className="check-result callout" role="status">
      <p>
        {countText(items.length, 'favorite', 'favorites')} came back after you cleared them.{' '}
        The menu keeps its own copy of game details in a folder this tool can't reach, and it can put a favorite back from that copy.
      </p>
      <ul className="rows">
        {items.map((item) => (
          <li key={item.id}>
            <span>
              {item.title} <span className="muted small">· {item.console} · cleared {dayText(item.clearedOn)}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function DamagedNote({ lists }: { lists: DamagedList[] }) {
  return (
    <div className="check-result callout" role="alert">
      <p>These game lists can't be read, so they are left unchanged:</p>
      <ul className="rows">
        {lists.map((list) => (
          <li key={list.console}>
            <span>
              {list.consoleName} <span className="muted small">· {list.reason}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function PreviewList({ preview }: { preview: FavoritesPreview }) {
  if (preview.lines.length === 0) return <p className="muted">Nothing to change.</p>
  return (
    <section aria-label="Changes to save">
      <p>
        {preview.cleared > 0 && `${countText(preview.cleared, 'favorite', 'favorites')} will be cleared. `}
        {preview.removed > 0 && `${countText(preview.removed, 'repeated entry', 'repeated entries')} will be removed. `}
        Game files are not touched.
      </p>
      <ul className="rows">
        {preview.lines.map((line, index) => (
          <li key={`${line.console}-${line.title}-${index}`}>
            <span>
              {line.title} <span className="muted small">· {line.console} · {line.text}</span>
            </span>
          </li>
        ))}
      </ul>
      {preview.damaged.length > 0 && <p className="muted small">Lists that can't be read are left unchanged.</p>}
    </section>
  )
}

export const tool: ToolScreen = {
  id: 'favorites',
  title: 'Favorites',
  summary: 'Shows every favorite on the card in one list. Clear some or all, and remove repeated entries.',
  group: 'Games',
  Screen: FavoritesScreen
}
