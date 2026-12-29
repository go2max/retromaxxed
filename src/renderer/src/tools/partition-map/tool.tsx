import { useEffect, useState } from 'react'
import type { PartitionMap } from '../../../../core/partition-map'
import { formatSize } from '../../format'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

/*
 * Types only from core/partition-map: that file reads files, and the window must never load it.
 * The window never sees a path. A card copy is picked on the computer; only its map comes back.
 */

/** Smallest width a part is drawn at, so a tiny part is still a visible block. The table always has the exact size. */
const MIN_BLOCK_PX = 6

type Shown = PartitionMap | { status: 'refused'; message: string } | { status: 'nothing-chosen' } | null

const FAILURES: Record<'busy' | 'card-gone' | 'cancelled' | 'failed', string> = {
  busy: 'Something else is using the card. Wait for it to finish, then try again.',
  'card-gone': 'The card was taken out. Put it back in and try again.',
  cancelled: 'Stopped. Nothing was changed.',
  failed: 'That didn\u2019t work. Try again.'
}

function percent(bytes: number, of: number): string {
  if (of <= 0) return '0%'
  return `${((bytes / of) * 100).toFixed(2)}%`
}

function Bar({ map }: { map: Extract<PartitionMap, { status: 'map' }> }) {
  return (
    <div className="pmap-bar" aria-hidden="true">
      {map.items.map((item, index) => {
        const width = percent(item.sizeBytes, map.cardBytes)
        const className = item.kind === 'part' ? `pmap-block pmap-${item.role}` : 'pmap-block pmap-gap'
        return <div key={index} className={className} style={{ width, minWidth: MIN_BLOCK_PX }} />
      })}
    </div>
  )
}

function Legend() {
  return (
    <ul className="pmap-legend" aria-hidden="true">
      <li><span className="pmap-swatch pmap-start-up" /> Start-up</li>
      <li><span className="pmap-swatch pmap-system" /> System</li>
      <li><span className="pmap-swatch pmap-games" /> Games</li>
      <li><span className="pmap-swatch pmap-unknown" /> Unknown</li>
      <li><span className="pmap-swatch pmap-gap" /> Space not in a part</li>
    </ul>
  )
}

export function MapView({ map }: { map: Extract<PartitionMap, { status: 'map' }> }) {
  return (
    <section aria-labelledby="pmap-heading">
      <h3 id="pmap-heading">{map.source === 'card-copy' ? 'The copy\u2019s parts' : 'The card\u2019s parts'}</h3>
      <p className="muted small">
        {map.source === 'card-copy'
          ? 'From the partition table in the copy. Starts and gaps are exact.'
          : 'From the computer\u2019s list of parts. It does not say where each part starts, so gaps can\u2019t be seen.'}
      </p>
      <Bar map={map} />
      <Legend />
      <p className="muted small">
        Drawn to scale. Tiny parts are drawn a few pixels wide so they can be seen; the table has the exact sizes.
      </p>

      <table className="pmap-table">
        <caption className="sr-only">The card&rsquo;s parts in order, with size, format and what each is for</caption>
        <thead>
          <tr>
            <th scope="col">Part</th>
            <th scope="col">Starts at</th>
            <th scope="col">Size</th>
            <th scope="col">Format</th>
            <th scope="col">Name on the card</th>
            <th scope="col">What it is for</th>
          </tr>
        </thead>
        <tbody>
          {map.items.map((item, index) =>
            item.kind === 'part' ? (
              <tr key={index}>
                <th scope="row">{item.name}</th>
                <td className="pmap-num">{item.startByte === null ? 'Not listed' : formatSize(item.startByte)}</td>
                <td className="pmap-num">{formatSize(item.sizeBytes)}</td>
                <td>{item.format}</td>
                <td>{item.label === '' ? 'No name' : item.label}</td>
                <td>{item.roleText}</td>
              </tr>
            ) : (
              <tr key={index} className="pmap-gap-row">
                <th scope="row">{item.name}</th>
                <td className="pmap-num">{item.startByte === null ? 'Not listed' : formatSize(item.startByte)}</td>
                <td className="pmap-num">{formatSize(item.sizeBytes)}</td>
                <td>Free space</td>
                <td>None</td>
                <td>{item.note}</td>
              </tr>
            )
          )}
        </tbody>
      </table>

      {map.notes.map((note) => (
        <p key={note} className="muted small">{note}</p>
      ))}
    </section>
  )
}

function Screen({ run }: ToolScreenProps) {
  const [shown, setShown] = useState<Shown>(null)
  const [running, setRunning] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  async function look(action: 'mapOfCard' | 'mapOfCopy') {
    setRunning(true)
    setFailure(null)
    const result = await run(action)
    setRunning(false)
    if (!result.ok) {
      setShown(null)
      setFailure(FAILURES[result.reason])
      return
    }
    setShown(result.value as Shown)
  }

  useEffect(() => {
    void look('mapOfCard')
    // Runs once, when the screen opens. Looking again is a button.
  }, [])

  return (
    <div className="pmap-tool">
      <div className="pmap-actions">
        <button type="button" className="primary" disabled={running} onClick={() => void look('mapOfCard')}>
          Look at this card again
        </button>
        <button type="button" className="outline" disabled={running} onClick={() => void look('mapOfCopy')}>
          Open a copy of a card (.img)
        </button>
      </div>
      <p className="muted small">Looking only. Nothing on the card or in the copy changes.</p>

      {running && <p role="status">Reading the parts&hellip;</p>}
      {failure && <p role="alert">{failure}</p>}

      {shown?.status === 'map' && <MapView map={shown} />}
      {shown?.status === 'couldnt-read' && (
        <section aria-labelledby="pmap-fail">
          <h3 id="pmap-fail">Couldn&rsquo;t read it</h3>
          <p>{shown.reason}</p>
          <p className="muted small">Nothing was changed. The card is the same as before.</p>
        </section>
      )}
      {shown?.status === 'refused' && <p role="alert">{shown.message}</p>}
      {shown?.status === 'nothing-chosen' && <p className="muted">No copy was chosen.</p>}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'partition-map',
  title: 'Map of the card',
  summary: 'See the card\u2019s parts in order, to scale, with their sizes, what each is for and any free space.',
  group: 'Check and repair',
  Screen
}
