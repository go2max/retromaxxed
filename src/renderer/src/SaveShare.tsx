import { useEffect, useState } from 'react'
import type { CardCheck, OpenView } from '../../core/save-share'
import type { SharePreview } from '../../core/save-share'
import type { SavesState } from './useSaves'
import { useHelpLevel } from './help-level/useHelpLevel'
import type { LibraryCheck } from './library-check'
import { formatSize } from './format'
import './save-share.css'

/*
 * Sharing and notes on the Saves tab. Everything from a shared file is shown as plain text: a note with a link, markup
 * or a formula is shown exactly as it was typed. Nothing here sends a path. Writes go through the Saves tab's own
 * preview and put-back.
 */

/** Said before a save is sent to the library, here and on the library page. The same words are in library/README.md. */
export const VIRUS_NOTICE = 'If you send this save to the shared library, its file goes to VirusTotal and to its partners, who check it for viruses, before anything is listed. Nothing is sent by saving it here.'

const COULDNT_CHECK: LibraryCheck = { allowed: false, text: "Couldn't check the library right now, so this can't be sent yet. Try again when you are online." }

const KIND: Record<string, string> = {
  'in-game': 'In-game save',
  'save-state': 'Save state',
  'memory-card': 'Memory card',
  'psp-save': 'PSP save',
  other: 'Other'
}

interface About {
  details: Record<string, unknown>
  notes: { nick: string; date: string; text: string }[]
}

type Panel =
  | null
  | { kind: 'message'; text: string }
  | { kind: 'preview'; heading: string; preview: SharePreview; openId?: string; check?: LibraryCheck }
  | {
      kind: 'opened'
      view: OpenView
      /** The game on the card this save goes to: the one the app filled in, or the one the person picked. */
      game: number | null
      /** The check for `game`. */
      gameCheck: CardCheck
      /** True while the person has opened the game choice in "Do it for me". */
      changing: boolean
      accept: boolean
      nick: string
      text: string
    }
  | { kind: 'csv'; planId: string; text: string; rows: number }
  | { kind: 'about'; rowId: string; title: string; about: About; emulator: string; time: string; progress: string; tags: string; nick: string; note: string; message: string | null }

export interface ShareState {
  panel: Panel
  busy: boolean
  share: (rowId: string, title: string) => Promise<void>
  open: () => Promise<void>
  addNote: () => Promise<void>
  putOnCard: () => Promise<void>
  chooseGame: (n: number) => Promise<void>
  exportCsv: () => Promise<void>
  editAbout: (rowId: string, title: string) => Promise<void>
  saveAbout: () => Promise<void>
  write: () => Promise<void>
  close: () => void
  setPanel: (updater: (panel: Panel) => Panel) => void
}

/** The panel for an opened shared file: the game the app filled in, or none when it couldn't tell. */
export function openedPanelFor(view: OpenView): Extract<Panel, { kind: 'opened' }> {
  return { kind: 'opened', view, game: view.filled?.n ?? null, gameCheck: view.card, changing: false, accept: false, nick: '', text: '' }
}

/** The share panel's state. Held here so the Saves tab keeps one place for shared-file work. */
export function useShare(driveId: string, saves: SavesState): ShareState {
  const [panel, setPanelState] = useState<Panel>(null)
  const [busy, setBusy] = useState(false)
  // A choice made for one card never carries to another: the open file is closed when the card changes.
  useEffect(() => setPanelState(null), [driveId])
  const setPanel = (updater: (panel: Panel) => Panel) => setPanelState((current) => updater(current))
  const message = (text: string) => setPanelState({ kind: 'message', text })

  const share = async (rowId: string, title: string) => {
    setBusy(true)
    try {
      const reply = await window.studio.sharePlan(driveId, rowId)
      if (reply === null) return message("The card couldn't be read, so nothing was shared. Plug it back in and try again.")
      if (!reply.ok) return message(reply.reason)
      // The library is asked before the file is written. Only "not seen" lets the write go on.
      const check = await window.studio.libraryCheck(reply.preview.planId)
      setPanelState({ kind: 'preview', heading: `Share "${title}"`, preview: reply.preview, check: check ?? COULDNT_CHECK })
    } finally {
      setBusy(false)
    }
  }

  const open = async () => {
    setBusy(true)
    try {
      const reply = await window.studio.shareOpen(driveId)
      if (reply === null) return
      if (!reply.ok) return message(reply.reason)
      setPanelState(openedPanelFor(reply.view))
    } finally {
      setBusy(false)
    }
  }

  const addNote = async () => {
    if (panel?.kind !== 'opened') return
    setBusy(true)
    try {
      const reply = await window.studio.shareNote(panel.view.openId, panel.nick, panel.text)
      if (!reply.ok) return message(reply.reason)
      setPanelState({ kind: 'preview', heading: `Your note on "${panel.view.title}"`, preview: reply.preview, openId: panel.view.openId })
    } finally {
      setBusy(false)
    }
  }

  const putOnCard = async () => {
    if (panel?.kind !== 'opened') return
    setBusy(true)
    try {
      const reply = await window.studio.shareAdd(driveId, panel.view.openId, panel.accept, panel.game)
      if (reply === null) return message("The card couldn't be read, so nothing was added.")
      if (!reply.ok) return message(reply.reason)
      setPanelState(null)
      // The Saves tab's own preview: the current save is kept first, and Undo works.
      saves.previewRestore(`Put back "${reply.title}" from a shared file`, [{ key: reply.key, versionId: reply.versionId }])
    } finally {
      setBusy(false)
    }
  }

  /** The person picked another game on the card. The checks run again for that game. The choice stays until they close the file. */
  const chooseGame = async (n: number) => {
    if (panel?.kind !== 'opened') return
    const openId = panel.view.openId
    setBusy(true)
    try {
      const gameCheck = await window.studio.shareCheck(driveId, openId, n)
      setPanelState((current) => (current?.kind === 'opened' && current.view.openId === openId ? { ...current, game: n, gameCheck, accept: false } : current))
    } finally {
      setBusy(false)
    }
  }

  const exportCsv = async () => {
    setBusy(true)
    try {
      const reply = await window.studio.csvPlan(driveId)
      if (reply === null) return message("The save list couldn't be read. Nothing was written.")
      setPanelState({ kind: 'csv', planId: reply.planId, text: reply.text, rows: reply.rows })
    } finally {
      setBusy(false)
    }
  }

  const editAbout = async (rowId: string, title: string) => {
    setBusy(true)
    try {
      const about = await window.studio.saveAboutGet(driveId, rowId)
      if (about === null) return message("The save's details couldn't be read.")
      const d = about.details as Record<string, unknown>
      setPanelState({
        kind: 'about',
        rowId,
        title,
        about: { details: d, notes: about.notes },
        emulator: typeof d.emulator === 'string' ? d.emulator : '',
        time: typeof d.timePlayed === 'string' ? d.timePlayed : '',
        progress: typeof d.progress === 'string' ? d.progress : '',
        tags: Array.isArray(d.tags) ? d.tags.join(', ') : '',
        nick: '',
        note: '',
        message: null
      })
    } finally {
      setBusy(false)
    }
  }

  const saveAbout = async () => {
    if (panel?.kind !== 'about') return
    const tags = panel.tags.split(',').map((t) => t.trim()).filter(Boolean)
    const notes = [...panel.about.notes]
    if (panel.nick.trim() !== '' || panel.note.trim() !== '') {
      notes.push({ nick: panel.nick.trim(), date: today(), text: panel.note.replace(/\r\n?/g, '\n') })
    }
    const next = {
      details: { ...(panel.about.details ?? {}), emulator: panel.emulator, timePlayed: panel.time, progress: panel.progress, tags },
      notes
    }
    setBusy(true)
    try {
      const reply = await window.studio.saveAboutSet(driveId, panel.rowId, next)
      if (reply === null) return setPanelState({ ...panel, message: "Nothing was saved. The card couldn't be read." })
      if (!reply.ok) return setPanelState({ ...panel, message: reply.reason })
      setPanelState({ ...panel, about: next, nick: '', note: '', message: 'Saved on this computer. The card was not changed.' })
    } finally {
      setBusy(false)
    }
  }

  const write = async () => {
    if (panel?.kind !== 'preview') return
    setBusy(true)
    try {
      const reply = await window.studio.shareWrite(panel.preview.planId)
      if (reply.status === 'saved') {
        void window.studio.libraryRecord(panel.preview.planId)
        setPanelState({ kind: 'message', text: 'The file was saved. The card was not changed.' })
      }
      else if (reply.status === 'gone') message('This preview has expired. Start again.')
    } finally {
      setBusy(false)
    }
  }

  const writeCsv = async () => {
    if (panel?.kind !== 'csv') return
    setBusy(true)
    try {
      const reply = await window.studio.csvWrite(panel.planId)
      if (reply.status === 'saved') setPanelState({ kind: 'message', text: 'The save list was saved as a spreadsheet file. The card was not changed.' })
      else if (reply.status === 'gone') message('This list has expired. Start again.')
    } finally {
      setBusy(false)
    }
  }

  return {
    panel,
    busy,
    share,
    open,
    addNote,
    putOnCard,
    chooseGame,
    exportCsv,
    editAbout,
    saveAbout,
    write: panel?.kind === 'csv' ? writeCsv : write,
    close: () => setPanelState(null),
    setPanel
  }
}

function today(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** The buttons beside one save. */
export function ShareButtons({ share, rowId, title }: { share: ShareState; rowId: string; title: string }) {
  return (
    <p className="share-buttons">
      <button className="outline" disabled={share.busy} onClick={() => void share.share(rowId, title)}>
        Share this save
      </button>{' '}
      <button className="outline" disabled={share.busy} onClick={() => void share.editAbout(rowId, title)}>
        Details and notes
      </button>
    </p>
  )
}

/** The section for adding a shared save and exporting the list. */
export function ShareSection({ share }: { share: ShareState }) {
  const { panel } = share
  return (
    <section className="section save-share" aria-labelledby="save-share-title">
      <h2 id="save-share-title">Shared saves</h2>
      <p className="muted">A shared save is one file. It holds the save, its details and its notes. Nothing is sent anywhere.</p>
      <p className="share-buttons">
        <button className="outline" disabled={share.busy} onClick={() => void share.open()}>
          Add a save…
        </button>{' '}
        <button className="outline" disabled={share.busy} onClick={() => void share.exportCsv()}>
          Export my save list…
        </button>
      </p>

      {panel?.kind === 'message' && (
        <p className="callout" role="status">
          {panel.text}{' '}
          <button className="link" onClick={share.close}>
            Close
          </button>
        </p>
      )}

      {panel?.kind === 'preview' && <PreviewPanel share={share} panel={panel} />}
      {panel?.kind === 'opened' && <OpenedPanel share={share} panel={panel} />}
      {panel?.kind === 'csv' && (
        <div className="share-panel">
          <h4>Export my save list</h4>
          <p className="muted">
            {panel.rows} {panel.rows === 1 ? 'save' : 'saves'}. This is exactly what the spreadsheet file will hold. Names that start with = + - or @ are
            kept as text.
          </p>
          <pre className="share-text" tabIndex={0} aria-label="Spreadsheet preview">
            {panel.text}
          </pre>
          <p className="share-buttons">
            <button disabled={share.busy} onClick={() => void share.write()}>
              Save file…
            </button>{' '}
            <button className="outline" onClick={share.close}>
              Cancel
            </button>
          </p>
        </div>
      )}
      {panel?.kind === 'about' && <AboutPanel share={share} panel={panel} />}
    </section>
  )
}

function PreviewPanel({ share, panel }: { share: ShareState; panel: Extract<Panel, { kind: 'preview' }> }) {
  const { preview } = panel
  return (
    <div className="share-panel">
      <h4>{panel.heading}</h4>
      <p className="muted">This is exactly what the file will hold. Nothing is written until you choose a place.</p>
      <h5>Files in it</h5>
      <ul className="share-list">
        {preview.entries.map((entry) => (
          <li key={entry.name}>
            <span className="share-name">{entry.name}</span> <span className="muted">{formatSize(entry.bytes)}</span>
          </li>
        ))}
      </ul>
      <h5>Details and notes</h5>
      <pre className="share-text" tabIndex={0} aria-label="Details and notes in the file">
        {preview.json}
      </pre>
      {preview.warnings.map((warning) => (
        <p className="muted" key={warning}>
          {warning}
        </p>
      ))}
      {panel.check && <p className={panel.check.allowed ? 'muted' : 'callout'}>{panel.check.text}</p>}
      <p className="muted">{VIRUS_NOTICE}</p>
      <p className="share-buttons">
        {(!panel.check || panel.check.allowed) && (
          <button disabled={share.busy} onClick={() => void share.write()}>
            Save file…
          </button>
        )}{' '}
        <button className="outline" onClick={share.close}>
          Cancel
        </button>
      </p>
    </div>
  )
}

function GameChoice({ share, panel }: { share: ShareState; panel: Extract<Panel, { kind: 'opened' }> }) {
  const { view } = panel
  const help = useHelpLevel()
  const technical = help.level !== 'auto'
  const set = (patch: Partial<Extract<Panel, { kind: 'opened' }>>) => share.setPanel((current) => (current?.kind === 'opened' ? { ...current, ...patch } : current))
  const picked = panel.game === null ? null : view.candidates.find((c) => c.n === panel.game) ?? null
  const reason = view.filled !== null && panel.game === view.filled.n ? view.filled.reason : 'You chose this game.'

  if (view.candidates.length === 0) {
    return <p className="muted">No {view.console} games are on this card, so there is no game to add this save to.</p>
  }
  const select = (
    <label className="field">
      <span>Game on the card</span>
      <select value={panel.game ?? ''} disabled={share.busy} onChange={(event) => void share.chooseGame(Number(event.target.value))}>
        <option value="" disabled>
          Choose a game
        </option>
        {view.candidates.map((c) => (
          <option key={c.n} value={c.n}>
            {c.title} · {c.fileName} · {c.partition}
          </option>
        ))}
      </select>
    </label>
  )
  if (technical || panel.changing || view.filled === null) {
    return (
      <div>
        {select}
        {view.filled === null && !technical && <p className="muted">The app can't tell which game this save is for. Pick one.</p>}
        {picked !== null && <p className="muted">{reason}</p>}
      </div>
    )
  }
  // "Do it for me": the value the app filled in, with its reason and a Change button.
  return (
    <div className="filled-in">
      <p>
        <span>Game on the card</span>: <strong>{picked?.title ?? ''}</strong>{' '}
        <span className="muted">
          ({picked?.fileName} · {picked?.partition})
        </span>
      </p>
      <p className="muted">{reason}</p>
      <button className="link" disabled={share.busy} onClick={() => set({ changing: true })}>
        Change
      </button>
    </div>
  )
}

function OpenedPanel({ share, panel }: { share: ShareState; panel: Extract<Panel, { kind: 'opened' }> }) {
  const { view, gameCheck } = panel
  const set = (patch: Partial<Extract<Panel, { kind: 'opened' }>>) => share.setPanel((current) => (current?.kind === 'opened' ? { ...current, ...patch } : current))
  const canPut = gameCheck.state === 'present'
  // Only the details this version knows are shown. Others are counted, never shown as if they were known.
  const detailRows = Object.entries(view.details).filter(([key]) => key in DETAIL_WORDS)
  return (
    <div className="share-panel">
      <h4>{view.title}</h4>
      <p className="muted">
        {view.console} · {KIND[view.kind] ?? 'Other'} · made {dateText(view.made)}
      </p>
      <h5>Game</h5>
      <GameChoice share={share} panel={panel} />
      <h5>Details</h5>
      {detailRows.length === 0 ? (
        <p className="muted">No details were written with this save.</p>
      ) : (
        <dl className="share-details">
          {detailRows.map(([key, value]) => (
            <div key={key}>
              <dt>{DETAIL_WORDS[key]}</dt>
              <dd>{Array.isArray(value) ? value.map(String).join(', ') : String(value)}</dd>
            </div>
          ))}
        </dl>
      )}
      {view.unknownDetails > 0 && (
        <p className="muted">
          There {view.unknownDetails === 1 ? 'is one other detail' : `are ${view.unknownDetails} other details`} this version of the app doesn't know. They are kept in the file and not shown.
        </p>
      )}
      <h5>Notes</h5>
      {view.notes.length === 0 ? (
        <p className="muted">No notes yet.</p>
      ) : (
        <ol className="share-notes">
          {view.notes.map((note, index) => (
            <li key={`${index}-${note.date}`}>
              <span className="muted">
                {note.nick} · {note.date}
              </span>
              <span className="note-text">{note.text}</span>
            </li>
          ))}
        </ol>
      )}
      {view.warnings.map((warning) => (
        <p className="muted" key={warning}>
          {warning}
        </p>
      ))}
      <p className={gameCheck.state === 'present' && gameCheck.checksum !== 'different' ? 'muted' : 'callout'}>{gameCheck.message}</p>

      {gameCheck.state === 'present' && gameCheck.checksum === 'different' && (
        <label className="switch-row">
          <input type="checkbox" checked={panel.accept} onChange={(event) => set({ accept: event.target.checked })} />
          <span>Add anyway. I know the game file may be different.</span>
        </label>
      )}
      <p className="share-buttons">
        <button className="primary" disabled={!canPut || share.busy || (gameCheck.state === 'present' && gameCheck.checksum === 'different' && !panel.accept)} onClick={() => void share.putOnCard()}>
          Put on card…
        </button>{' '}
        <button className="outline" onClick={share.close}>
          Close
        </button>
      </p>
      <p className="muted">Putting it on the card shows a preview first. The save already there is kept, and Undo works.</p>

      <h5>Add your note</h5>
      <p className="muted">The app cannot prove who wrote a note. Your note is saved as a new file. Earlier notes stay.</p>
      <label className="field">
        <span>Your nickname</span>
        <input maxLength={40} value={panel.nick} onChange={(event) => set({ nick: event.target.value })} />
      </label>
      <label className="field">
        <span>Your note</span>
        <textarea maxLength={1000} rows={3} value={panel.text} onChange={(event) => set({ text: event.target.value })} />
      </label>
      <p className="share-buttons">
        <button className="outline" disabled={share.busy || panel.nick.trim() === '' || panel.text.trim() === ''} onClick={() => void share.addNote()}>
          Preview new file…
        </button>
      </p>
    </div>
  )
}

function AboutPanel({ share, panel }: { share: ShareState; panel: Extract<Panel, { kind: 'about' }> }) {
  const set = (patch: Partial<Extract<Panel, { kind: 'about' }>>) => share.setPanel((current) => (current?.kind === 'about' ? { ...current, ...patch } : current))
  return (
    <div className="share-panel">
      <h4>Details and notes: {panel.title}</h4>
      <p className="muted">These are kept on this computer and go into a shared file only when you share this save.</p>
      <label className="field">
        <span>Emulator</span>
        <input maxLength={80} value={panel.emulator} onChange={(event) => set({ emulator: event.target.value })} />
      </label>
      <label className="field">
        <span>Time played</span>
        <input maxLength={200} value={panel.time} onChange={(event) => set({ time: event.target.value })} />
      </label>
      <label className="field">
        <span>How far it is, in plain words</span>
        <input maxLength={200} value={panel.progress} onChange={(event) => set({ progress: event.target.value })} placeholder="before the last boss" />
      </label>
      <label className="field">
        <span>Tags, separated by commas</span>
        <input maxLength={600} value={panel.tags} onChange={(event) => set({ tags: event.target.value })} placeholder="100%, All characters" />
      </label>
      <h5>Notes</h5>
      {panel.about.notes.length === 0 ? (
        <p className="muted">No notes yet.</p>
      ) : (
        <ol className="share-notes">
          {panel.about.notes.map((note, index) => (
            <li key={`${index}-${note.date}`}>
              <span className="muted">
                {note.nick} · {note.date}
              </span>
              <span className="note-text">{note.text}</span>
            </li>
          ))}
        </ol>
      )}
      <label className="field">
        <span>New note: nickname</span>
        <input maxLength={40} value={panel.nick} onChange={(event) => set({ nick: event.target.value })} />
      </label>
      <label className="field">
        <span>New note</span>
        <textarea maxLength={1000} rows={3} value={panel.note} onChange={(event) => set({ note: event.target.value })} />
      </label>
      {panel.message && (
        <p className="callout" role="status">
          {panel.message}
        </p>
      )}
      <p className="share-buttons">
        <button disabled={share.busy} onClick={() => void share.saveAbout()}>
          Save details
        </button>{' '}
        <button className="outline" onClick={share.close}>
          Close
        </button>
      </p>
    </div>
  )
}

const DETAIL_WORDS: Record<string, string> = {
  date: 'Date',
  emulator: 'Emulator',
  timePlayed: 'Time played',
  progress: 'How far it is',
  tags: 'Tags'
}

function dateText(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? 'an unknown date' : date.toLocaleDateString()
}
