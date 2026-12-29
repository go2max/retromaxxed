import { useEffect, useState } from 'react'
import type { FileListStatus } from '../../core/write-gate'
import { WHAT_IS_THIS_TEXT } from '../../core/write-gate'
import './card-notice.css'

/** The card's file-list status for one card, read once when the page opens or the card changes. Null while unknown. */
export function useFileListStatus(driveId: string | null): FileListStatus | null {
  const [status, setStatus] = useState<FileListStatus | null>(null)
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
  }, [driveId])
  return status
}

/** Shows that a card can't be written because of its file list. Calm: plain words, one button to a backup, a "What is this?" line. */
export function CardFileListNotice({ status }: { status: FileListStatus }) {
  const [more, setMore] = useState(false)
  if (!status.blocked || !status.sentence) return null
  return (
    <section className="card-notice" aria-label="This card's file list">
      <p className="card-notice-sentence">{status.sentence}</p>
      {status.detail && <p className="muted small">{status.detail}</p>}
      <p className="card-notice-actions">
        <button type="button" className="outline" onClick={() => window.dispatchEvent(new CustomEvent('studio:show-backup'))}>
          Back up this card
        </button>
        <button type="button" className="link" aria-expanded={more} onClick={() => setMore((v) => !v)}>
          What is this?
        </button>
      </p>
      {more && <p className="muted small card-notice-more">{WHAT_IS_THIS_TEXT}</p>}
    </section>
  )
}
