import { NOT_THIS_CARD } from '../../../../core/card-messages'
import { useMemo, useState } from 'react'
import type { ApplyOutcome } from '../../../../core/types'
import { fileCount, formatSize } from '../../format'
import type { ToolScreen, ToolScreenProps } from '../index'
import { UseAsPicture } from './UseAsPicture'
import './tool.css'

interface Item {
  id: number
  console: string
  folder: string
  game: string | null
  matched: boolean
  name: string
  bytes: number
  taken: string
  picture: string | null
}

interface Preview {
  planId: string | null
  files: { console: string; game: string | null; name: string; bytes: number }[]
  bytes: number
  skipped: string[]
}

type Stage = 'start' | 'scanning' | 'listed' | 'previewing' | 'ready' | 'deleting' | 'done'

const MESSAGES: Record<string, string> = {
  busy: 'Something else is using the card. Wait for it to finish, then try again.',
  'card-gone': 'The card was taken out. Put it back in and try again.',
  'card-removed': 'The card was taken out. Put it back in and try again.',
  cancelled: 'Stopped. Nothing was changed.',
  failed: "That didn't work. Try again, and check the card is still in.",
  'changed-since-preview': 'Something changed on the card since the preview, so nothing was deleted. Look again.',
  'other-card': NOT_THIS_CARD,
  'read-only': 'The card is read-only, so nothing was deleted.',
  other: "That didn't work, so nothing was deleted. Try again, and check the card is still in."
}

/** Screenshots grouped by console and game. Unmatched ones have their own group and are never hidden. */
function groupOf(items: Item[]): { key: string; title: string; items: Item[] }[] {
  const groups = new Map<string, { key: string; title: string; items: Item[] }>()
  for (const item of items) {
    const key = item.matched ? `${item.console}\u0000${item.game}` : 'unmatched'
    const title = item.matched ? `${item.game} (${item.console})` : 'Unmatched'
    const group = groups.get(key) ?? { key, title, items: [] }
    group.items.push(item)
    groups.set(key, group)
  }
  return [...groups.values()].sort((a, b) => a.title.localeCompare(b.title))
}

function Screen({ driveId, run, cancel, progress }: ToolScreenProps) {
  const [stage, setStage] = useState<Stage>('start')
  const [items, setItems] = useState<Item[]>([])
  const [notes, setNotes] = useState<string[]>([])
  const [chosen, setChosen] = useState<Set<number>>(new Set())
  const [preview, setPreview] = useState<Preview | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [big, setBig] = useState<{ id: number; picture: string | null } | null>(null)

  const groups = useMemo(() => groupOf(items), [items])

  const look = async () => {
    setStage('scanning')
    setMessage(null)
    setPreview(null)
    setBig(null)
    const result = await run('scan')
    if (!result.ok) {
      setStage('start')
      setMessage(MESSAGES[result.reason] ?? MESSAGES.failed!)
      return
    }
    const value = result.value as { items: Item[]; notes: string[] }
    setItems(value.items)
    setNotes(value.notes)
    setChosen(new Set())
    setStage('listed')
  }

  const openBig = async (item: Item) => {
    setBig({ id: item.id, picture: null })
    const result = await run('full', { ids: [item.id] })
    const picture = result.ok ? ((result.value as { picture: string | null }).picture ?? null) : null
    setBig({ id: item.id, picture })
    if (!picture) setMessage("This screenshot couldn't be shown. Its file is still on the card.")
  }

  const copy = async () => {
    setMessage(null)
    const ids = [...chosen]
    const result = await run('copy', { ids })
    if (!result.ok) {
      setMessage(MESSAGES[result.reason] ?? MESSAGES.failed!)
      return
    }
    const value = result.value as { status: string; copied: number; failed: string[] }
    if (value.status === 'cancelled') setMessage('Nothing was copied.')
    else if (value.failed.length === 0) setMessage(`Copied ${fileCount(value.copied)} to your computer. The originals are still on the card.`)
    else setMessage(`Copied ${fileCount(value.copied)}. Could not copy: ${value.failed.join(', ')}. The originals are still on the card.`)
  }

  const makePreview = async () => {
    setStage('previewing')
    setMessage(null)
    const result = await run('preview', { ids: [...chosen] })
    if (!result.ok) {
      setStage('listed')
      setMessage(MESSAGES[result.reason] ?? MESSAGES.failed!)
      return
    }
    setPreview(result.value as Preview)
    setStage('ready')
  }

  const remove = async () => {
    if (!preview?.planId) return
    setStage('deleting')
    setMessage(null)
    const result = await run('remove', { planId: preview.planId })
    if (!result.ok) {
      setStage('ready')
      setMessage(MESSAGES[result.reason] ?? MESSAGES.failed!)
      return
    }
    const outcome = result.value as ApplyOutcome
    setPreview(null)
    setItems([])
    setNotes([])
    setChosen(new Set())
    setStage('done')
    if (outcome.status === 'done') setMessage(`Deleted ${fileCount(outcome.files)}. Undo them in History.`)
    else if (outcome.status === 'interrupted') setMessage('Some files were moved, but not all. Open History to finish putting them back.')
    else setMessage(MESSAGES[outcome.reason] ?? MESSAGES.other!)
  }

  const toggle = (id: number, on: boolean) => {
    setChosen((current) => {
      const next = new Set(current)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
    setPreview(null)
    setStage((current) => (current === 'ready' ? 'listed' : current))
  }

  const chosenBytes = items.filter((item) => chosen.has(item.id)).reduce((sum, item) => sum + item.bytes, 0)
  const busy = stage === 'scanning' || stage === 'previewing' || stage === 'deleting'

  if (big) {
    const item = items.find((i) => i.id === big.id)
    return (
      <>
        <p>
          <button type="button" className="link" onClick={() => setBig(null)}>
            Back to screenshots
          </button>
        </p>
        {item && (
          <p className="muted small">
            {item.game ?? 'Unmatched'} · {item.taken}
          </p>
        )}
        {big.picture ? <img className="shot-full" src={big.picture} alt={item ? `${item.game ?? 'Screenshot'}, ${item.taken}` : ''} /> : <p className="muted">Loading…</p>}
        {item && big.picture && (
          <UseAsPicture
            driveId={driveId}
            shot={{ id: item.id, folder: item.folder, game: item.game, matched: item.matched, taken: item.taken }}
            onChanged={setMessage}
          />
        )}
      </>
    )
  }

  return (
    <>
      {message && <p role="status">{message}</p>}

      {stage === 'start' && (
        <button type="button" className="primary" onClick={look}>
          Look for screenshots
        </button>
      )}

      {stage === 'scanning' && (
        <>
          <p className="muted">Looking through the card. Nothing is changed.</p>
          <p>
            <button type="button" className="link" onClick={cancel}>
              Stop
            </button>
          </p>
        </>
      )}

      {(stage === 'listed' || stage === 'previewing' || stage === 'ready') && (
        <>
          {items.length === 0 ? (
            <p>No screenshots were found.</p>
          ) : (
            <>
              <p>
                {fileCount(items.length)}, newest first. Pick some to copy to your computer or delete. Nothing is changed until you
                press a button.
              </p>
              <p className="inline-actions">
                <button type="button" className="link" onClick={() => setChosen(new Set(items.map((i) => i.id)))} disabled={busy}>
                  Choose all
                </button>
                <button type="button" className="link" onClick={() => setChosen(new Set())} disabled={busy}>
                  Choose none
                </button>
              </p>
              {groups.map((group) => (
                <section key={group.key} className="shot-group">
                  <h3>{group.title}</h3>
                  <ul className="shot-grid">
                    {group.items.map((item) => (
                      <li key={item.id} className="shot-cell">
                        <label className="shot-pick">
                          <input
                            type="checkbox"
                            checked={chosen.has(item.id)}
                            disabled={busy}
                            onChange={(event) => toggle(item.id, event.target.checked)}
                            aria-label={`Choose ${item.name}`}
                          />
                        </label>
                        <button type="button" className="shot-open" onClick={() => openBig(item)} disabled={busy}>
                          {item.picture ? <img src={item.picture} alt="" /> : <span className="muted small">No preview</span>}
                        </button>
                        <span className="small block">{item.taken}</span>
                        <span className="muted small block">{formatSize(item.bytes)}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
              {notes.map((note) => (
                <p key={note} className="muted small">
                  {note}
                </p>
              ))}
            </>
          )}

          {stage === 'listed' && items.length > 0 && (
            <p className="inline-actions shot-actions">
              <button type="button" className="outline" disabled={chosen.size === 0} onClick={copy}>
                Copy {fileCount(chosen.size)} to computer
              </button>
              <button type="button" className="outline" disabled={chosen.size === 0} onClick={makePreview}>
                Delete {fileCount(chosen.size)}…
              </button>
              <span className="muted small">{formatSize(chosenBytes)} chosen</span>
            </p>
          )}
          {stage === 'previewing' && <p className="muted">Checking the choice. Nothing is changed.</p>}

          {stage === 'ready' && preview && (
            <div className="confirm">
              {preview.planId ? (
                <>
                  <p>
                    Delete these {fileCount(preview.files.length)}, {formatSize(preview.bytes)}?
                  </p>
                  <ul className="shot-names">
                    {preview.files.map((file) => (
                      <li key={file.name} className="small">
                        {file.name} <span className="muted">({file.console})</span>
                      </li>
                    ))}
                  </ul>
                  <p className="muted small">They are moved to the card's holding folder. Undo brings them back in History.</p>
                </>
              ) : (
                <p>Nothing can be deleted from this choice.</p>
              )}
              {preview.skipped.map((text) => (
                <p key={text} className="muted small">
                  {text}
                </p>
              ))}
              <div className="inline-actions">
                {preview.planId && (
                  <button type="button" className="primary" onClick={remove}>
                    Delete these
                  </button>
                )}
                <button type="button" className="outline" onClick={() => setStage('listed')}>
                  Back
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {stage === 'deleting' && (
        <div className="backup-progress">
          {progress ? (
            <progress max={progress.total || 1} value={progress.done} aria-label="Deleting screenshots" />
          ) : (
            <progress aria-label="Deleting screenshots" />
          )}
          <p className="muted small">Moving them to the holding folder…</p>
        </div>
      )}

      {stage === 'done' && (
        <p>
          <button type="button" className="outline" onClick={look}>
            Look again
          </button>
        </p>
      )}
    </>
  )
}

export const tool: ToolScreen = {
  id: 'screenshots',
  title: 'Screenshot gallery',
  summary: 'Shows the screenshots the handheld took, by game. Copy some to your computer, or delete them. Undo brings deleted ones back.',
  group: 'Pictures and sound',
  Screen
}
