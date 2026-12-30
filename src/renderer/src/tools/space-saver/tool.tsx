import { openPage } from '../../help/help-events'
import { useState } from 'react'
import type { LineStatus, SpaceSaverReport, Sureness } from '../../../../core/space-saver'
import { chosenDuplicates } from '../../duplicate-prefs'
import { fileCount, formatSize } from '../../format'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

/*
 * Types only from core/space-saver: that file reads the disk, and the window must never load it.
 * The window gets names, counts and sizes. It never sees a path.
 */

const SURENESS: Record<Sureness, string> = {
  safe: 'Safe',
  'your-choice': 'Your choice'
}

const STATUS_TEXT: Record<LineStatus, string> = {
  found: '',
  nothing: 'Nothing found.',
  partial: 'Some of it could not be checked, so this is the least it could be.',
  unreadable: "This could not be read, so it is not counted."
}

const MESSAGES: Record<string, string> = {
  busy: 'Something else is using the card. Wait for it to finish, then try again.',
  'card-gone': 'The card was taken out. Put it back in and try again.',
  cancelled: 'Stopped. Nothing was changed.',
  failed: "That didn't work. Try again, and check the card is still in."
}

function sizeText(status: LineStatus, bytes: number, files: number): string {
  if (status === 'unreadable') return 'Not counted'
  if (status === 'nothing') return '0 B'
  // Part of it was skipped, so zero found is not zero to free. Say that instead of a figure.
  if (status === 'partial' && files === 0) return 'Not fully checked'
  return `${formatSize(bytes)} in ${fileCount(files)}`
}

function Screen({ run, openTool }: ToolScreenProps) {
  const [report, setReport] = useState<SpaceSaverReport | null>(null)
  const [looking, setLooking] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  const look = async () => {
    setLooking(true)
    setMessage(null)
    const result = await run('look', chosenDuplicates())
    setLooking(false)
    if (!result.ok) {
      setReport(null)
      setMessage(MESSAGES[result.reason] ?? MESSAGES.failed!)
      return
    }
    setReport(result.value as SpaceSaverReport)
  }

  return (
    <>
      {message && <p role="status">{message}</p>}

      {!report && (
        <>
          <p className="muted">Looking changes nothing on the card. Nothing is moved or deleted.</p>
          <button type="button" className="primary" onClick={look} disabled={looking}>
            {looking ? 'Looking at the card...' : 'Look at the card'}
          </button>
        </>
      )}

      {report && (
        <>
          <p className="saver-total" role="status">
            {report.totalBytes > 0
              ? `Up to ${formatSize(report.totalBytes)} in ${fileCount(report.totalFiles)} could be freed once the archive folder is emptied.`
              : 'Nothing that could be freed was found.'}
          </p>
          <p className="muted">Biggest first. Each file is counted once.</p>

          <ul className="saver-notes muted">
            {report.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>

          <ul className="rows">
            {report.lines.map((line) => (
              <li key={line.id} className="saver-row">
                <div className="saver-head">
                  <span className="row-name">{line.label}</span>
                  <span className="saver-size">{sizeText(line.status, line.bytes, line.files)}</span>
                </div>
                <p className="muted small">
                  {SURENESS[line.sureness]}. Do it in: {line.where}.
                </p>
                {!line.toolId && line.where.startsWith('Games') && (
                  <p>
                    <button type="button" className="link" onClick={() => openPage('games')}>
                      Go to Games
                    </button>
                  </p>
                )}
                {line.toolId && openTool && (
                  <p>
                    <button type="button" className="link" onClick={() => openTool(line.toolId!)}>
                      Go to {line.where.replace('Tools, ', '')}
                    </button>
                  </p>
                )}
                {line.status !== 'found' && <p className="small">{STATUS_TEXT[line.status]}</p>}
                {line.problem && <p className="small">{line.problem}</p>}
              </li>
            ))}
          </ul>

          <button type="button" className="link" onClick={look} disabled={looking}>
            Look again
          </button>
        </>
      )}
    </>
  )
}

export const tool: ToolScreen = {
  id: 'space-saver',
  title: 'Space Saver',
  summary: 'Lists where space could be saved, biggest first, with how sure each one is. Looking changes nothing.',
  group: 'Tidy up',
  Screen
}
