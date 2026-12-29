import { useEffect, useMemo, useState } from 'react'
import { matchesText } from '../../../../core/search'
import type { Game, ArtImage } from '../../../../core/types'
import type { PictureChangePreview, ArtPictureOutcome } from '../../../../core/picture-change'
import { suggestPictureGame } from '../../../../core/picture-fill'
import { useHelpLevel } from '../../help-level/useHelpLevel'
import { formatSize } from '../../format'

/*
 * Use one screenshot as a game's picture. The window sends the screenshot's number and the game's id, never a path.
 * The new picture is made in the main process; the change itself is the same one as "Change picture" (picture-change).
 * The screenshot is only read: it stays on the card.
 */

export interface ShotRef {
  /** The screenshot's number from the last scan. */
  id: number
  folder: string
  game: string | null
  matched: boolean
  taken: string
}

type Mode = 'whole' | 'fill'
type Preview = Extract<PictureChangePreview, { ok: true }>

type Stage =
  | { kind: 'closed' }
  | { kind: 'choose' }
  | { kind: 'working' }
  | { kind: 'problem'; text: string; back: boolean }
  | { kind: 'preview'; token: string; gameId: string; data: Preview }
  | { kind: 'saving'; token: string; gameId: string; data: Preview }
  | { kind: 'done'; text: string }

/** Most games listed at once. Type more of the name to find the rest. */
const LIST_LIMIT = 200

/** The game name a screenshot was taken of, as the library's file names give it: the file name without its last extension. */
function stemOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  return dot > 0 ? fileName.slice(0, dot) : fileName
}

/** The one game in the screenshot's console with the same name. Null when there is none, or more than one. */
export function guessGame(games: Game[], shot: ShotRef): Game | null {
  if (!shot.matched || shot.game === null) return null
  const same = games.filter((g) => g.consoleFolder === shot.folder && stemOf(g.fileName) === shot.game)
  return same.length === 1 ? same[0]! : null
}

function urlFor(image: ArtImage | null): string | null {
  return image ? URL.createObjectURL(new Blob([image.data as BlobPart], { type: image.type })) : null
}

function sizeText(width: number, height: number, bytes: number): string {
  return `${width} × ${height} px, ${formatSize(bytes)}`
}

export function UseAsPicture({ driveId, shot, onChanged }: { driveId: string; shot: ShotRef; onChanged: (message: string) => void }) {
  const [stage, setStage] = useState<Stage>({ kind: 'closed' })
  const [games, setGames] = useState<Game[] | null>(null)
  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState<string>('')
  const [mode, setMode] = useState<Mode>('whole')
  const [urls, setUrls] = useState<{ old: string | null; next: string | null }>({ old: null, next: null })

  const guess = useMemo(() => (games ? guessGame(games, shot) : null), [games, shot])
  const help = useHelpLevel()
  const [changing, setChanging] = useState(false)
  // The reason for the guess, in "Do it for me". Only when the game it names is the one the guess picked.
  const guessReason = useMemo(() => {
    if (!games || !guess || !shot.game) return null
    const fill = suggestPictureGame(`${shot.game}.png`, shot.folder, games)
    return fill.status === 'one' && fill.gameId === guess.id ? fill.reason : null
  }, [games, guess, shot])

  // The game list is read when the panel opens. The guess is preselected only when it is the one clear match.
  useEffect(() => {
    if (stage.kind !== 'choose' || games !== null) return
    let live = true
    void window.studio.readLibrary(driveId).then((library) => {
      if (!live) return
      setGames(library?.games ?? [])
    })
    return () => {
      live = false
    }
  }, [stage.kind, games, driveId])

  useEffect(() => {
    if (games && guess && picked === '') setPicked(guess.id)
  }, [games, guess, picked])

  // Blob addresses for one preview, released when it ends.
  useEffect(() => {
    if (stage.kind !== 'preview' && stage.kind !== 'saving') return
    const data = stage.data
    const old = urlFor(data.oldImage)
    const next = urlFor(data.newImage)
    setUrls({ old, next })
    return () => {
      if (old) URL.revokeObjectURL(old)
      if (next) URL.revokeObjectURL(next)
      setUrls({ old: null, next: null })
    }
  }, [stage])

  const shown = useMemo(() => {
    if (!games) return []
    const words = search.trim()
    const found = words === '' ? games : games.filter((g) => matchesText([g.title, g.fileName, g.consoleName], words))
    return found.slice(0, LIST_LIMIT)
  }, [games, search])

  const more = games && search.trim() === '' ? games.length > LIST_LIMIT : games !== null && shown.length === LIST_LIMIT

  async function showChange() {
    if (!picked) return
    setStage({ kind: 'working' })
    const made = await window.studio.shotPicture(driveId, shot.id, mode).catch(() => ({ problem: "This screenshot couldn't be used. Nothing was changed." }))
    if ('problem' in made) {
      setStage({ kind: 'problem', text: made.problem, back: true })
      return
    }
    const preview = await window.studio.artPicturePreview(driveId, picked, made.token).catch(() => null)
    if (!preview) {
      setStage({ kind: 'problem', text: "The change couldn't be previewed. Nothing was changed.", back: true })
      return
    }
    if (!preview.ok) {
      setStage({ kind: 'problem', text: preview.reason, back: true })
      return
    }
    setStage({ kind: 'preview', token: made.token, gameId: picked, data: preview })
  }

  async function save(token: string, gameId: string, data: Preview) {
    setStage({ kind: 'saving', token, gameId, data })
    const outcome: ArtPictureOutcome | null = await window.studio.artPictureApply(driveId, gameId, data.version, token).catch(() => null)
    const game = games?.find((g) => g.id === gameId)
    const title = game?.title ?? 'This game'
    if (outcome?.status === 'done') {
      const text = `Saved: ${title} has a new picture. The screenshot is still on the card. Undo it in History.`
      setStage({ kind: 'done', text })
      onChanged(text)
    } else if (outcome?.status === 'partly') {
      const text = `${outcome.reason} The change is in History.`
      setStage({ kind: 'done', text })
      onChanged(text)
    } else if (outcome?.status === 'changed') {
      setStage({ kind: 'problem', text: 'The game list changed after the preview. Nothing was written. Show the change again.', back: true })
    } else {
      setStage({
        kind: 'problem',
        text: outcome?.status === 'failed' ? outcome.reason : 'The change could not be saved. Nothing was written.',
        back: true
      })
    }
  }

  if (stage.kind === 'closed') {
    return (
      <p>
        <button type="button" className="link" onClick={() => setStage({ kind: 'choose' })}>
          Use as this game's picture…
        </button>
      </p>
    )
  }

  if (stage.kind === 'working' || stage.kind === 'saving') {
    return <p className="muted small">{stage.kind === 'saving' ? 'Saving…' : 'Making the picture…'}</p>
  }

  if (stage.kind === 'problem') {
    return (
      <div className="art-change">
        <p className="callout small">{stage.text}</p>
        {stage.back && (
          <button type="button" className="link" onClick={() => setStage({ kind: 'choose' })}>
            Back
          </button>
        )}
      </div>
    )
  }

  if (stage.kind === 'done') {
    return (
      <div className="art-change">
        <p className="small">{stage.text}</p>
        <button type="button" className="link" onClick={() => setStage({ kind: 'closed' })}>
          Done
        </button>
      </div>
    )
  }

  if (stage.kind === 'choose') {
    return (
      <section className="art-change" aria-label="Use this screenshot as a picture">
        <h3>Use this screenshot as a game's picture</h3>
        {games === null ? (
          <p className="muted small">Reading the game list…</p>
        ) : games.length === 0 ? (
          <p className="small">No games were found on the card, so there is no game to change.</p>
        ) : (
          <>
            {!guess && <p className="muted small">No game matches this screenshot exactly. Choose the game.</p>}
            {guess && guessReason && help.level === 'auto' && !changing && picked === guess.id ? (
              <div className="filled-in">
                <p>
                  <span>Game</span>: <strong>{guess.title}</strong> <span className="muted small">({guess.consoleName})</span>
                </p>
                <p className="muted small" id="shot-art-reason">{guessReason}</p>
                <button type="button" className="link" aria-describedby="shot-art-reason" onClick={() => setChanging(true)}>
                  Change
                </button>
              </div>
            ) : (
              <>
                <label className="block small" htmlFor="shot-art-search">
                  Search for a game
                </label>
                <input id="shot-art-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
                <label className="block small" htmlFor="shot-art-game">
                  Game
                </label>
                <select id="shot-art-game" value={picked} onChange={(e) => setPicked(e.target.value)}>
                  <option value="">Choose a game</option>
                  {shown.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.title} ({g.consoleName})
                    </option>
                  ))}
                </select>
                {guess && guessReason && picked === guess.id && <p className="muted small" id="shot-art-reason-list">{guessReason}</p>}
                {more && <p className="muted small">Showing the first {LIST_LIMIT}. Type more of the name to find the rest.</p>}
              </>
            )}
            <fieldset className="art-change-modes">
              <legend className="small">How to fit it</legend>
              <label className="small">
                <input type="radio" name="shot-art-mode" checked={mode === 'whole'} onChange={() => setMode('whole')} /> Whole picture
              </label>
              <label className="small">
                <input type="radio" name="shot-art-mode" checked={mode === 'fill'} onChange={() => setMode('fill')} /> Fill the box (crop to the middle)
              </label>
            </fieldset>
            <div className="art-change-actions">
              <button type="button" className="primary" disabled={!picked} onClick={() => void showChange()}>
                Show the change
              </button>
              <button type="button" className="link" onClick={() => setStage({ kind: 'closed' })}>
                Cancel
              </button>
            </div>
          </>
        )}
      </section>
    )
  }

  const data = stage.data
  return (
    <div className="art-change art-change-open" role="group" aria-label="Check the picture change">
      <div className="art-compare">
        <figure>
          <div className="art-compare-box">
            {urls.old ? <img src={urls.old} alt="Picture now" /> : <span className="muted small">{data.oldImage ? "This picture can't be shown" : 'No picture yet'}</span>}
          </div>
          <figcaption className="small">
            <span className="block">Now</span>
            {data.preview.old && <span className="muted block">{sizeText(data.preview.old.width, data.preview.old.height, data.preview.old.bytes)}</span>}
          </figcaption>
        </figure>
        <figure>
          <div className="art-compare-box">{urls.next ? <img src={urls.next} alt="New picture from the screenshot" /> : null}</div>
          <figcaption className="small">
            <span className="block">New</span>
            <span className="muted block">{sizeText(data.preview.next.width, data.preview.next.height, data.preview.next.bytes)}</span>
          </figcaption>
        </figure>
      </div>
      <p className="small muted">
        {mode === 'fill' ? 'Cut from the middle of the screenshot. ' : 'The whole screenshot, made smaller if it is large. '}
        {data.preview.sharedWith > 0
          ? `${data.preview.sharedWith} other ${data.preview.sharedWith === 1 ? 'game in this list uses' : 'games in this list use'} the old picture. ${data.preview.sharedWith === 1 ? 'It keeps' : 'They keep'} it. Only this game changes.`
          : 'The old picture stays on the card. Only this game changes.'}
      </p>
      <div className="art-change-actions">
        <button type="button" className="primary" onClick={() => void save(stage.token, stage.gameId, data)}>
          Save change
        </button>
        <button type="button" className="link" onClick={() => setStage({ kind: 'choose' })}>
          Choose again
        </button>
      </div>
    </div>
  )
}
