import { NOT_THIS_CARD } from '../../../../core/card-messages'
import { useEffect, useMemo, useState } from 'react'
import type { ApplyOutcome } from '../../../../core/types'
import { fileCount, formatSize } from '../../format'
import type { ToolScreen, ToolScreenProps } from '../index'

interface FileItem {
  id: number
  folder: string
  name: string
  bytes: number
  kind: 'apple-double' | 'ds-store'
}

interface FolderItem {
  folder: string
  name: string
  files: number
  bytes: number
  partial: boolean
  kind: 'system' | 'mac-resource'
}

interface Look {
  files: FileItem[]
  folders: FolderItem[]
  kept: string[]
  notes: string[]
  bytes: number
}

interface Preview {
  planId: string | null
  files: number
  bytes: number
  /** Files past the limit of one change. They need another change, after this one. */
  left: number
  skipped: string[]
}

type Stage = 'start' | 'looking' | 'listed' | 'previewing' | 'ready' | 'moving' | 'done'

/** How many folders and kept files to list before saying "and N more". */
const LIST_LIMIT = 200

const MESSAGES: Record<string, string> = {
  busy: 'Something else is using the card. Wait for it to finish, then try again.',
  'card-gone': 'The card was taken out. Put it back in and try again.',
  cancelled: 'Stopped. Nothing was set aside.',
  failed: "That didn't work. Try again, and check the card is still in.",
  'changed-since-preview': 'Something changed on the card since the preview, so nothing was set aside. Look again.',
  'other-card': NOT_THIS_CARD,
  'read-only': 'The card is read-only, so nothing could be set aside.',
  'card-removed': 'The card was taken out. Put it back in and try again.',
  other: "That didn't work, so nothing was set aside. Try again, and check the card is still in."
}

const TOP = 'Top of the card'

function Screen({ run, cancel, progress }: ToolScreenProps) {
  const [stage, setStage] = useState<Stage>('start')
  const [look, setLook] = useState<Look | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const lookAgain = async () => {
    setStage('looking')
    setMessage(null)
    setPreview(null)
    const result = await run('look')
    if (!result.ok) {
      setStage('start')
      setMessage(MESSAGES[result.reason] ?? MESSAGES.failed!)
      return
    }
    setLook(result.value as Look)
    setStage('listed')
  }

  const makePreview = async () => {
    setStage('previewing')
    setMessage(null)
    const result = await run('preview')
    if (!result.ok) {
      setStage('listed')
      setMessage(MESSAGES[result.reason] ?? MESSAGES.failed!)
      return
    }
    setPreview(result.value as Preview)
    setStage('ready')
  }

  const move = async () => {
    if (!preview?.planId) return
    setStage('moving')
    setMessage(null)
    const result = await run('move', { planId: preview.planId })
    if (!result.ok) {
      setStage('ready')
      setMessage(MESSAGES[result.reason] ?? MESSAGES.failed!)
      return
    }
    const outcome = result.value as ApplyOutcome
    setPreview(null)
    setLook(null)
    setStage('done')
    if (outcome.status === 'done') {
      setMessage(
        `Set aside ${fileCount(outcome.files)}. History can put them back. Nothing was deleted, so no space is freed yet. To free it, move the card's .rk3326-studio folder to your computer. After that, History can't put the files back.`
      )
    } else if (outcome.status === 'interrupted') {
      setMessage('Some files were set aside, but not all could be put back yet. Open History to finish putting them back.')
    } else {
      setMessage(MESSAGES[outcome.reason] ?? MESSAGES.other!)
    }
  }

  return (
    <>
      {message && <p role="status">{message}</p>}

      {stage === 'start' && (
        <>
          <p className="muted">
            macOS adds hidden "._" files when it copies games to a card. The handheld lists them as broken games, so each game can
            appear twice.
          </p>
          <p className="muted small">
            macOS makes these again whenever it copies files to the card. So clean last, after all copying is done, then eject the card.
          </p>
          <button type="button" className="primary" onClick={lookAgain}>
            Look for Mac leftover files
          </button>
          <CleanChoiceSetting />
        </>
      )}

      {stage === 'looking' && <p className="muted">Looking through the games. Nothing is changed.</p>}

      {(stage === 'listed' || stage === 'previewing' || stage === 'ready') && look && (
        <>
          {look.files.length === 0 ? (
            <p>
              {look.kept.length > 0
                ? 'Nothing here can be set aside. The files below were checked and left alone.'
                : 'No Mac leftover files were found in the games.'}
            </p>
          ) : (
            <>
              <p>
                Found {fileCount(look.files.length)} using {formatSize(look.bytes)}. macOS writes these when it copies files to a
                card, and the handheld shows the "._" ones as broken games. Nothing else is touched.
              </p>
              <p className="muted small">
                macOS makes these again whenever it copies files to the card. So clean last, after all copying, then eject the card.
              </p>
              <FileGroups files={look.files} />
            </>
          )}

          {look.folders.length > 0 && (
            <>
              <h3>Folders macOS made</h3>
              <ul className="rows">
                {look.folders.slice(0, LIST_LIMIT).map((folder) => (
                  <li key={`${folder.folder}/${folder.name}`}>
                    <div>
                      <span className="row-name">{folder.name}</span>
                      <span className="muted small block">
                        {folder.kind === 'system'
                          ? 'Left alone. macOS makes it again.'
                          : 'Only the leftover files inside it are set aside.'}
                        {folder.folder ? ` In ${folder.folder}.` : ''}
                      </span>
                    </div>
                    <span className="muted figure">
                      {folder.partial ? 'at least ' : ''}
                      {fileCount(folder.files)}, {formatSize(folder.bytes)}
                    </span>
                  </li>
                ))}
              </ul>
              {look.folders.length > LIST_LIMIT && (
                <p className="muted small">and {(look.folders.length - LIST_LIMIT).toLocaleString()} more folders</p>
              )}
            </>
          )}

          {look.kept.length > 0 && (
            <>
              <h3>Left alone</h3>
              {look.kept.slice(0, LIST_LIMIT).map((text, index) => (
                <p key={index} className="muted small">
                  {text}
                </p>
              ))}
              {look.kept.length > LIST_LIMIT && (
                <p className="muted small">and {(look.kept.length - LIST_LIMIT).toLocaleString()} more</p>
              )}
            </>
          )}

          {look.notes.map((note) => (
            <p key={note} className="muted small">
              {note}
            </p>
          ))}

          {stage === 'listed' && look.files.length > 0 && (
            <p className="inline-actions">
              <button type="button" className="primary" onClick={makePreview}>
                Preview setting aside {fileCount(look.files.length)}
              </button>
            </p>
          )}
          {stage === 'previewing' && <p className="muted">Checking the files. Nothing is changed.</p>}

          {stage === 'ready' && preview && (
            <div className="confirm">
              {preview.planId ? (
                <>
                  <p>
                    Set aside {fileCount(preview.files)}, {formatSize(preview.bytes)}?
                  </p>
                  <p className="muted small">
                    They are moved into the card's .rk3326-studio folder, and History can put them back. Nothing is deleted. This doesn't free
                    any space until you move that folder to your computer.
                  </p>
                  {preview.left > 0 && (
                    <p className="muted small">
                      {fileCount(preview.left)} more {preview.left === 1 ? 'is' : 'are'} left for another change. Set these aside, then
                      look again to set the rest aside.
                    </p>
                  )}
                </>
              ) : (
                <p>Nothing can be set aside from this look.</p>
              )}
              {preview.skipped.map((text) => (
                <p key={text} className="muted small">
                  {text}
                </p>
              ))}
              <div className="inline-actions">
                {preview.planId && (
                  <button type="button" className="primary" onClick={move}>
                    Set aside these
                  </button>
                )}
                <button type="button" className="outline" onClick={() => setStage('listed')}>
                  Back
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {stage === 'moving' && (
        <div className="backup-progress">
          {progress ? (
            <progress max={progress.total || 1} value={progress.done} aria-label="Setting files aside" />
          ) : (
            <progress aria-label="Setting files aside" />
          )}
          <p className="muted small">
            {progress ? `Set aside ${progress.done.toLocaleString()} of ${progress.total.toLocaleString()}…` : 'Starting…'}
          </p>
        </div>
      )}

      {stage === 'looking' && (
        <p>
          <button type="button" className="link" onClick={cancel}>
            Stop
          </button>
        </p>
      )}

      {stage === 'done' && (
        <p>
          <button type="button" className="outline" onClick={lookAgain}>
            Look again
          </button>
        </p>
      )}
    </>
  )
}

/** The leftover files, counted by the folder they are in. */
function FileGroups({ files }: { files: FileItem[] }) {
  const groups = useMemo(() => {
    const map = new Map<string, { count: number; bytes: number }>()
    for (const file of files) {
      const key = file.folder === '' ? TOP : file.folder
      const group = map.get(key) ?? { count: 0, bytes: 0 }
      group.count++
      group.bytes += file.bytes
      map.set(key, group)
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [files])

  return (
    <>
      <ul className="rows">
        {groups.slice(0, LIST_LIMIT).map(([folder, group]) => (
          <li key={folder}>
            <div>
              <span className="row-name">{folder}</span>
            </div>
            <span className="muted figure">
              {fileCount(group.count)}, {formatSize(group.bytes)}
            </span>
          </li>
        ))}
      </ul>
      {groups.length > LIST_LIMIT && <p className="muted small">and {(groups.length - LIST_LIMIT).toLocaleString()} more folders</p>}
    </>
  )
}

const CHOICE_TEXT: Record<'ask' | 'always' | 'never', string> = {
  ask: 'Ask me first',
  always: 'Clear them every time',
  never: 'Never clear them'
}

/** The choice for clearing these files when a card is ejected. Kept on this computer. */
function CleanChoiceSetting() {
  const [choice, setChoice] = useState<'ask' | 'always' | 'never' | null>(null)
  useEffect(() => {
    let live = true
    window.studio
      .cleanupChoice()
      .then((value) => live && setChoice(value))
      .catch(() => live && setChoice('ask'))
    return () => {
      live = false
    }
  }, [])
  const pick = async (next: 'ask' | 'always' | 'never') => {
    if (await window.studio.setCleanupChoice(next)) setChoice(next)
  }
  return (
    <section className="clean-choice" aria-label="Clearing Mac leftover files">
      <p className="muted small">Clear these files from a card each time it is used or ejected?</p>
      <div className="inline-actions">
        {(['ask', 'always', 'never'] as const).map((value) => (
          <button key={value} type="button" className="outline" aria-pressed={choice === value} onClick={() => void pick(value)}>
            {CHOICE_TEXT[value]}
          </button>
        ))}
      </div>
    </section>
  )
}

export const tool: ToolScreen = {
  id: 'mac-leftovers',
  title: 'Mac leftover files',
  summary: 'Finds the hidden files macOS leaves on a card, which show up as broken games, and sets them aside. History can put them back.',
  group: 'Tidy up',
  Screen
}
