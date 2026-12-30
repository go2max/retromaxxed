import { NOT_THIS_CARD } from '../../../../core/card-messages'
import { useState } from 'react'
import type { ApplyOutcome } from '../../../../core/types'
import { fileCount, formatSize } from '../../format'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

interface Copy {
  from: string
  copy: string
  bytes: number
}

interface Preview {
  planId: string | null
  files: Copy[]
  bytes: number
  freeBytes: number | null
  skipped: { name: string; reason: string }[]
}

interface Photo {
  id: number
  name: string
  bytes: number
}

interface Listing {
  state: 'ok' | 'no-folder' | 'unreadable' | 'refused'
  photos: Photo[]
  otherFiles: number
  cut: boolean
  message: string | null
  viewing?: { folder: string; lines: string[]; steps: string[] }
}

interface RemovePreview {
  planId: string | null
  files: number
  bytes: number
  skipped: string[]
}

type Fit = 'fit' | 'fill'

const MESSAGES: Record<string, string> = {
  busy: 'Something else is using the card. Wait for it to finish, then try again.',
  'card-gone': 'The card was taken out. Put it back in and try again.',
  cancelled: 'Stopped. Nothing was copied.',
  failed: "That didn't work. Try again, and check the card is still in.",
  'changed-since-preview': 'Something changed on the card since the preview, so nothing was copied. Choose again.',
  'other-card': NOT_THIS_CARD,
  'read-only': 'The card is read-only, so nothing was copied.',
  'card-removed': 'The card was taken out. Put it back in and try again.',
  other: "That didn't work, so nothing was copied. Try again, and check the card is still in."
}

function Screen({ run, cancel, progress }: ToolScreenProps) {
  const [fit, setFit] = useState<Fit>('fit')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [listing, setListing] = useState<Listing | null>(null)
  /** Kept apart from the list, so it stays on the page after a copy clears the list. */
  const [viewing, setViewing] = useState<Listing['viewing'] | null>(null)
  const [chosen, setChosen] = useState<Set<number>>(new Set())
  const [removePreview, setRemovePreview] = useState<RemovePreview | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const fail = (reason: string) => setMessage(MESSAGES[reason] ?? MESSAGES.failed!)

  const look = async () => {
    setBusy(true)
    const result = await run('list')
    setBusy(false)
    if (!result.ok) return fail(result.reason)
    const value = result.value as Listing
    setListing(value)
    if (value.viewing) setViewing(value.viewing)
    setChosen(new Set())
    setRemovePreview(null)
  }

  const choose = async () => {
    setBusy(true)
    setMessage(null)
    setPreview(null)
    const result = await run('chooseFiles', { mode: fit })
    setBusy(false)
    if (!result.ok) return fail(result.reason)
    setPreview(result.value as Preview)
  }

  const copy = async () => {
    if (!preview?.planId) return
    setBusy(true)
    const result = await run('add', { planId: preview.planId })
    setBusy(false)
    if (!result.ok) return fail(result.reason)
    const outcome = result.value as ApplyOutcome
    setPreview(null)
    if (outcome.status === 'done') {
      setMessage(`Copied ${fileCount(outcome.files)} to the photos folder. History can take them back.`)
    } else if (outcome.status === 'interrupted') {
      setMessage('Some pictures were copied, but not all could be taken back yet. Open History to finish.')
    } else {
      setMessage(MESSAGES[outcome.reason] ?? MESSAGES.other!)
    }
    setListing(null)
  }

  const makeRemovePreview = async () => {
    if (!listing) return
    setBusy(true)
    const result = await run('previewRemove', { ids: [...chosen] })
    setBusy(false)
    if (!result.ok) return fail(result.reason)
    setRemovePreview(result.value as RemovePreview)
  }

  const removeChosen = async () => {
    if (!removePreview?.planId) return
    setBusy(true)
    const result = await run('remove', { planId: removePreview.planId })
    setBusy(false)
    if (!result.ok) return fail(result.reason)
    const outcome = result.value as ApplyOutcome
    setRemovePreview(null)
    setListing(null)
    if (outcome.status === 'done') setMessage(`Set aside ${fileCount(outcome.files)}. History can put them back.`)
    else setMessage(MESSAGES[outcome.status === 'failed' ? outcome.reason : 'other'] ?? MESSAGES.other!)
  }

  const toggle = (id: number, on: boolean) => {
    setChosen((current) => {
      const next = new Set(current)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
    setRemovePreview(null)
  }

  return (
    <>
      {message && <p role="status" className="photo-status">{message}</p>}

      <section className="photo-block">
        <h3>Copy pictures to the handheld</h3>
        <p className="muted small">
          Choose pictures from this computer. Each copy is made new at 640 by 480, turned the right way up, and saved as
          a JPG with no camera or location data. Your originals are not changed.
        </p>
        <fieldset className="photo-fit" disabled={busy}>
          <legend className="muted small">Screen fit</legend>
          <label>
            <input type="radio" name="fit" checked={fit === 'fit'} onChange={() => setFit('fit')} /> Fit whole picture (black edges)
          </label>
          <label>
            <input type="radio" name="fit" checked={fit === 'fill'} onChange={() => setFit('fill')} /> Fill the screen (edges cut off)
          </label>
        </fieldset>
        <p className="inline-actions">
          <button type="button" className="primary" onClick={choose} disabled={busy}>
            Choose pictures
          </button>
          {busy && progress && <span className="muted small">Working…</span>}
        </p>

        {preview && (
          <div className="confirm">
            {preview.planId ? (
              <>
                <p>
                  Copy {fileCount(preview.files.length)}, {formatSize(preview.bytes)}, to the photos folder on the card?
                </p>
                <ul className="rows photo-rows">
                  {preview.files.map((f) => (
                    <li key={f.copy}>
                      <span className="row-name">{f.from}</span>
                      <span className="muted small block">becomes {f.copy}</span>
                      <span className="muted figure">{formatSize(f.bytes)}</span>
                    </li>
                  ))}
                </ul>
                <p className="muted small">
                  The card has {formatSize(preview.freeBytes)} free. Nothing is overwritten; History can take the copies back.
                </p>
                <p className="inline-actions">
                  <button type="button" className="primary" onClick={copy} disabled={busy}>
                    Copy to the card
                  </button>
                  <button type="button" className="link" onClick={() => setPreview(null)} disabled={busy}>
                    Cancel
                  </button>
                </p>
              </>
            ) : (
              <p>Nothing can be copied from this choice.</p>
            )}
            {preview.skipped.map((s) => (
              <p key={`${s.name}-${s.reason}`} className="muted small">
                {s.name ? `${s.name} ${s.reason}` : s.reason}
              </p>
            ))}
          </div>
        )}
      </section>

      <section className="photo-block">
        <h3>Pictures already on the card</h3>
        <p className="muted small">Only pictures this app copied are listed. Removing sets them aside; nothing is deleted.</p>
        {!listing && (
          <p>
            <button type="button" onClick={look} disabled={busy}>
              Look at the photos folder
            </button>
          </p>
        )}
        {listing && listing.state !== 'ok' && <p>{listing.message}</p>}
        {listing && listing.state === 'ok' && listing.photos.length === 0 && (
          <p>No pictures from this app are on the card.</p>
        )}
        {listing && listing.state === 'ok' && listing.photos.length > 0 && (
          <>
            <ul className="rows photo-rows">
              {listing.photos.map((p) => (
                <li key={p.id}>
                  <label className="photo-pick">
                    <input type="checkbox" checked={chosen.has(p.id)} disabled={busy} onChange={(e) => toggle(p.id, e.target.checked)} />
                    <span className="row-name">{p.name}</span>
                  </label>
                  <span className="muted figure">{formatSize(p.bytes)}</span>
                </li>
              ))}
            </ul>
            {listing.cut && <p className="muted small">The list is cut short. Only the first pictures are shown.</p>}
            {listing.otherFiles > 0 && (
              <p className="muted small">
                {fileCount(listing.otherFiles)} in this folder {listing.otherFiles === 1 ? 'was' : 'were'} not made by this app and are not listed.
              </p>
            )}
            <p className="inline-actions">
              <button type="button" onClick={makeRemovePreview} disabled={busy || chosen.size === 0}>
                Preview removing {fileCount(chosen.size)}
              </button>
            </p>
            {removePreview && (
              <div className="confirm">
                {removePreview.planId ? (
                  <>
                    <p>
                      Set aside {fileCount(removePreview.files)}, {formatSize(removePreview.bytes)}?
                    </p>
                    <p className="inline-actions">
                      <button type="button" className="primary" onClick={removeChosen} disabled={busy}>
                        Set aside
                      </button>
                    </p>
                  </>
                ) : (
                  <p>Nothing can be set aside from this choice.</p>
                )}
                {removePreview.skipped.map((text) => (
                  <p key={text} className="muted small">
                    {text}
                  </p>
                ))}
              </div>
            )}
          </>
        )}
      </section>

      <section className="photo-block">
        <h3>Seeing them on the handheld</h3>
        {viewing ? (
          <>
            {viewing.lines.map((line) => (
              <p key={line} className="muted small">
                {line}
              </p>
            ))}
            {viewing.steps.length > 0 && (
              <ol className="small">
                {viewing.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            )}
          </>
        ) : (
          <p className="muted small">
            The copies go in the photos folder on the games partition. Look at the list to see what this card needs.
          </p>
        )}
      </section>

      {busy && (
        <p className="inline-actions">
          <button type="button" className="link" onClick={cancel}>
            Stop
          </button>
        </p>
      )}
    </>
  )
}

export const tool: ToolScreen = {
  id: 'personal-photos',
  title: 'Personal photo loader',
  summary: 'Make your own pictures fit the handheld screen and copy them to the card.',
  group: 'Pictures and sound',
  Screen
}
