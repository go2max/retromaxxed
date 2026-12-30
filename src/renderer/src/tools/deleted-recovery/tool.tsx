import { useState } from 'react'
import { formatSize } from '../../format'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

/*
 * Types only from core: the window must never load the file readers. The window never sees a path: a copy is
 * picked on the computer, and only its names, sizes, dates and ratings come back.
 */

type Rating = 'likely-complete' | 'perhaps-complete' | 'damaged' | 'unknown'

const RATING_WORDS: Record<Rating, string> = {
  'likely-complete': 'Likely complete',
  'perhaps-complete': 'Perhaps complete',
  damaged: 'Damaged or partly overwritten',
  unknown: 'Unknown'
}

const FORMAT_WORDS: Record<string, string> = { exfat: 'exFAT', fat32: 'FAT32' }

interface Found {
  key: string
  folder: string
  name: string
  nameWhole: boolean
  size: number
  modifiedMs: number | null
  rating: Rating
  reason: string
  savable: boolean
}

interface PartView {
  number: number
  typeName: string
  size: number
  format: string | null
  status: string
  message: string
  notes: string[]
  deletedFolders: number
  emptyDeleted: number
  found: Found[]
}

interface ScanView {
  status: 'scanned' | 'unreadable' | 'cancelled'
  scanId?: string
  message: string
  notes: string[]
  partitions?: PartView[]
}

interface SaveRow {
  name: string
  rating: string
  copied: boolean
  reason: string
}

interface SaveView {
  status: 'saved' | 'cancelled'
  copied: number
  total: number
  folderName: string
  rows: SaveRow[]
}

/** What the main process sends back for a save: the rows, or one plain reason it didn't start. */
type SaveReply = SaveView | { status: 'refused' | 'failed'; message: string } | { status: 'nothing-chosen' }

type Shown = ScanView | { status: 'nothing-chosen' } | null

const FAILURES: Record<'busy' | 'card-gone' | 'cancelled' | 'failed', string> = {
  busy: 'Something else is using the card. Wait for it to finish, then try again.',
  'card-gone': 'The card was taken out. Put it back in and try again.',
  cancelled: 'Stopped. Nothing was changed.',
  failed: 'That didn\u2019t work. Try again.'
}

function whenText(ms: number | null): string {
  return ms === null ? 'Date not known' : new Date(ms).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })
}

function Partition({ part, chosen, onToggle, disabled }: { part: PartView; chosen: Set<string>; onToggle: (key: string) => void; disabled: boolean }) {
  const title = `Part ${part.number}${part.format ? `, ${FORMAT_WORDS[part.format] ?? part.format}` : ''}, ${formatSize(part.size)}`
  return (
    <section className="drec-part" aria-labelledby={`drec-part-${part.number}`}>
      <h3 id={`drec-part-${part.number}`}>{title}</h3>
      <p className="muted small">{part.message}</p>
      {part.notes.map((note) => (
        <p key={note} className="muted small">{note}</p>
      ))}
      {part.found.length > 0 && (
        <table className="drec-table">
          <caption className="sr-only">Deleted files in part {part.number}</caption>
          <thead>
            <tr>
              <th scope="col">Keep</th>
              <th scope="col">Name</th>
              <th scope="col">Folder</th>
              <th scope="col">Size</th>
              <th scope="col">Date</th>
              <th scope="col">How sure</th>
            </tr>
          </thead>
          <tbody>
            {part.found.map((f) => (
              <tr key={f.key}>
                <td>
                  {f.savable ? (
                    <input
                      type="checkbox"
                      aria-label={`Keep ${f.name}`}
                      checked={chosen.has(f.key)}
                      disabled={disabled}
                      onChange={() => onToggle(f.key)}
                    />
                  ) : (
                    <span className="muted small">Can&rsquo;t copy</span>
                  )}
                </td>
                <th scope="row">{f.name}{!f.nameWhole && <span className="muted small"> (first letter lost)</span>}</th>
                <td>{f.folder || 'Top folder'}</td>
                <td className="drec-num">{formatSize(f.size)}</td>
                <td>{whenText(f.modifiedMs)}</td>
                <td>
                  <span>{RATING_WORDS[f.rating]}</span>
                  <span className="muted small drec-reason">{f.reason}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {part.found.length === 0 && part.status === 'scanned' && <p className="muted">Nothing deleted was found here.</p>}
    </section>
  )
}

function Screen({ run }: ToolScreenProps) {
  const [shown, setShown] = useState<Shown>(null)
  const [running, setRunning] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [saved, setSaved] = useState<SaveView | null>(null)
  const [saving, setSaving] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)

  async function look() {
    setRunning(true)
    setFailure(null)
    setSaved(null)
    setRefusal(null)
    setChosen(new Set())
    const result = await run('lookAtCopy')
    setRunning(false)
    if (!result.ok) {
      setShown(null)
      setFailure(FAILURES[result.reason])
      return
    }
    setShown(result.value as Shown)
  }

  function toggle(key: string) {
    setChosen((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  async function save() {
    if (shown?.status !== 'scanned' || !shown.scanId || chosen.size === 0) return
    setSaving(true)
    setRefusal(null)
    setFailure(null)
    const result = await run('saveChosen', { scanId: shown.scanId, keys: [...chosen] })
    setSaving(false)
    if (!result.ok) {
      setFailure(FAILURES[result.reason])
      return
    }
    const value = result.value as SaveReply
    if (value.status === 'refused' || value.status === 'failed') {
      setRefusal(value.message)
      return
    }
    if (value.status === 'nothing-chosen') return
    setSaved(value as SaveView)
    setChosen(new Set())
  }

  const scan = shown?.status === 'scanned' || shown?.status === 'unreadable' || shown?.status === 'cancelled' ? (shown as ScanView) : null
  const scanned = scan?.status === 'scanned'

  return (
    <div className="drec-tool">
      <section className="drec-start" aria-labelledby="drec-before">
        <h3 id="drec-before">Before you start</h3>
        <p>Success is not guaranteed. A deleted file is often still on the card, but anything written since can have replaced it.</p>
        <p>Stop using this card now. Don&rsquo;t play on it, save to it, or let anything write to it.</p>
        <p className="muted small">
          This works on a copy of the card, not the card. If the card is in the reader, first make a full copy of it. Then choose the copy here.
        </p>
        <div className="drec-actions">
          <button type="button" className="outline" onClick={() => window.dispatchEvent(new CustomEvent('studio:show-backup'))}>
            Go to the Backup tab
          </button>
          <button type="button" className="primary" disabled={running} onClick={() => void look()}>
            Choose a copy of a card (.img)
          </button>
        </div>
      </section>

      {running && <p role="status">Looking through the copy&hellip; This can take a while for a big card.</p>}
      {failure && <p role="alert">{failure}</p>}
      {scan?.status === 'unreadable' && <p role="alert">{scan.message}</p>}
      {scan?.status === 'cancelled' && <p role="status">{scan.message}</p>}
      {shown?.status === 'nothing-chosen' && <p className="muted">No copy was chosen.</p>}

      {scanned && (
        <div className="drec-results">
          <p className="muted small">{scan.message}</p>
          {scan.notes.map((note) => (
            <p key={note} className="muted small">{note}</p>
          ))}
          {scan.partitions?.map((part) => (
            <Partition key={part.number} part={part} chosen={chosen} onToggle={toggle} disabled={saving} />
          ))}
          <div className="drec-save">
            <p>
              {chosen.size === 0 ? 'Tick the files to keep.' : `${chosen.size} ${chosen.size === 1 ? 'file' : 'files'} ticked.`} Nothing is recovered until you have looked at each one.
            </p>
            <button type="button" className="primary" disabled={chosen.size === 0 || saving} onClick={() => void save()}>
              Copy the ticked files to a new folder on this computer
            </button>
            <p className="muted small">The copy goes to a new folder you choose. Nothing on the card or in the copy changes.</p>
          </div>
          {refusal && <p role="alert">{refusal}</p>}
        </div>
      )}

      {saved && (
        <section className="drec-saved" aria-labelledby="drec-saved-head">
          <h3 id="drec-saved-head">
            Copied {saved.copied} of {saved.total} {saved.total === 1 ? 'file' : 'files'}
          </h3>
          <p className="muted small">
            In a new folder called {saved.folderName}, with a note for each file. Look at each one before you rely on it.
          </p>
          <ul className="drec-rows">
            {saved.rows.map((row, i) => (
              <li key={`${row.name}-${i}`}>
                <span>{row.name}</span> <span className="muted small">{row.rating}. {row.reason}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'deleted-recovery',
  title: 'Deleted files',
  summary: 'Look for saves and games deleted from a copy of a card, and copy the ones you choose to this computer.',
  group: 'Check and repair',
  Screen
}
