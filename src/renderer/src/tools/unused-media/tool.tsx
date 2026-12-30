import { NOT_THIS_CARD } from '../../../../core/card-messages'
import { useState } from 'react'
import type { ApplyOutcome } from '../../../../core/types'
import { fileCount, formatSize } from '../../format'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

interface Item {
  id: number
  folder: string
  name: string
  bytes: number
  kind: 'picture' | 'video'
  picture: string | null
}

interface Preview {
  planId: string | null
  files: number
  bytes: number
  skipped: string[]
}

type Stage = 'start' | 'scanning' | 'listed' | 'previewing' | 'ready' | 'moving' | 'done'

const MESSAGES: Record<string, string> = {
  busy: 'Something else is using the card. Wait for it to finish, then try again.',
  'card-gone': 'The card was taken out. Put it back in and try again.',
  cancelled: 'Stopped. Nothing was moved.',
  failed: "That didn't work. Try again, and check the card is still in.",
  'changed-since-preview': 'Something changed on the card since the preview, so nothing was moved. Look again.',
  'other-card': NOT_THIS_CARD,
  'read-only': 'The card is read-only, so nothing was moved.',
  'card-removed': 'The card was taken out. Put it back in and try again.',
  other: "That didn't work, so nothing was moved. Try again, and check the card is still in."
}

function Screen({ run, cancel, progress }: ToolScreenProps) {
  const [stage, setStage] = useState<Stage>('start')
  const [items, setItems] = useState<Item[]>([])
  const [notes, setNotes] = useState<string[]>([])
  const [totalBytes, setTotalBytes] = useState(0)
  const [chosen, setChosen] = useState<Set<number>>(new Set())
  const [preview, setPreview] = useState<Preview | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const look = async () => {
    setStage('scanning')
    setMessage(null)
    setPreview(null)
    const result = await run('scan')
    if (!result.ok) {
      setStage('start')
      setMessage(MESSAGES[result.reason] ?? MESSAGES.failed!)
      return
    }
    const value = result.value as { items: Item[]; bytes: number; notes: string[] }
    setItems(value.items)
    setNotes(value.notes)
    setTotalBytes(value.bytes)
    setChosen(new Set(value.items.map((item) => item.id)))
    setStage('listed')
  }

  const makePreview = async () => {
    setStage('previewing')
    setMessage(null)
    const ids = items.filter((item) => chosen.has(item.id)).map((item) => item.id)
    const result = await run('preview', { ids })
    if (!result.ok) {
      setStage('listed')
      setMessage(MESSAGES[result.reason] ?? MESSAGES.failed!)
      return
    }
    setPreview(result.value as Preview)
    setStage('ready')
  }

  const move = async () => {
    if (!preview?.planId) return
    setStage('moving')
    setMessage(null)
    const result = await run('move', { planId: preview.planId })
    if (!result.ok) {
      setStage('ready')
      setMessage(MESSAGES[result.reason] ?? MESSAGES.failed!)
      return
    }
    const outcome = result.value as ApplyOutcome
    setPreview(null)
    setItems([])
    setNotes([])
    setStage('done')
    if (outcome.status === 'done') {
      setMessage(`Set aside ${fileCount(outcome.files)}. History can put them back.`)
    } else if (outcome.status === 'interrupted') {
      setMessage('Some files were set aside, but not all could be put back yet. Open History to finish putting them back.')
    } else {
      setMessage(MESSAGES[outcome.reason] ?? MESSAGES.other!)
    }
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
  const busy = stage === 'scanning' || stage === 'previewing' || stage === 'moving'

  return (
    <>
      {message && <p role="status">{message}</p>}

      {stage === 'start' && (
        <button type="button" className="primary" onClick={look}>
          Look for unused pictures and videos
        </button>
      )}

      {stage === 'scanning' && <p className="muted">Looking through the card. Nothing is changed.</p>}

      {(stage === 'listed' || stage === 'previewing' || stage === 'ready') && (
        <>
          {items.length === 0 ? (
            <p>No unused pictures or videos were found.</p>
          ) : (
            <>
              <p>
                {fileCount(items.length)} not used by any game, using {formatSize(totalBytes)}. Pick the ones to set
                aside; they are moved to a holding folder and nothing is deleted.
              </p>
              <p className="inline-actions">
                <button type="button" className="link" onClick={() => setChosen(new Set(items.map((i) => i.id)))} disabled={busy}>
                  Choose all
                </button>
                <button type="button" className="link" onClick={() => setChosen(new Set())} disabled={busy}>
                  Choose none
                </button>
              </p>
              <ul className="rows unused-list">
                {items.map((item) => (
                  <li key={item.id}>
                    <label className="unused-pick">
                      <input
                        type="checkbox"
                        checked={chosen.has(item.id)}
                        disabled={busy}
                        onChange={(event) => toggle(item.id, event.target.checked)}
                      />
                      {item.picture ? (
                        <img className="unused-thumb" src={item.picture} alt="" />
                      ) : (
                        <span className="muted small unused-none">{item.kind === 'video' ? 'Video' : 'No preview'}</span>
                      )}
                      <span>
                        <span className="row-name">{item.name}</span>
                        <span className="muted small block">{item.folder}</span>
                      </span>
                    </label>
                    <span className="muted figure">{formatSize(item.bytes)}</span>
                  </li>
                ))}
              </ul>
              {notes.map((note) => (
                <p key={note} className="muted small">
                  {note}
                </p>
              ))}
            </>
          )}

          {stage === 'listed' && items.length > 0 && (
            <p className="inline-actions">
              <button type="button" className="primary" disabled={chosen.size === 0} onClick={makePreview}>
                Preview {fileCount(chosen.size)}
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
                    Set aside {fileCount(preview.files)}, {formatSize(preview.bytes)}?
                  </p>
                  <p className="muted small">They are moved into the card's holding folder. History can put them back.</p>
                </>
              ) : (
                <p>Nothing can be set aside from this choice.</p>
              )}
              {preview.skipped.map((text) => (
                <p key={text} className="muted small">
                  {text}
                </p>
              ))}
              <div className="inline-actions">
                {preview.planId && (
                  <button type="button" className="primary" onClick={move}>
                    Set aside these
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

      {stage === 'moving' && (
        <div className="backup-progress">
          {progress ? (
            <progress max={progress.total || 1} value={progress.done} aria-label="Setting files aside" />
          ) : (
            <progress aria-label="Setting files aside" />
          )}
          <p className="muted small">
            {progress ? `Set aside ${progress.done.toLocaleString()} of ${progress.total.toLocaleString()}…` : 'Starting…'}
          </p>
        </div>
      )}

      {stage === 'scanning' && (
        <p>
          <button type="button" className="link" onClick={cancel}>
            Stop
          </button>
        </p>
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
  id: 'unused-media',
  title: 'Unused pictures and videos',
  summary: 'Finds pictures and videos that no game uses any more, and sets them aside. History can put them back.',
  group: 'Tidy up',
  Screen
}
