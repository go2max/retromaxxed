import { useEffect, useRef, useState } from 'react'
import type { ArtImage, Game } from '../../core/types'
import type { PickedPicture, PictureChangePreview, ArtPictureOutcome } from '../../core/picture-change'

/*
 * Change one game's picture: choose a file, see the old and new pictures side by side, then save or cancel.
 * The file itself is chosen and read by the main process. This screen only holds a token and sizes.
 * Undo is in History, where the change is listed as one step that also restores the game list.
 */

type Preview = Extract<PictureChangePreview, { ok: true }>

type Stage =
  | { kind: 'idle' }
  | { kind: 'working' }
  | { kind: 'problem'; text: string }
  | { kind: 'preview'; token: string; picked: { from: { width: number; height: number }; to: { width: number; height: number } }; data: Preview }
  | { kind: 'saving'; token: string; data: Preview }
  | { kind: 'done'; text: string }

function urlFor(image: ArtImage | null): string | null {
  return image ? URL.createObjectURL(new Blob([image.data as BlobPart], { type: image.type })) : null
}

function sizeText(width: number, height: number, bytes: number): string {
  const kb = Math.max(1, Math.round(bytes / 1024))
  return `${width} × ${height} px, ${kb.toLocaleString()} KB`
}

function nowText(data: Preview, oldUrl: string | null): string {
  if (!data.preview.listed) return 'No picture yet'
  if (data.preview.oldMissing) return 'The file is missing from the card'
  if (!oldUrl) return "This picture can't be shown"
  return ''
}

/** Opens a picture from the computer and previews it against the game's current one. */
export function PictureChange({
  driveId,
  game,
  onChanged,
  quiet
}: {
  driveId: string
  game: Game
  onChanged: (message: string) => void
  /** Rows that already have a picture: the link shows on hover or keyboard focus only. */
  quiet: boolean
}) {
  const [stage, setStage] = useState<Stage>({ kind: 'idle' })
  const [urls, setUrls] = useState<{ old: string | null; next: string | null }>({ old: null, next: null })
  const previewRef = useRef<Preview | null>(null)
  const token = stage.kind === 'preview' || stage.kind === 'saving' ? stage.token : null

  // Blob addresses are made for one preview and released when it ends or the row goes away.
  useEffect(() => {
    const data = previewRef.current
    if (token === null || data === null) return
    const old = urlFor(data.oldImage)
    const next = urlFor(data.newImage)
    setUrls({ old, next })
    return () => {
      if (old) URL.revokeObjectURL(old)
      if (next) URL.revokeObjectURL(next)
      setUrls({ old: null, next: null })
    }
  }, [token])
  const { old: oldUrl, next: newUrl } = urls

  async function choose() {
    setStage({ kind: 'working' })
    const picked: PickedPicture | null = await window.studio.pickArtPicture(driveId, game.id).catch(() => ({ problem: 'The picture could not be opened.' }))
    if (picked === null) {
      setStage({ kind: 'idle' })
      return
    }
    if ('problem' in picked) {
      setStage({ kind: 'problem', text: picked.problem })
      return
    }
    const preview = await window.studio.artPicturePreview(driveId, game.id, picked.token).catch(() => null)
    if (!preview) {
      setStage({ kind: 'problem', text: "The change couldn't be previewed. Nothing was changed." })
      return
    }
    if (!preview.ok) {
      setStage({ kind: 'problem', text: preview.reason })
      return
    }
    previewRef.current = preview
    setStage({ kind: 'preview', token: picked.token, picked, data: preview })
  }

  async function save(token: string, data: Preview) {
    setStage({ kind: 'saving', token, data })
    const outcome: ArtPictureOutcome | null = await window.studio.artPictureApply(driveId, game.id, data.version, token).catch(() => null)
    if (outcome?.status === 'done') {
      const text = `Saved: ${game.title} has a new picture. Undo it in History.`
      setStage({ kind: 'done', text })
      onChanged(text)
    } else if (outcome?.status === 'partly') {
      const text = `${outcome.reason} The change is in History.`
      setStage({ kind: 'done', text })
      onChanged(text)
    } else if (outcome?.status === 'changed') {
      setStage({ kind: 'problem', text: 'The game list changed after the preview. Nothing was written. Choose the picture again.' })
    } else {
      setStage({ kind: 'problem', text: outcome?.status === 'failed' ? outcome.reason : 'The change could not be saved. Nothing was written.' })
    }
  }

  if (stage.kind === 'idle') {
    return (
      <div className={quiet ? 'art-change art-change-quiet' : 'art-change'}>
        <button type="button" className="link" onClick={() => void choose()}>
          Change picture…
        </button>
      </div>
    )
  }

  if (stage.kind === 'working') {
    return (
      <div className="art-change">
        <p className="muted small">Waiting for the picture…</p>
      </div>
    )
  }

  if (stage.kind === 'problem' || stage.kind === 'done') {
    return (
      <div className="art-change">
        <p className={stage.kind === 'problem' ? 'callout small' : 'small'}>{stage.text}</p>
        <button type="button" className="link" onClick={() => setStage({ kind: 'idle' })}>
          {stage.kind === 'problem' ? 'Close' : 'Done'}
        </button>
      </div>
    )
  }

  const data = stage.data
  const busy = stage.kind === 'saving'
  const nowLine = nowText(data, oldUrl)
  return (
    <div className="art-change art-change-open" role="group" aria-label={`Change picture for ${game.title}`}>
      <div className="art-compare">
        <figure>
          <div className="art-compare-box">
            {oldUrl ? <img src={oldUrl} alt={`Picture now for ${game.title}`} /> : <span className="muted small">{nowLine}</span>}
          </div>
          <figcaption className="small">
            <span className="block">Now</span>
            {data.preview.old && <span className="muted block">{sizeText(data.preview.old.width, data.preview.old.height, data.preview.old.bytes)}</span>}
          </figcaption>
        </figure>
        <figure>
          <div className="art-compare-box">
            {newUrl ? <img src={newUrl} alt={`New picture for ${game.title}`} /> : null}
          </div>
          <figcaption className="small">
            <span className="block">New</span>
            <span className="muted block">{sizeText(data.preview.next.width, data.preview.next.height, data.preview.next.bytes)}</span>
          </figcaption>
        </figure>
      </div>
      <p className="small muted">
        {data.preview.sharedWith > 0
          ? `${data.preview.sharedWith} other ${data.preview.sharedWith === 1 ? 'game in this list uses' : 'games in this list use'} the picture now. ${data.preview.sharedWith === 1 ? 'It keeps' : 'They keep'} it. Only this game changes.`
          : 'The old picture stays on the card. Only this game changes.'}
      </p>
      <div className="art-change-actions">
        <button type="button" className="primary" disabled={busy} onClick={() => void save(stage.token, data)}>
          {busy ? 'Saving…' : 'Save change'}
        </button>
        <button type="button" className="link" disabled={busy} onClick={() => setStage({ kind: 'idle' })}>
          Cancel
        </button>
      </div>
    </div>
  )
}
