import { useEffect, useState } from 'react'
import type { FileListStatus, RepairReply } from '../../core/write-gate'
import { WHAT_IS_THIS_TEXT } from '../../core/write-gate'
import './card-notice.css'

/** Sent when a card's file-list result changed (after a repair or a made-new format), so pages read it again. */
export const FILE_LIST_CHANGED = 'studio:card-file-list-changed'

/** The card's file-list status for one card, read when the page opens, the card changes, or the result changes. */
export function useFileListStatus(driveId: string | null): FileListStatus | null {
  const [status, setStatus] = useState<FileListStatus | null>(null)
  const [version, setVersion] = useState(0)
  useEffect(() => {
    const again = () => setVersion((v) => v + 1)
    window.addEventListener(FILE_LIST_CHANGED, again)
    return () => window.removeEventListener(FILE_LIST_CHANGED, again)
  }, [])
  useEffect(() => {
    let live = true
    setStatus(null)
    if (driveId) {
      void window.studio.cardFileList(driveId).then((next) => {
        if (live) setStatus(next)
      })
    }
    return () => {
      live = false
    }
  }, [driveId, version])
  return status
}

const when = (iso: string | null): string => (iso ? new Date(iso).toLocaleString('en-GB') : 'an earlier time')

/** Shows that a card can't be written because of its file list. Plain words, the date of the result, and two buttons. */
export function CardFileListNotice({ status, driveId }: { status: FileListStatus; driveId: string }) {
  const [more, setMore] = useState(false)
  const [reply, setReply] = useState<RepairReply | null>(null)
  const [busy, setBusy] = useState(false)
  if (!status.blocked || !status.sentence) return null
  async function repaired(): Promise<void> {
    setBusy(true)
    const next = await window.studio.cardRepaired(driveId).catch(() => null)
    setBusy(false)
    setReply(next)
    if (next?.kind === 'free') window.dispatchEvent(new CustomEvent(FILE_LIST_CHANGED))
  }
  return (
    <section className="card-notice" aria-label="This card's file list">
      <p className="card-notice-sentence">{status.sentence}</p>
      {status.detail && <p className="muted small">{status.detail}</p>}
      <p className="muted small">The result is from {when(status.checkedOn)}.</p>
      <p className="card-notice-actions">
        <button type="button" className="outline" onClick={() => window.dispatchEvent(new CustomEvent('studio:show-backup'))}>
          Back up this card
        </button>
        <button type="button" className="outline" disabled={busy} onClick={() => void repaired()}>
          I repaired this card
        </button>
        <button type="button" className="link" aria-expanded={more} onClick={() => setMore((v) => !v)}>
          What is this?
        </button>
      </p>
      {reply && <p className="small card-notice-reply" role="status">{reply.text}</p>}
      {more && <p className="muted small card-notice-more">{WHAT_IS_THIS_TEXT}</p>}
    </section>
  )
}
