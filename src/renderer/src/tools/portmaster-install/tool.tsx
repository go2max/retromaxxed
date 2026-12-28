import { useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'
import { problemText } from '../index'
import './tool.css'
import type { ToolResult } from '../../../../core/tool-types'

interface FileRow {
  id: number
  name: string
  bytes: number
  state: 'ready' | 'refused'
  reason: string | null
  checked: 'matched' | 'not-given'
}

interface Preview {
  planId: string
  blocked: string | null
  folder: string
  rows: FileRow[]
  dotFiles: string[]
  freeBytes: number | null
  neededBytes: number
  signature: string
}

interface Chosen {
  planId: string
  files: { id: number; name: string; bytes: number }[]
  unreadable: string[]
}

function sizeText(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

function Screen({ run, cancel }: ToolScreenProps) {
  const [busy, setBusy] = useState(false)
  const [copying, setCopying] = useState(false)
  const [chosen, setChosen] = useState<Chosen | null>(null)
  const [checks, setChecks] = useState<Record<number, string>>({})
  const [preview, setPreview] = useState<Preview | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const call = async (action: string, args?: unknown): Promise<unknown | null> => {
    setBusy(true)
    setCopying(action === 'apply')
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
    return result.value
  }

  const choose = async () => {
    setMessage(null)
    setDone(null)
    setPreview(null)
    const value = (await call('choose')) as { status: string; reason?: string; planId?: string; files?: Chosen['files']; unreadable?: string[] } | null
    if (!value) return
    if (value.status === 'refused') return setMessage(value.reason ?? 'Nothing was chosen.')
    if (value.status !== 'chosen') return
    setChosen({ planId: value.planId!, files: value.files ?? [], unreadable: value.unreadable ?? [] })
    setChecks({})
  }

  const checkText = (): Record<string, string> => {
    const out: Record<string, string> = {}
    for (const [id, text] of Object.entries(checks)) if (text.trim() !== '') out[id] = text
    return out
  }

  const previewNow = async () => {
    if (!chosen) return
    setMessage(null)
    setDone(null)
    const value = (await call('preview', { planId: chosen.planId, checks: checkText() })) as (Preview & { status: string; reason?: string }) | null
    if (!value) return
    if (value.status === 'refused') return setMessage(value.reason ?? 'Nothing was previewed.')
    setPreview(value)
  }

  const copy = async () => {
    if (!chosen || !preview) return
    setMessage(null)
    const value = (await call('apply', { planId: chosen.planId, checks: checkText(), signature: preview.signature })) as
      | { status: string; reason?: string; message?: string; dotsFailed?: boolean; dotsCleared?: number }
      | null
    if (!value) return
    if (value.status === 'refused') return setMessage(value.reason ?? 'Nothing was copied.')
    const dots = value.dotsFailed ? ' Some Mac leftovers could not be removed. Open History to see what changed.' : ''
    setDone(`${value.message ?? ''}${dots}`)
    setPreview(null)
    setChosen(null)
  }

  const readyCount = preview?.rows.filter((r) => r.state === 'ready').length ?? 0

  return (
    <div className="pi-screen">
      {!busy && !chosen && !done && (
        <p>
          <button type="button" className="primary" onClick={() => void choose()}>
            Choose port zips
          </button>
        </p>
      )}
      {busy && (
        <p>
          <span className="muted small">
            {copying ? 'Copying to the card. Leave the card in. ' : 'Reading the zips. Nothing on the card is changed yet. '}
          </span>
          <button type="button" className="outline" onClick={cancel}>
            Stop
          </button>
        </p>
      )}

      {chosen && !busy && (
        <section className="pi-block" aria-label="Chosen zips">
          <p className="muted small">Put a published checksum next to a zip if you have one. It is optional.</p>
          <ul className="pi-list">
            {chosen.files.map((f) => (
              <li key={f.id}>
                <div>
                  {f.name} <span className="muted small">{sizeText(f.bytes)}</span>
                </div>
                <label className="small">
                  Published checksum (MD5 or SHA-256, optional)
                  <input
                    type="text"
                    value={checks[f.id] ?? ''}
                    onChange={(e) => setChecks({ ...checks, [f.id]: e.target.value })}
                    spellCheck={false}
                    autoComplete="off"
                  />
                </label>
              </li>
            ))}
          </ul>
          {chosen.unreadable.length > 0 && <p className="small">Not read: {chosen.unreadable.join(', ')}</p>}
          <p>
            <button type="button" className="outline" onClick={() => void previewNow()}>
              Preview
            </button>
          </p>
        </section>
      )}

      {preview && !busy && (
        <section className="pi-block" aria-label="Preview">
          {preview.blocked && <p className="callout" role="status">{preview.blocked}</p>}
          <p className="small">
            Copies into <span className="pi-path">{preview.folder}</span> on the card. Nothing else changes.
          </p>
          <ul className="pi-list">
            {preview.rows.map((r) => (
              <li key={r.id}>
                <div>
                  {r.name} <span className="muted small">{sizeText(r.bytes)}</span>
                </div>
                <div className="small">
                  {r.state === 'ready' ? (r.checked === 'matched' ? 'Ready. Checksum matched.' : 'Ready. No checksum given.') : r.reason}
                </div>
              </li>
            ))}
          </ul>
          {preview.dotFiles.length > 0 && (
            <p className="small">
              Mac leftovers next to these zips, which will be set aside (not deleted): {preview.dotFiles.join(', ')}
            </p>
          )}
          {!preview.blocked && (
            <p className="small muted">
              {readyCount} zip{readyCount === 1 ? '' : 's'} to copy, about {sizeText(preview.neededBytes)}.
            </p>
          )}
          <p>
            <button type="button" className="primary" onClick={() => void copy()} disabled={!!preview.blocked || readyCount === 0}>
              Copy {readyCount === 1 ? '1 zip' : `${readyCount} zips`}
            </button>
          </p>
        </section>
      )}

      {done && (
        <p className="callout" role="status">
          {done} You can undo this in History.
        </p>
      )}
      {message && (
        <p className="callout" role="status">
          {message}
        </p>
      )}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'portmaster-install',
  title: 'Add port zips to PortMaster',
  summary: 'Copies port zips you already have into the autoinstall folder, so PortMaster can install them without Wi-Fi. Checks the copies first and can be undone.',
  group: 'Check and repair',
  Screen
}
