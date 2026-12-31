import { useCallback, useEffect, useRef, useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'
import { problemText } from '../index'
import './tool.css'
import type { ToolResult } from '../../../../core/tool-types'
import { formatSize } from '../../format'
import { communityPageShown } from '../../../../core/community-tools'
import rawList from '../../../../../data/community-tools.json'

/** What the main process sends for one entry. Names and words only: no card or computer paths. */
interface Entry {
  id: string
  name: string
  what: string
  author: string
  licence: string
  source: string
  version: string
  bytes: number
  systems: string[]
  files: string[]
  changes: string
  removal: string
  checks: { by: string; when: string; what: string }[]
  realHandheld: string
  state: 'not-installed' | 'installed' | 'missing' | 'changed' | 'other-file' | 'unreadable'
  installedVersion: string | null
  newerListed: boolean
  why: string
}

type View = { kind: 'text'; text: string } | { kind: 'zip'; entries: { name: string; bytes: number; text: string | null }[] } | { kind: 'none'; reason: string }

interface Preview {
  planId: string
  mode: 'install' | 'update'
  tool: Entry
  systemNote: string | null
  fileBytes: number
  view: View
  signature: string
}

interface ListResult {
  status: 'ok' | 'list-broken' | 'blocked'
  tools: Entry[]
  problems?: string[]
  message?: string
}

const STATE_WORDS: Record<Entry['state'], string> = {
  'not-installed': 'Not on this card.',
  installed: 'Added by this app.',
  missing: 'Added by this app, but no longer on the card.',
  changed: 'Added by this app, but the file on the card has changed. It is left alone.',
  'other-file': 'A file with this name is already on the card. This app did not add it, so it is left alone.',
  unreadable: "The card's state can't be read."
}

function ToolCard({ entry, run, changed }: { entry: Entry; changed: () => void } & Pick<ToolScreenProps, 'run'>) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [acceptSystem, setAcceptSystem] = useState(false)
  const [done, setDone] = useState(false)

  const call = async (action: string, args: unknown): Promise<Record<string, unknown> | null> => {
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

  const check = async () => {
    setMessage(null)
    setDone(false)
    setAcceptSystem(false)
    const value = await call('check', { id: entry.id })
    if (!value) return
    if (value.status === 'refused') return setMessage(String(value.reason ?? 'Nothing was checked.'))
    setPreview(value as unknown as Preview)
  }

  const copy = async () => {
    if (!preview) return
    setMessage(null)
    const value = await call('install', { planId: preview.planId, signature: preview.signature, acceptSystem })
    if (!value) return
    if (value.status === 'refused') return setMessage(String(value.reason ?? 'Nothing was copied.'))
    if (value.status === 'done') setDone(true)
    setMessage(String(value.message ?? ''))
    setPreview(null)
    changed()
  }

  const remove = async () => {
    setMessage(null)
    const value = await call('remove', { id: entry.id })
    if (!value) return
    if (value.status === 'refused') return setMessage(String(value.reason ?? 'Nothing was removed.'))
    setMessage(String(value.message ?? ''))
    changed()
  }

  const canCheck = entry.state === 'not-installed' || entry.state === 'missing' || (entry.state === 'installed' && entry.newerListed)
  const canRemove = entry.state === 'installed' || entry.state === 'missing'
  const needsAccept = preview?.systemNote != null

  return (
    <section className="ct-tool" aria-label={entry.name}>
      <h3 className="sub">{entry.name}</h3>
      <p>{entry.what}</p>
      <dl className="ct-facts small">
        <dt>Version</dt>
        <dd>{entry.version}</dd>
        <dt>Author</dt>
        <dd>{entry.author}</dd>
        <dt>Licence</dt>
        <dd>{entry.licence}</dd>
        <dt>Source</dt>
        <dd className="ct-source">{entry.source}</dd>
        <dt>Size</dt>
        <dd>{formatSize(entry.bytes)}</dd>
        <dt>Systems</dt>
        <dd>{entry.systems.join(', ')}</dd>
        <dt>What it changes</dt>
        <dd>{entry.changes}</dd>
        <dt>How to remove it</dt>
        <dd>{entry.removal}</dd>
        <dt>On a handheld</dt>
        <dd>{entry.realHandheld === 'not-tried' ? 'Not tried by us on a handheld yet.' : entry.realHandheld}</dd>
      </dl>
      <p className="small">{entry.why}</p>
      <p className="small muted">{STATE_WORDS[entry.state]}</p>

      {message && (
        <p className="callout" role="status">
          {message}
        </p>
      )}
      {done && <p className="small">The tool is on the card. Its own steps run on the handheld.</p>}

      {!preview && canCheck && (
        <button type="button" className="primary" onClick={() => void check()} disabled={busy}>
          {busy ? 'Checking…' : entry.state === 'installed' ? 'Check for a newer version' : 'Check the download'}
        </button>
      )}
      {!preview && canRemove && (
        <button type="button" className="outline" onClick={() => void remove()} disabled={busy}>
          Remove it
        </button>
      )}

      {preview && (
        <div className="ct-preview" aria-label="Preview">
          <p className="small">
            The file was downloaded: {formatSize(preview.fileBytes)}. Its size and checksum match the list.
          </p>
          {preview.systemNote && (
            <div className="callout" role="alert">
              <p className="small">{preview.systemNote}</p>
              <label className="small">
                <input type="checkbox" checked={acceptSystem} onChange={(e) => setAcceptSystem(e.target.checked)} /> I know this card runs one of these systems.
              </label>
            </div>
          )}
          <p className="small">
            Copies to the tools folder of the games card as <span className="ct-path">{entry.files[0]}</span>. History can undo it.
          </p>
          <h4 className="sub">The full file, before you copy it</h4>
          {preview.view.kind === 'text' && <pre className="ct-text" tabIndex={0} aria-label="File text">{preview.view.text}</pre>}
          {preview.view.kind === 'zip' && (
            <div className="ct-zip">
              <p className="small">This is a zip. Its files are listed below. Text files are shown in full.</p>
              <ul className="ct-list">
                {preview.view.entries.map((e) => (
                  <li key={e.name}>
                    <span className="ct-path">{e.name}</span> <span className="muted small">{formatSize(e.bytes)}</span>
                    {e.text !== null ? (
                      <pre className="ct-text" tabIndex={0} aria-label={`Text of ${e.name}`}>{e.text}</pre>
                    ) : (
                      <p className="small muted">Not text. Not shown.</p>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {preview.view.kind === 'none' && <p className="small">{preview.view.reason}</p>}
          <div className="ct-actions">
            <button type="button" className="primary" onClick={() => void copy()} disabled={busy || (needsAccept && !acceptSystem)}>
              Yes, copy it to the card
            </button>
            <button type="button" className="outline" onClick={() => setPreview(null)} disabled={busy}>
              Not now
            </button>
          </div>
        </div>
      )}
    </section>
  )
}

function Screen({ run }: ToolScreenProps) {
  const [list, setList] = useState<ListResult | null>(null)
  // Reads the list again: after a copy, an Undo or a removal, each entry's state must match the card.
  const reload = useCallback(() => {
    void run('list').then((result) => {
      if (result.ok) setList(result.value as ListResult)
      else setList({ status: 'blocked', tools: [], message: problemText({ ok: false, reason: result.reason }) })
    })
    // The run function is the same for the life of the screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    reload()
  }, [reload])
  // The screen stays open while another tab is shown, so an Undo in History is not seen here. Read again when shown.
  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const node = rootRef.current
    if (!node || typeof IntersectionObserver === 'undefined') return
    const watch = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) reload()
    })
    watch.observe(node)
    return () => watch.disconnect()
  }, [reload])

  if (list === null) return <div ref={rootRef}><p className="muted small">Reading the list…</p></div>
  if (list.status === 'list-broken') {
    return (
      <div className="ct-screen" ref={rootRef}>
        <p className="callout" role="alert">The list of tools can't be read, so none are shown. Nothing can be copied.</p>
        <ul className="ct-list small">
          {(list.problems ?? []).map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      </div>
    )
  }
  if (list.status === 'blocked') return <p className="callout" role="status" ref={rootRef}>{list.message}</p>
  if (list.tools.length === 0) {
    return (
      <div className="ct-screen" ref={rootRef}>
        <p>No tools are on the list yet.</p>
        <p className="small muted">A tool is added only after someone has checked it, through a reviewed change. Nothing is shown here until then.</p>
      </div>
    )
  }
  return (
    <div className="ct-screen" ref={rootRef}>
      {list.tools.map((entry) => (
        <ToolCard key={entry.id} entry={entry} run={run} changed={reload} />
      ))}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'community-tools',
  title: 'Community tools',
  summary: 'A short list of tools we have checked ourselves. Read the full file first, then copy it to the card. Undo and removal are in History.',
  group: 'Handheld',
  shown: () => communityPageShown(rawList),
  Screen
}
