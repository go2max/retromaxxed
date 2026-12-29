import { useEffect, useId, useState } from 'react'
import type { FilterSpec } from '../../../core/game-filter'
import type { SavedFilter } from '../../../core/saved-filters'

/*
 * Saved filters (issue #168): kept on this computer. Choose one to use it again, rename it, or delete it after a
 * confirm. Names are shown as text only; the window never sees where the file is.
 */

const TOOL = 'saved-filters'

interface Reply {
  ok: boolean
  value?: { ok: boolean; list?: SavedFilter[]; setAside?: boolean; reason?: string }
  reason?: string
}

function outcomeOf(reply: Reply | undefined): { ok: true; list: SavedFilter[]; setAside: boolean } | { ok: false; reason: string } {
  const v = reply?.value
  if (!reply?.ok || !v) return { ok: false, reason: "Couldn't use saved filters right now." }
  if (!v.ok) return { ok: false, reason: v.reason ?? "Couldn't save that." }
  return { ok: true, list: v.list ?? [], setAside: v.setAside === true }
}

export function SavedFilters({ driveId, spec, onChoose }: { driveId: string; spec: FilterSpec; onChoose: (spec: FilterSpec) => void }) {
  const [list, setList] = useState<SavedFilter[] | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renameText, setRenameText] = useState('')
  const [deleting, setDeleting] = useState<string | null>(null)
  const nameId = useId()
  const renameId = useId()

  const apply = (reply: Reply | undefined) => {
    const out = outcomeOf(reply)
    if (!out.ok) {
      setNotice(out.reason)
      return false
    }
    setList(out.list)
    setNotice(out.setAside ? "The saved filters file couldn't be read, so it was set aside and the list starts empty." : null)
    return true
  }

  useEffect(() => {
    let live = true
    window.studio.runTool(driveId, TOOL, 'list', {}).then((reply) => {
      if (live) apply(reply as Reply)
    })
    return () => {
      live = false
    }
    // Loaded once per card. Changes below update the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driveId])

  const save = async () => {
    const trimmed = name.trim()
    if (!trimmed) {
      setNotice('Type a name for these filters.')
      return
    }
    const ok = apply((await window.studio.runTool(driveId, TOOL, 'save', { name: trimmed, spec })) as Reply)
    if (ok) setName('')
  }

  const rename = async (id: string) => {
    const ok = apply((await window.studio.runTool(driveId, TOOL, 'rename', { id, name: renameText })) as Reply)
    if (ok) setRenaming(null)
  }

  const remove = async (id: string) => {
    if (apply((await window.studio.runTool(driveId, TOOL, 'remove', { id })) as Reply)) setDeleting(null)
  }

  return (
    <section className="gf-saved" aria-labelledby={`${nameId}-title`}>
      <h3 id={`${nameId}-title`} className="gf-group-title">
        Saved filters
      </h3>
      {notice && (
        <p className="gf-problem" role="status">
          {notice}
        </p>
      )}
      {list === null ? (
        <p className="muted small">Loading saved filters…</p>
      ) : list.length === 0 ? (
        <p className="muted small">None yet. Set some filters, then save them here under a name.</p>
      ) : (
        <ul className="gf-saved-list">
          {list.map((f) => (
            <li key={f.id}>
              {renaming === f.id ? (
                <form
                  className="gf-inline"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void rename(f.id)
                  }}
                >
                  <label htmlFor={`${renameId}-${f.id}`} className="sr-only">
                    New name for {f.name}
                  </label>
                  <input id={`${renameId}-${f.id}`} type="text" value={renameText} maxLength={40} onChange={(e) => setRenameText(e.target.value)} />
                  <button type="submit" className="outline">
                    Save name
                  </button>
                  <button type="button" className="link" onClick={() => setRenaming(null)}>
                    Cancel
                  </button>
                </form>
              ) : deleting === f.id ? (
                <div className="gf-inline" role="group" aria-label={`Delete ${f.name}`}>
                  <span>Delete “{f.name}”?</span>
                  <button type="button" className="outline danger" onClick={() => void remove(f.id)}>
                    Delete
                  </button>
                  <button type="button" className="link" onClick={() => setDeleting(null)}>
                    Keep it
                  </button>
                </div>
              ) : (
                <div className="gf-inline">
                  <button type="button" className="gf-use" onClick={() => onChoose(f.spec)} aria-label={`Use the filter ${f.name}`}>
                    {f.name}
                  </button>
                  <button
                    type="button"
                    className="link small"
                    onClick={() => {
                      setRenaming(f.id)
                      setRenameText(f.name)
                    }}
                    aria-label={`Rename ${f.name}`}
                  >
                    Rename
                  </button>
                  <button type="button" className="link small" onClick={() => setDeleting(f.id)} aria-label={`Delete ${f.name}`}>
                    Delete
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <form
        className="gf-inline"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <div className="gf-field">
          <label htmlFor={nameId}>Name for these filters</label>
          <input id={nameId} type="text" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
        </div>
        <button type="submit" className="outline">
          Save these filters
        </button>
      </form>
    </section>
  )
}
