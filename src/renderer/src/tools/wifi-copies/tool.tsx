import { useEffect, useState } from 'react'
import type { ToolResult } from '../../../../core/tool-types'
import type { ToolScreen, ToolScreenProps } from '../index'
import '../handheld-wifi-saves/handheld-wifi-saves.css'

/** What "list" returns. Names are the handheld's own, shown as plain text. */
interface CopyLine {
  id: string
  title: string
  seen: string
  bytes: number
}
interface ListValue {
  status: 'ok' | 'none' | 'damaged'
  message: string
  copies: CopyLine[]
}

type Run = (action: string, args?: unknown) => Promise<ToolResult>

/**
 * Copies made over Wi-Fi, with a Save a copy button for each. Works with no card in: the start page uses it too, and shows
 * nothing there while there are no copies (hideWhenEmpty). A damaged list or a failed read is always said.
 */
export function WifiCopies({ run, hideWhenEmpty = false }: { run: Run; hideWhenEmpty?: boolean }) {
  const [list, setList] = useState<ListValue | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function read() {
    const result = await run('list')
    if (result.ok) setList(result.value as ListValue)
    else setMessage(('message' in result && result.message) || "Couldn't read the copies on this computer. Nothing was changed.")
  }

  useEffect(() => {
    void read()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function saveOut(id: string) {
    setBusy(true)
    setMessage(null)
    const result = await run('saveOut', { id })
    setBusy(false)
    if (!result.ok) {
      setMessage('That did not work. Nothing was saved.')
      return
    }
    const value = result.value as { status: string; message: string }
    setMessage(value.status === 'cancelled' ? null : value.message)
  }

  if (hideWhenEmpty && message === null && (list === null || list.status === 'none')) return null

  return (
    <section className="wifi-copies section" aria-label="Copies made over Wi-Fi">
      <h3>Copies made over Wi-Fi</h3>
      <p className="muted small">Saves copied from a handheld over Wi-Fi. Each save below is a file on this computer. Saving one out makes a new file: nothing is written over an existing file.</p>
      {list?.status === 'damaged' && <p role="status" className="callout">{list.message}</p>}
      {list?.status === 'none' && <p className="muted small">No copies made over Wi-Fi yet.</p>}
      {list?.status === 'ok' && (
        <ul className="wifi-list" aria-label="Copies over Wi-Fi">
          {list.copies.map((copy) => (
            <li key={copy.id} className="wifi-copy-row">
              <span>
                {copy.title}
                <span className="muted small block">
                  {new Date(copy.seen).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })} · {copy.bytes} bytes
                </span>
              </span>
              <button type="button" className="outline" disabled={busy} onClick={() => void saveOut(copy.id)}>
                Save a copy to this computer
              </button>
            </li>
          ))}
        </ul>
      )}
      {message && (
        <p role="status" className="callout">
          {message}
        </p>
      )}
    </section>
  )
}

function WifiCopiesScreen({ run }: ToolScreenProps) {
  return (
    <div className="wifi-saves">
      <WifiCopies run={run} />
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'wifi-copies',
  title: 'Copies over Wi-Fi',
  summary: 'Lists the saves copied from a handheld over Wi-Fi, and saves one out as a new file.',
  group: 'Handheld',
  Screen: WifiCopiesScreen
}
