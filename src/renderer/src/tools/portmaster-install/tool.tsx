import { useEffect, useState } from 'react'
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

interface CardInfo {
  status: 'checked' | 'unknown'
  reason?: string
  partitions: { name: string; state: string; found: boolean; versions: (string | null)[]; menuFound: boolean; summary: string; next: string | null }[]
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
  // What the card holds for PortMaster, read once when the screen opens. Read only: nothing is changed by looking.
  const [cardInfo, setCardInfo] = useState<CardInfo | null>(null)
  useEffect(() => {
    let live = true
    void run('cardStatus').then((result) => {
      if (live && result.ok) setCardInfo(result.value as CardInfo)
    })
    return () => {
      live = false
    }
    // Once per card: the screen is keyed to the card.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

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
      <section className="section" aria-label="PortMaster on this card">
        <h3 className="sub">PortMaster on this card</h3>
        {cardInfo === null && <p className="muted small">Reading the card…</p>}
        {cardInfo?.status === 'unknown' && <p className="muted small">{cardInfo.reason}</p>}
        {cardInfo?.status === 'checked' &&
          cardInfo.partitions.map((part) => (
            <div key={part.name} className="pi-card-part">
              <p>
                <span className="row-name">{part.name}</span>:{' '}
                {part.found ? `found${part.versions.some((v) => v) ? `, version ${part.versions.filter(Boolean).join(', ')}` : ', version unknown'}` : 'not found'}
              </p>
              <p className="muted small">{part.summary}</p>
              {part.next && (
                <p className="small">
                  Next step: {part.next} <span className="muted">From this card. Nothing is changed until you say so.</span>
                </p>
              )}
            </div>
          ))}
      </section>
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
      <FullInstall run={run} cancel={cancel} />
    </div>
  )
}

interface FullRead {
  planId: string
  fileName: string
  fileBytes: number
  checks: { md5: string; cksum: string }
  version: string | null
  runtimeCount: number
  runtimeBytes: number
  pmCount: number
  pmBytes: number
  releasesPage: string
}

interface FullPreview {
  planId: string
  blocked: string | null
  cardVersion: string | null
  fileVersion: string | null
  menuNote: string
  setAside: { path: string; bytes: number }[]
  setAsideCount: number
  setAsideBytes: number
  notInNew: string[]
  notInNewCount: number
  adds: { path: string; bytes: number }[]
  addCount: number
  addBytes: number
  kept: string[]
  keptCount: number
  freeBytes: number | null
  neededBytes: number
  signature: string
}

function FullInstall({ run, cancel }: Pick<ToolScreenProps, 'run' | 'cancel'>) {
  const [busy, setBusy] = useState(false)
  const [copying, setCopying] = useState(false)
  const [read, setRead] = useState<FullRead | null>(null)
  const [preview, setPreview] = useState<FullPreview | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  // The official installer, if it is in Downloads. Found by name and size only; nothing is read until "Use it".
  const [downloaded, setDownloaded] = useState<{ name: string; bytes: number } | null>(null)
  useEffect(() => {
    let live = true
    void run('fullFindDownloaded').then((result) => {
      const value = result.ok ? (result.value as { status: string; name?: string; bytes?: number }) : null
      if (live && value?.status === 'found' && value.name && typeof value.bytes === 'number') setDownloaded({ name: value.name, bytes: value.bytes })
    })
    return () => {
      live = false
    }
    // Looked at once when the screen opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const call = async (action: string, args?: unknown): Promise<Record<string, unknown> | null> => {
    setBusy(true)
    setCopying(action === 'fullApply')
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

  const choose = async () => {
    setMessage(null)
    setDone(null)
    setPreview(null)
    const value = await call('fullChoose')
    if (!value) return
    if (value.status === 'refused') return setMessage(String(value.reason ?? 'Nothing was read.'))
    if (value.status !== 'chosen') return
    setRead(value as unknown as FullRead)
  }

  const useDownloaded = async () => {
    setMessage(null)
    setDone(null)
    setPreview(null)
    const value = await call('fullUseDownloaded')
    if (!value) return
    if (value.status === 'refused') return setMessage(String(value.reason ?? 'Nothing was read.'))
    if (value.status !== 'chosen') return
    setRead(value as unknown as FullRead)
  }

  const previewNow = async () => {
    if (!read) return
    setMessage(null)
    const value = await call('fullPreview', { planId: read.planId })
    if (!value) return
    if (value.status === 'refused') return setMessage(String(value.reason ?? 'Nothing was previewed.'))
    setPreview(value as unknown as FullPreview)
  }

  const install = async () => {
    if (!read || !preview) return
    setMessage(null)
    const value = await call('fullApply', { planId: read.planId, signature: preview.signature })
    if (!value) return
    if (value.status === 'refused') return setMessage(String(value.reason ?? 'Nothing was changed.'))
    if (value.status === 'done') {
      const missing = Array.isArray(value.missing) ? value.missing.length : 0
      setDone(
        missing === 0
          ? `PortMaster ${String(value.cardVersion ?? '')} is on the card. Open History to undo it. Undo the newer change first, then the older one.`
          : 'Some new files are not where they should be. Open History before you eject.'
      )
      setRead(null)
      setPreview(null)
      return
    }
    setMessage(String(value.message ?? 'Nothing was changed. The old PortMaster is back in place.'))
    setRead(null)
    setPreview(null)
  }

  return (
    <section className="pi-block" aria-label="Full offline PortMaster" style={{ marginTop: '2.5rem' }}>
      <h3>Full offline PortMaster</h3>
      {downloaded !== null && !read && !done && (
        <p className="small">
          The official installer is in Downloads: {downloaded.name} ({sizeText(downloaded.bytes)}). Next step: use it to add PortMaster
          without Wi-Fi. <span className="muted">Nothing is installed until you say yes after the preview.</span>{' '}
          <button type="button" className="outline" disabled={busy} onClick={() => void useDownloaded()}>
            Use the file in Downloads
          </button>
        </p>
      )}
      <p className="small">
        Use this when PortMaster says there is no network connection and quits. Download <span className="pi-path">Install.Full.PortMaster.sh</span> yourself from the
        PortMaster releases page, then choose it here. This app never downloads it and never runs it. The releases page is{' '}
        <span className="pi-path">https://github.com/PortsMaster/PortMaster-New/releases</span>.
      </p>
      {!busy && !read && !done && (
        <p>
          <button type="button" className="outline" onClick={() => void choose()}>
            Choose the downloaded file
          </button>
        </p>
      )}
      {busy && (
        <p>
          <span className="muted small">
            {copying ? 'Writing to the card. Leave the card in. Stopping now puts the old PortMaster back. ' : 'Reading the file. Nothing on the card is changed yet. '}
          </span>
          <button type="button" className="outline" onClick={cancel}>
            Stop
          </button>
        </p>
      )}
      {read && !busy && !preview && (
        <div className="fi-read">
          <p className="small" style={{ marginBottom: '1rem' }}>
            {read.fileName} · {sizeText(read.fileBytes)} · file says version {read.version ?? 'not known'}. Checksums:{' '}
            {read.checks.md5 === 'matched' ? 'MD5 matched' : read.checks.md5 === 'not-given' ? 'no MD5 in the file' : 'MD5 mismatch'}.
          </p>
          <p>
            <button type="button" className="outline" onClick={() => void previewNow()}>
              Preview
            </button>
          </p>
        </div>
      )}
      {preview && !busy && (
        <div className="fi-preview">
          {preview.blocked && <p className="callout" role="status">{preview.blocked}</p>}
          <p className="small">
            Card now: version {preview.cardVersion ?? 'not known'}. File: version {preview.fileVersion ?? 'not known'}. {preview.menuNote}
          </p>
          <p className="small">
            Set aside (not deleted, undo puts them back): {preview.setAsideCount} files, about {sizeText(preview.setAsideBytes)}.
          </p>
          <ul className="pi-list">
            {preview.setAside.slice(0, 12).map((f) => (
              <li key={f.path} className="small">
                {f.path}
              </li>
            ))}
          </ul>
          {preview.notInNewCount > 0 && (
            <p className="small">
              Not in the new zips, so they are set aside and not put back (undo brings them back): {preview.notInNewCount}.
              {preview.notInNew.length > 0 ? ` ${preview.notInNew.join(', ')}` : ''}
            </p>
          )}
          <p className="small">
            Added: {preview.addCount} files, about {sizeText(preview.addBytes)}. The card needs that much free. It has{' '}
            {preview.freeBytes === null ? 'an unknown amount' : sizeText(preview.freeBytes)} free.
          </p>
          <p className="small">
            Kept where they are: {preview.keptCount} file{preview.keptCount === 1 ? '' : 's'} in autoinstall (waiting port zips).
          </p>
          <p className="small muted">
            Copying about 700 MB takes several minutes. Leave the card in and the computer awake.
          </p>
          <p>
            <button type="button" className="primary" onClick={() => void install()} disabled={!!preview.blocked}>
              Install full PortMaster
            </button>
          </p>
        </div>
      )}
      {done && (
        <p className="callout" role="status">
          {done}
        </p>
      )}
      {message && (
        <p className="callout" role="status">
          {message}
        </p>
      )}
    </section>
  )
}

export const tool: ToolScreen = {
  id: 'portmaster-install',
  title: 'Add port zips to PortMaster',
  summary: 'Copies port zips you already have into the autoinstall folder, so PortMaster can install them without Wi-Fi. Checks the copies first and can be undone.',
  group: 'Check and repair',
  Screen
}
