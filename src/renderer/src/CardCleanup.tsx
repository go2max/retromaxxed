import { useEffect, useState } from 'react'

/*
 * The Overview's line about Mac leftover files. Asks once, calmly, and never pops up. Before a "yes", the card is only
 * looked at. The choice is kept on this computer and can be changed in the Mac leftover files tool.
 */

type Phase = { kind: 'idle' } | { kind: 'ask'; found: number; note: string | null } | { kind: 'done'; text: string }

function files(count: number): string {
  return count === 1 ? '1 hidden file' : `${count.toLocaleString()} hidden files`
}

export function CardCleanup({ driveId }: { driveId: string }) {
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })

  useEffect(() => {
    let live = true
    setPhase({ kind: 'idle' })
    void (async () => {
      try {
        const choice = await window.studio.cleanupChoice()
        if (choice === 'never') return
        if (choice === 'always') {
          const result = await window.studio.cleanupNow(driveId)
          if (live && result.status === 'done' && result.removed > 0) {
            setPhase({ kind: 'done', text: `Cleared ${files(result.removed)}.` })
          }
          return
        }
        const look = await window.studio.cleanupLook(driveId)
        if (live && look && look.found > 0) setPhase({ kind: 'ask', found: look.found, note: null })
      } catch {
        // Nothing is said when the check can't be made.
      }
    })()
    return () => {
      live = false
    }
  }, [driveId])

  const clean = async (found: number, always: boolean) => {
    if (always) await window.studio.setCleanupChoice('always')
    try {
      const result = await window.studio.cleanupNow(driveId)
      if (result.status === 'busy') {
        setPhase({ kind: 'ask', found, note: 'Something else is using the card. Try again in a moment.' })
      } else if (result.status === 'done' && result.removed > 0) {
        setPhase({ kind: 'done', text: `Cleared ${files(result.removed)}.` })
      } else if (result.status === 'timeout') {
        setPhase({ kind: 'done', text: `Ran out of time. Cleared ${files(result.removed)} so far.` })
      } else if (result.status === 'done') {
        setPhase({ kind: 'idle' })
      } else {
        setPhase({ kind: 'ask', found, note: "Couldn't clear them. Nothing else was changed." })
      }
    } catch {
      setPhase({ kind: 'ask', found, note: "Couldn't clear them. Nothing else was changed." })
    }
  }

  if (phase.kind === 'done') {
    return (
      <p className="muted small" role="status">
        {phase.text}
      </p>
    )
  }
  if (phase.kind !== 'ask') return null

  const { found, note } = phase
  return (
    <section className="callout change-note" aria-label="Hidden files from your computer">
      <p>
        Your computer left {files(found)} on this card. The handheld can show {found === 1 ? 'it' : 'them'} as broken games.{' '}
        Clear {found === 1 ? 'it' : 'them'} now, and each time you use a card?
      </p>
      <p className="muted small">Cleared files are removed for good. History can&apos;t put them back.</p>
      <p>
        <button type="button" className="outline" onClick={() => void clean(found, true)}>
          Yes, keep cards clean
        </button>{' '}
        <button type="button" className="outline" onClick={() => void clean(found, false)}>
          Just this once
        </button>{' '}
        <button
          type="button"
          className="link"
          onClick={async () => {
            await window.studio.setCleanupChoice('never')
            setPhase({ kind: 'idle' })
          }}
        >
          No
        </button>
      </p>
      {note && (
        <p className="muted small" role="status">
          {note}
        </p>
      )}
    </section>
  )
}
