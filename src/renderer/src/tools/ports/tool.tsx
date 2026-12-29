import { useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'
import { problemText } from '../index'
import type { ToolResult } from '../../../../core/tool-types'
import './tool.css'

interface Row {
  id: number
  name: string
  bytes: number | null
  fileCount: number
  status: 'ready' | 'needs-files' | 'unknown'
  problems: string[]
  missingItems: string[]
  hasScript: boolean
  hasFolder: boolean
  canSetAside: boolean
}

interface Listing {
  signature: string
  rows: Row[]
  complete: boolean
  unreadable: number
  folderFound: boolean
  leftoverSaves: number
}

const PROBLEM_TEXT: Record<string, string> = {
  'no-folder': 'The folder is missing. The script is left, so it will not start.',
  'no-script': 'No launch script. This folder is not a port the menu can start.',
  'missing-items': 'Files this port needs are not on the card.',
  'port-json-unreadable': "Its port.json can't be read.",
  'shared-folder': 'Another script uses this folder. Only the script can be set aside.'
}

const STATUS_TEXT: Record<Row['status'], string> = {
  ready: 'Ready to run',
  'needs-files': 'Needs your own game files',
  unknown: 'Unknown. Shown only; it is not set aside.'
}

function sizeText(bytes: number | null): string {
  if (bytes === null) return 'Not fully read'
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

function Screen({ run, cancel }: ToolScreenProps) {
  const [busy, setBusy] = useState(false)
  const [listing, setListing] = useState<Listing | null>(null)
  const [picked, setPicked] = useState<Record<number, boolean>>({})
  const [shown, setShown] = useState<Record<number, string | null>>({})
  const [preview, setPreview] = useState<{ planId: string; names: string[]; bytes: number; files: number; skipped: string[]; keptSaves: { name: string; count: number }[] } | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const call = async (action: string, args?: unknown): Promise<Record<string, unknown> | null> => {
    setBusy(true)
    let result: ToolResult
    try {
      result = await run(action, args)
    } catch {
      result = { ok: false, reason: 'failed' }
    }
    setBusy(false)
    if (!result.ok) {
      setMessage(problemText({ ok: false, reason: result.reason }))
      return null
    }
    return result.value as Record<string, unknown>
  }

  const load = async () => {
    setMessage(null)
    setDone(null)
    setPreview(null)
    setPicked({})
    setShown({})
    const v = await call('list')
    if (!v) return
    if (v.status === 'refused') return setMessage(String(v.reason))
    setListing(v as unknown as Listing)
  }

  const chosen = listing ? listing.rows.filter((r) => picked[r.id] && r.canSetAside).map((r) => r.id) : []

  const showInstructions = async (row: Row) => {
    if (!listing) return
    const v = await call('instructions', { id: row.id, signature: listing.signature })
    if (v) setShown({ ...shown, [row.id]: v.text ? String(v.text) : 'No instructions came with this port.' })
  }

  const backupOne = async (row: Row) => {
    if (!listing) return
    setMessage(null)
    const v = await call('backup', { id: row.id, signature: listing.signature })
    if (!v) return
    if (v.status === 'done') setDone(`${row.name} is backed up to this computer: ${v.files} files, ${sizeText(Number(v.bytes))}.`)
    else setMessage(String(v.reason ?? 'The backup did not finish.'))
  }

  const previewNow = async () => {
    if (!listing || chosen.length === 0) return
    setMessage(null)
    setDone(null)
    const v = await call('preview', { ids: chosen, signature: listing.signature })
    if (!v) return
    if (v.status === 'refused') return setMessage(String(v.reason))
    setPreview(v as unknown as typeof preview)
  }

  const setAside = async () => {
    if (!preview) return
    setMessage(null)
    const v = await call('apply', { planId: preview.planId })
    if (!v) return
    if (v.status === 'done') setDone(`Set aside: ${preview.names.join(', ')}. You can undo this in History.`)
    else setMessage(String(v.reason ?? 'Nothing was set aside.'))
    setPreview(null)
    setListing(null)
  }

  return (
    <div className="po-screen">
      <p>Updates stay with PortMaster on the handheld. Open PortMaster there to update a port.</p>
      {!listing && (
        <p>
          <button type="button" className="primary" onClick={() => void load()} disabled={busy}>
            Show the ports on this card
          </button>
        </p>
      )}
      {busy && <p className="small">Reading the card. Nothing is changed. <button type="button" className="outline" onClick={cancel}>Stop</button></p>}

      {listing && !busy && (
        <section aria-label="Ports">
          {!listing.folderFound && <p>There is no ports folder on this card.</p>}
          {listing.folderFound && listing.rows.length === 0 && <p>No ports were found.</p>}
          {listing.leftoverSaves > 0 && <p className="small">Saves of ports that are not on the card: {listing.leftoverSaves}</p>}
          {!listing.complete && <p className="callout" role="status">Some of this couldn&apos;t be read, so sizes may be incomplete.</p>}
          {listing.rows.length > 0 && (
            <table className="po-table">
              <thead>
                <tr>
                  <th scope="col" className="po-nowrap">Choose</th>
                  <th scope="col">Port</th>
                  <th scope="col" className="po-num">Size</th>
                  <th scope="col">State</th>
                </tr>
              </thead>
              <tbody>
                {listing.rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Choose ${r.name}`}
                        checked={!!picked[r.id]}
                        disabled={!r.canSetAside}
                        onChange={(e) => setPicked({ ...picked, [r.id]: e.target.checked })}
                      />
                    </td>
                    <td>
                      {r.name}
                      <div className="small">
                        {r.fileCount} {r.fileCount === 1 ? 'file' : 'files'}{r.hasScript ? '' : ', no script'}
                        {r.hasFolder ? '' : ', no folder'}
                      </div>
                    </td>
                    <td className="po-num">{r.hasFolder ? sizeText(r.bytes) : 'No folder'}</td>
                    <td>
                      <div>{r.status === 'unknown' && r.hasScript && r.hasFolder ? 'No port.json, so readiness is not known. Can be set aside.' : STATUS_TEXT[r.status]}</div>
                      {r.problems.map((p) => (
                        <div key={p} className="small">{PROBLEM_TEXT[p] ?? 'Check this port.'}</div>
                      ))}
                      {r.missingItems.length > 0 && <div className="small">Missing: {r.missingItems.join(', ')}</div>}
                      <div className="po-actions small">
                        <button type="button" className="outline" onClick={() => void showInstructions(r)}>Instructions</button>
                        <button type="button" className="outline" onClick={() => void backupOne(r)}>Back up</button>
                      </div>
                      {shown[r.id] !== undefined && <p className="po-text small">{shown[r.id] ?? ''}</p>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="po-actions">
            <button type="button" className="outline" onClick={() => void load()}>Show the list again</button>
            <button type="button" className="primary" onClick={() => void previewNow()} disabled={chosen.length === 0}>
              Preview set aside{chosen.length ? ` (${chosen.length})` : ''}
            </button>
          </p>
        </section>
      )}

      {preview && !busy && (
        <section aria-label="Preview">
          <p>
            Set aside {preview.names.join(', ')}: {preview.files} files, {sizeText(preview.bytes)}. Files are moved into the archive, not deleted. Undo is in History.
          </p>
          {preview.keptSaves.map((k) => (
            <p key={k.name} className="small">
              {k.name}: its {k.count} {k.count === 1 ? 'save stays' : 'saves stay'} on the card, so it goes on where you left off if you add it again.
            </p>
          ))}
          {preview.skipped.map((s) => (
            <p key={s} className="small">{s}</p>
          ))}
          <p>
            <button type="button" className="primary" onClick={() => void setAside()}>Set aside</button>
          </p>
        </section>
      )}
      {done && <p className="callout" role="status">{done}</p>}
      {message && <p className="callout" role="status">{message}</p>}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'ports',
  title: 'Ports',
  summary: 'Lists the ports on the card with their sizes and what is missing. Back up a port, or set it aside. Undo is in History.',
  group: 'Check and repair',
  Screen
}
