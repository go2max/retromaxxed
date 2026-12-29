import { useEffect, useRef, useState } from 'react'
import type { ArtImage, Game } from '../../core/types'
import type { PickedPicture, PictureChangePreview, ArtPictureOutcome } from '../../core/picture-change'
import { CROP_PRESETS, type CropBox, type CropPreset } from '../../core/art-crop'
import { shouldFillCrop, suggestCrop } from '../../core/picture-fill'
import { useHelpLevel } from './help-level/useHelpLevel'
import { formatSize } from './format'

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
  | { kind: 'crop' }
  | { kind: 'done'; text: string }

function urlFor(image: ArtImage | null): string | null {
  return image ? URL.createObjectURL(new Blob([image.data as BlobPart], { type: image.type })) : null
}

function sizeText(width: number, height: number, bytes: number): string {
  return `${width} × ${height} px, ${formatSize(bytes)}`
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
  quiet,
  canCrop,
  dropped,
  onClose
}: {
  driveId: string
  game: Game
  onChanged: (message: string) => void
  /** Rows that already have a picture: the link shows on hover or keyboard focus only. */
  quiet: boolean
  /** False when the card's picture is missing or unreadable: it is flagged, and not offered for cropping. */
  canCrop: boolean
  /** A picture dropped on the game, already held under a token (or refused). The preview opens at once. */
  dropped?: PickedPicture
  /** Set where the panel only exists for a drop: Cancel and Done call it instead of going back to the link. */
  onClose?: () => void
}) {
  const [stage, setStage] = useState<Stage>(() => (dropped ? { kind: 'working' } : { kind: 'idle' }))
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

  // A drop goes straight to the same preview as "Choose a picture", or shows its one sentence when it was refused.
  useEffect(() => {
    if (!dropped) return
    if ('problem' in dropped) setStage({ kind: 'problem', text: dropped.problem })
    else void showPreview(dropped)
    // Only the drop that opened this panel: later renders keep the same preview.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dropped])

  /** Back to the link, or away when the panel only exists for the drop. */
  const back = () => (onClose ? onClose() : setStage({ kind: 'idle' }))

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
    await showPreview(picked)
  }

  /** Previews a picture that is already held under a token, then shows the old and new pictures. */
  async function showPreview(picked: { token: string; from: { width: number; height: number }; to: { width: number; height: number } }) {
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
        {canCrop ? (
          <>
            {' '}
            <button type="button" className="link" onClick={() => setStage({ kind: 'crop' })}>
              Crop picture…
            </button>
          </>
        ) : (
          <p className="muted small">The picture on the card is missing or can't be read, so it can't be cropped.</p>
        )}
      </div>
    )
  }

  if (stage.kind === 'crop') {
    return (
      <CropPanel
        driveId={driveId}
        game={game}
        onCancel={() => setStage({ kind: 'idle' })}
        onPreview={(picked) => void showPreview(picked)}
      />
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
        <button type="button" className="link" onClick={back}>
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
        <button type="button" className="link" disabled={busy} onClick={back}>
          Cancel
        </button>
      </div>
    </div>
  )
}

/*
 * Crop the game's own picture. The box is chosen with a preset or the four numbers (keyboard works on each).
 * The window sends the box only; the main process cuts the picture and hands back a token, and the preview and save
 * above are the same as "Change picture". A picture that can't be read is refused there, never cropped here.
 */
function CropPanel({
  driveId,
  game,
  onCancel,
  onPreview
}: {
  driveId: string
  game: Game
  onCancel: () => void
  onPreview: (picked: { token: string; from: { width: number; height: number }; to: { width: number; height: number } }) => void
}) {
  const [preset, setPreset] = useState<CropPreset>('whole')
  // "Do it for me" fills in the part to keep and says why. The person's own choice is never replaced by it.
  const help = useHelpLevel()
  const [filled, setFilled] = useState<{ reason: string } | null>(null)
  const [revealed, setRevealed] = useState(false)
  const [personChose, setPersonChose] = useState(false)
  const [box, setBox] = useState<CropBox | null>(null)
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [url, setUrl] = useState<{ src: string | null; loaded: boolean }>({ src: null, loaded: false })
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // The picture is read once for the preview. Its address is released when the panel closes.
  useEffect(() => {
    let live = true
    let made: string | null = null
    void window.studio.artImage(driveId, game.id).then((image) => {
      if (!live) return
      if (!image) {
        setUrl({ src: null, loaded: true })
        return
      }
      made = URL.createObjectURL(new Blob([image.data as BlobPart], { type: image.type }))
      setUrl({ src: made, loaded: true })
    }).catch(() => {
      if (live) setUrl({ src: null, loaded: true })
    })
    return () => {
      live = false
      if (made) URL.revokeObjectURL(made)
    }
  }, [driveId, game.id])

  // Measured by the browser from the picture's own header, so the numbers match the real size.
  const measured = (node: HTMLImageElement) => {
    if (node.naturalWidth > 0 && node.naturalHeight > 0) setSize({ width: node.naturalWidth, height: node.naturalHeight })
    else setMessage("This picture can't be shown, so it can't be cropped.")
  }

  // The first box is the whole picture, so the fields are filled as soon as the panel opens.
  useEffect(() => {
    let live = true
    void window.studio.cropPresetBox(driveId, game.id, 'whole').catch(() => null).then((picked) => {
      if (live && picked) setBox(picked)
    })
    return () => {
      live = false
    }
  }, [driveId, game.id])

  async function choose(next: CropPreset, byPerson = true) {
    setPreset(next)
    setMessage(null)
    if (byPerson) setPersonChose(true)
    const picked = await window.studio.cropPresetBox(driveId, game.id, next).catch(() => null)
    if (picked) setBox(picked)
  }

  // Once the picture's size is known, "Do it for me" picks the part to keep, unless the person has already chosen.
  // The handheld's screen, read from this card. Null when the card doesn't give it; undefined until it is read.
  const [screen, setScreen] = useState<{ width: number; height: number } | null | undefined>(undefined)
  useEffect(() => {
    let live = true
    void window.studio.cardScreenSize(driveId).catch(() => null).then((found) => {
      if (live) setScreen(found)
    })
    return () => {
      live = false
    }
  }, [driveId])
  const autoDone = useRef(false)
  useEffect(() => {
    if (!help.loaded || screen === undefined || !shouldFillCrop({ level: help.level, sizeKnown: size !== null, personChose, alreadyFilled: autoDone.current })) return
    if (!size) return
    autoDone.current = true
    const fill = suggestCrop(size.width, size.height, screen)
    if (fill.preset === null) return
    setFilled({ reason: fill.reason })
    void choose(fill.preset, false)
    // choose only reads the id and the preset; it is not a dependency of the fill.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [help.loaded, help.level, size, personChose, screen])

  function setField(key: keyof CropBox, raw: string) {
    const value = Number(raw)
    setBox((current) => ({ ...(current ?? { x: 0, y: 0, width: size?.width ?? 0, height: size?.height ?? 0 }), [key]: Number.isFinite(value) ? Math.trunc(value) : 0 }))
  }

  async function show() {
    if (!box) return
    setBusy(true)
    setMessage(null)
    const made = await window.studio.cropArtPicture(driveId, game.id, box).catch(() => ({ problem: "The picture couldn't be cropped. Nothing was changed." }))
    setBusy(false)
    if ('problem' in made) {
      setMessage(made.problem)
      return
    }
    onPreview(made)
  }

  const shown = size && box && size.width > 0 && size.height > 0 ? box : null
  const failed = url.loaded && (url.src === null || size === null) && message !== null
  const missing = url.loaded && url.src === null

  return (
    <div className="art-change art-change-open art-crop" role="group" aria-label={`Crop the picture for ${game.title}`}>
      {missing ? (
        <p className="callout small">The picture on the card is missing or can't be read, so nothing can be cropped.</p>
      ) : (
        <>
          <div className="art-crop-stage">
            <div className="art-crop-frame">
              {url.src && (
                <img src={url.src} alt={`Picture for ${game.title}, to crop`} onLoad={(event) => measured(event.currentTarget)} />
              )}
              {shown && size && (
                <div
                  className="art-crop-box"
                  aria-hidden="true"
                  style={{
                    left: `${(shown.x / size.width) * 100}%`,
                    top: `${(shown.y / size.height) * 100}%`,
                    width: `${(shown.width / size.width) * 100}%`,
                    height: `${(shown.height / size.height) * 100}%`
                  }}
                />
              )}
            </div>
          </div>
          {filled && !personChose && help.level === 'auto' && !revealed ? (
            <div className="filled-in">
              <p>
                <span>Keep</span>: <strong>{CROP_PRESETS.find((p) => p.id === preset)?.label}</strong>
              </p>
              <p className="muted small" id={`crop-reason-${game.id}`}>{filled.reason}</p>
              <button type="button" className="link" aria-describedby={`crop-reason-${game.id}`} onClick={() => setRevealed(true)}>
                Change
              </button>
            </div>
          ) : (
            <fieldset className="art-change-modes">
              <legend className="small">Keep</legend>
              {filled && !personChose && <p className="muted small">{filled.reason}</p>}
              {CROP_PRESETS.map((p) => (
                <label className="small" key={p.id}>
                  <input type="radio" name={`crop-${game.id}`} checked={preset === p.id} disabled={busy} onChange={() => void choose(p.id)} /> {p.label}
                </label>
              ))}
            </fieldset>
          )}
          <div className="art-crop-fields">
            {(['x', 'y', 'width', 'height'] as const).map((key) => (
              <label className="small" key={key}>
                {key === 'x' ? 'Left (px)' : key === 'y' ? 'Top (px)' : key === 'width' ? 'Width (px)' : 'Height (px)'}
                <input
                  type="number"
                  min={key === 'width' || key === 'height' ? 1 : 0}
                  step={1}
                  value={box ? box[key] : ''}
                  disabled={busy || !size}
                  onChange={(event) => setField(key, event.target.value)}
                />
              </label>
            ))}
          </div>
          {size && <p className="muted small">The picture is {size.width} × {size.height} px.</p>}
          {message && <p className="callout small">{message}</p>}
          {!failed && (
            <p className="small muted">The old picture stays on the card. Only this game changes. You will see the new picture before you save.</p>
          )}
        </>
      )}
      <div className="art-change-actions">
        {!missing && (
          <button type="button" className="primary" disabled={!box || busy || !size} onClick={() => void show()}>
            {busy ? 'Cropping…' : 'Show the change'}
          </button>
        )}
        <button type="button" className="link" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  )
}
