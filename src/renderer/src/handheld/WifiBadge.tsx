import { useEffect, useState } from 'react'
import { wifiWord, type HandheldWifi, type WifiView } from '../../../core/wifi-check'
import './wifi-badge.css'

/** The shape, word and colour for each answer. The word is always there, so colour is never the only sign. */
const SHAPE: Record<HandheldWifi, string> = { 'built-in': 'dot', adapter: 'dot', none: 'square', unknown: 'ring' }
const TONE: Record<HandheldWifi, string> = { 'built-in': 'good', adapter: 'good', none: 'bad', unknown: 'neutral' }

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "28 Dec 2026", from the YYYY-MM-DD part of the time the handheld wrote (UTC). */
export function dayText(day: string): string {
  const [y, m, d] = day.split('-').map(Number)
  const date = new Date(Date.UTC(y!, m! - 1, d!))
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}, ${DAYS[date.getUTCDay()]}`
}

/** The words for a view. Pure, so the tests can read what the person sees. */
export function wifiLines(view: WifiView): { word: string; state: HandheldWifi | 'not-checked' | 'unreadable'; lines: string[] } {
  if (view.kind === 'not-checked') {
    return {
      word: 'Not checked yet',
      state: 'not-checked',
      lines: ['Start the handheld once with this card. It checks for Wi-Fi when it starts.']
    }
  }
  if (view.kind === 'unreadable') {
    return {
      word: "Couldn't read the check",
      state: 'unreadable',
      lines: ['The file the handheld wrote can\u2019t be read. Start the handheld again to check.']
    }
  }
  const lines: string[] = []
  const word = wifiWord(view.state)
  if (!view.certain) {
    lines.push(
      view.staleReason === 'no-start-time'
        ? `Checked on ${dayText(view.day)}. This card's last start is not known, so this may be out of date.`
        : `Checked on ${dayText(view.day)}, before this card's last start. Start the handheld again to check.`
    )
  } else {
    lines.push(`Checked on ${dayText(view.day)}.`)
  }
  if (view.state === 'none') lines.push('Wi-Fi settings are folded away on the handheld. A USB Wi-Fi adapter can still be plugged in later.')
  if (view.state === 'unknown') lines.push('The handheld could not look at its wireless devices. This is not the same as no Wi-Fi.')
  if (view.model) lines.push(`Checked by: ${view.model}. It came from the last handheld that started with this card.`)
  return { word, state: view.state, lines }
}

/** Shows whether the handheld has Wi-Fi. Reads only; the answer comes from the card. */
export function WifiBadge({ driveId, view: given }: { driveId: string; view?: WifiView }) {
  const [view, setView] = useState<WifiView | null>(given ?? null)
  useEffect(() => {
    if (given) return
    let live = true
    void window.studio.readWifiCheck(driveId).then((next) => {
      if (live) setView(next ?? { kind: 'not-checked' })
    })
    return () => {
      live = false
    }
  }, [driveId, given])
  if (view === null) return null
  const shown = wifiLines(view)
  return (
    <section className="wifi-badge" aria-label="Wi-Fi on this handheld">
      <p className="wifi-line">
        <span className="wifi-mark" data-shape={shown.state === 'not-checked' || shown.state === 'unreadable' ? 'hollow' : SHAPE[shown.state as HandheldWifi]} data-tone={shown.state === 'not-checked' || shown.state === 'unreadable' ? 'neutral' : TONE[shown.state as HandheldWifi]} aria-hidden="true" />
        <strong>{shown.word}</strong>
      </p>
      {shown.lines.map((line) => (
        <p key={line} className="muted small">
          {line}
        </p>
      ))}
    </section>
  )
}
