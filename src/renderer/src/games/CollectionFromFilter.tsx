import { useId, useState } from 'react'

/*
 * "Make a collection from these games" on a filtered list (issue #168). Uses the Collections tool's save action with
 * the picked games' card paths. That tool checks the names and the paths again, and holds the card's busy flag.
 */

const TOOL = 'collections'
export const COLLECTION_LIMIT = 5000

interface SaveReply {
  ok: boolean
  value?: { status: string; reason?: string; name?: string; items?: unknown }
}

export function CollectionFromFilter({ driveId, ids }: { driveId: string; ids: string[] }) {
  const [name, setName] = useState('Filtered games')
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const id = useId()

  if (ids.length === 0) return null
  if (ids.length > COLLECTION_LIMIT) {
    return (
      <p className="muted small gf-collection">
        A collection holds up to {COLLECTION_LIMIT.toLocaleString()} games. Filter further to make one.
      </p>
    )
  }

  const make = async () => {
    setBusy(true)
    setMessage(null)
    try {
      const reply = (await window.studio.runTool(driveId, TOOL, 'save', { name, tagId: null, ids, version: null })) as SaveReply
      const v = reply.value
      if (!reply.ok || !v) setMessage("Couldn't make the collection. Your card wasn't changed.")
      else if (v.status === 'done') setMessage(`Made the collection “${name}” with ${ids.length.toLocaleString()} games.`)
      else if (v.status === 'refused') setMessage(v.reason ?? "Couldn't make the collection.")
      else setMessage("The card changed while this was made. Nothing was saved. Try again.")
    } catch {
      setMessage("Couldn't make the collection. Your card wasn't changed.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="gf-collection"
      onSubmit={(event) => {
        event.preventDefault()
        void make()
      }}
    >
      <div className="gf-inline">
        <div className="gf-field">
          <label htmlFor={id}>Collection name</label>
          <input id={id} type="text" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
        </div>
        <button type="submit" className="outline" disabled={busy || name.trim() === ''}>
          Make a collection from these {ids.length.toLocaleString()} games
        </button>
      </div>
      {message && (
        <p className="small" role="status">
          {message}
        </p>
      )}
    </form>
  )
}
