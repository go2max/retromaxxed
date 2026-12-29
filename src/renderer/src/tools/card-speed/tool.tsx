import { useEffect, useState } from 'react'
import type { ToolResult } from '../../../../core/tool-types'
import { problemText, type ToolScreen, type ToolScreenProps } from '../index'
import './tool.css'

/** Shapes the main process sends back. Numbers and words only: the window never sees a path. */
interface Leftover {
  id: string
  megabytes: number
  files: number
}

interface Ready {
  previewId: string
  testMegabytes: number
  smallFiles: number
  freeMegabytes: number
  freeAfterMegabytes: number
  readSkipsCache: boolean
}

type Value = Record<string, unknown>

type View = { kind: 'start' } | { kind: 'preview'; ready: Ready } | { kind: 'running' } | { kind: 'result'; lines: string[]; heading: string; tone: 'ok' | 'fail'; extra?: string }

function speed(mbPerSecond: number): string {
  return mbPerSecond >= 100 ? `${Math.round(mbPerSecond)} MB per second` : `${mbPerSecond.toFixed(1)} MB per second`
}

const STOP_TEXT: Record<string, string> = {
  cancelled: 'Stopped.',
  full: 'The card filled up during the test, so there is no result. The test files were removed.',
  'read-only': 'This card is locked (read-only), so nothing was written and there is no result.',
  'card-gone': 'The card was taken out during the test, so there is no result. Put it back in and test again.',
  error: 'The card gave an error during the test, so there is no result. Try another card reader, then test again.'
}

const CAPACITY_POINTER = "To check whether a card's size is real, use Is this card's size real?"
const READER_NOTE = 'The card reader and the USB port also limit these speeds. The numbers are for this card in this reader and port.'

/** The result in plain words. A mismatch is a failure and shows no speed. Nothing here says the card is genuine or healthy. */
function resultFor(value: Value): Extract<View, { kind: 'result' }> {
  const leftoverNote =
    typeof value.leftoverCount === 'number' && value.leftoverCount > 0
      ? 'Some test files could not be removed. You will be offered to remove them the next time you open this test.'
      : undefined
  if (value.status === 'done') {
    const lines: string[] = []
    const readMBps = typeof value.readMBps === 'number' ? value.readMBps : null
    const writeMBps = typeof value.writeMBps === 'number' ? value.writeMBps : 0
    const megabytes = typeof value.testMegabytes === 'number' ? value.testMegabytes : 0
    const small = value.small as { files: number; writeSeconds: number; deleteSeconds: number } | null
    lines.push(
      readMBps !== null
        ? `Reading: ${speed(readMBps)}.`
        : "Read speed can't be measured fairly on this computer. Its cache would answer, so the number would be too high."
    )
    if (small) {
      lines.push(
        `${small.files} small files: written in ${small.writeSeconds.toFixed(1)} seconds, deleted in ${small.deleteSeconds.toFixed(1)} seconds.`
      )
    } else {
      lines.push('The small-file test was left out, because its files could not all be made and removed safely.')
    }
    lines.push(
      readMBps !== null
        ? `All ${megabytes} MB was read back and matched.`
        : `All ${megabytes} MB was read back and matched, through this computer's cache. That does not show the card kept the data.`
    )
    lines.push(READER_NOTE)
    lines.push(`This shows speed and any errors in the part of the card tested. It does not show that the card is genuine or healthy. ${CAPACITY_POINTER}`)
    return {
      kind: 'result',
      heading: `Writing: ${speed(writeMBps)}`,
      tone: 'ok',
      lines: leftoverNote ? [...lines, leftoverNote] : lines
    }
  }
  if (value.status === 'mismatch') {
    const reason = value.reason === 'size' ? 'The card gave back a file of a different size.' : `Starting at about ${value.firstBadMegabytes} MB, ${value.badChunks} of ${value.chunks} MB did not match what was written.`
    return {
      kind: 'result',
      heading: 'The card gave back different data.',
      tone: 'fail',
      lines: [
        `${reason} This is a failure, so no speed is shown.`,
        'Try another card reader before blaming the card, then test again.',
        CAPACITY_POINTER
      ].concat(leftoverNote ? [leftoverNote] : [])
    }
  }
  const reason = typeof value.reason === 'string' ? value.reason : 'error'
  return {
    kind: 'result',
    heading: 'No result.',
    tone: 'fail',
    lines: [STOP_TEXT[reason] ?? STOP_TEXT.error!].concat(leftoverNote ? [leftoverNote] : [])
  }
}

function CardSpeedScreen({ driveId, run, cancel, progress }: ToolScreenProps) {
  const [view, setView] = useState<View>({ kind: 'start' })
  const [leftovers, setLeftovers] = useState<Leftover[]>([])
  const [notice, setNotice] = useState<string | null>(null)

  const loadLeftovers = async () => {
    const result = await run('status')
    if (!result.ok) return
    const list = (result.value as { leftovers?: unknown })?.leftovers
    setLeftovers(Array.isArray(list) ? (list as Leftover[]) : [])
  }
  // The card changes when the person changes it, so look again each time the screen opens.
  useEffect(() => {
    void loadLeftovers()
  }, [driveId])

  const showPreview = async () => {
    setNotice(null)
    const result: ToolResult = await run('preview')
    if (!result.ok) return setNotice(problemText(result))
    const value = result.value as Value
    if (value.status !== 'ready') return setNotice(typeof value.reason === 'string' ? value.reason : problemText({ ok: false, reason: 'failed' }))
    setView({ kind: 'preview', ready: value as unknown as Ready })
  }

  const startTest = async (previewId: string) => {
    setView({ kind: 'running' })
    const result: ToolResult = await run('start', { previewId })
    if (!result.ok) {
      setView({ kind: 'result', heading: 'No result.', tone: 'fail', lines: [problemText(result)] })
    } else if ((result.value as Value).status === 'refused') {
      setView({ kind: 'start' })
      setNotice(String((result.value as Value).reason))
    } else {
      setView(resultFor(result.value as Value))
    }
    void loadLeftovers()
  }

  const removeLeftover = async (id: string) => {
    setNotice(null)
    const result: ToolResult = await run('removeLeftover', { id })
    if (!result.ok) return setNotice(problemText(result))
    const value = result.value as Value
    if (value.complete === true) setNotice('The test files were removed.')
    else if (value.status === 'refused') setNotice(String(value.reason))
    else setNotice('Some test files could not be removed. Check the card is still in and try again.')
    void loadLeftovers()
  }

  const leftoverBox = leftovers.map((left) => (
    <section key={left.id} className="speed-note" aria-label="Test files left on this card">
      <p>
        A speed test stopped before it finished and left {left.files} test files on this card, about {left.megabytes} MB.
      </p>
      <p>
        <button type="button" className="outline" onClick={() => void removeLeftover(left.id)}>
          Remove the test files
        </button>
      </p>
    </section>
  ))

  if (view.kind === 'running') {
    const done = progress?.done ?? 0
    const total = progress?.total ?? 0
    const phase = total > 0 && done <= total / 2 ? 'Writing the test file' : total > 0 ? 'Reading it back' : 'Starting'
    return (
      <section className="speed-screen" aria-live="polite">
        <p>
          {phase}
          {total > 0 ? ` (${Math.floor((done / total) * 100)}%)` : ''}.
        </p>
        {total > 0 && (
          <progress className="speed-progress" value={done} max={total} aria-label={phase} />
        )}
        <p>
          <button type="button" className="outline" onClick={cancel}>
            Cancel
          </button>
        </p>
      </section>
    )
  }

  if (view.kind === 'preview') {
    const { ready } = view
    return (
      <section className="speed-screen">
        <p>The test will:</p>
        <ul className="speed-list">
          <li>Write one temporary file of {ready.testMegabytes} MB to the card, in a new folder with a random name.</li>
          <li>Read it back and compare every byte.</li>
          <li>Write {ready.smallFiles} small files of 4 KB, then delete them.</li>
          <li>Remove its own files and folder afterwards, even if you stop it.</li>
          <li>Add a line to the repair ledger on the card, in rk3326-studio/repairs.txt.</li>
        </ul>
        <p className="muted small">
          Free space now: {ready.freeMegabytes} MB. After the test, at least {ready.freeAfterMegabytes} MB stays free. Files already on
          the card are not touched.
        </p>
        {!ready.readSkipsCache && (
          <p className="muted small">
            This computer can't skip its cache, so read speed can't be measured fairly here. Every byte is still compared.
          </p>
        )}
        <p className="inline-actions">
          <button type="button" className="primary" onClick={() => void startTest(ready.previewId)}>
            Start the test
          </button>
          <button type="button" className="link" autoFocus onClick={() => setView({ kind: 'start' })}>
            Back
          </button>
        </p>
      </section>
    )
  }

  if (view.kind === 'result') {
    return (
      <section className="speed-screen">
        <h3 className={view.tone === 'fail' ? 'speed-head fail' : 'speed-head'}>{view.heading}</h3>
        {view.lines.map((line) => (
          <p key={line}>{line}</p>
        ))}
        <p>
          <button type="button" className="link" onClick={() => setView({ kind: 'start' })}>
            Test again
          </button>
        </p>
        {leftoverBox}
      </section>
    )
  }

  return (
    <section className="speed-screen">
      {leftoverBox}
      <p>
        This writes one temporary file of up to 256 MB to the free space on the card, reads it back and checks every byte. It also
        writes and deletes 100 small files. It takes a minute or two, and your files on the card are not touched.
      </p>
      <p className="muted small">{CAPACITY_POINTER}</p>
      {notice && <p className="speed-notice" role="status">{notice}</p>}
      <p>
        <button type="button" className="primary" onClick={() => void showPreview()}>
          See what the test will do
        </button>
      </p>
    </section>
  )
}

export const tool: ToolScreen = {
  id: 'card-speed',
  title: 'How fast is this card?',
  summary: 'A short speed check. It writes a test file, reads it back, and times both.',
  group: 'Check and repair',
  Screen: CardSpeedScreen
}
