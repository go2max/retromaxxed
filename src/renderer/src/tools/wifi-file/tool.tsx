import { useEffect, useState } from 'react'
import type { ComputerNetwork } from '../../../../core/computer-wifi'
import type { WifiFileState } from '../../../../core/wifi-file'
import type { WifiView } from '../../../../core/wifi-check'
import { WifiBadge } from '../../handheld/WifiBadge'
import type { ToolScreen, ToolScreenProps } from '../index'
import './wifi-file.css'

/** The words for the file on the card. "None" never means the handheld used it: that is only "most likely". */
function fileWords(state: WifiFileState | null): string {
  if (state === null) return 'Reading the card…'
  if (state.kind === 'no-games') return "This card's games folder can't be used. Nothing was read."
  if (state.kind === 'no-tools') return 'This card has no tools folder yet. Start the handheld once with this card first.'
  if (state.kind === 'waiting') return 'Waiting: the file is on the card. The handheld has not used it yet.'
  if (state.kind === 'refused')
    return 'Refused: the handheld could not use the file, so it was renamed to wifikeyfile.txt.nogood. Check the name and password, then write it again.'
  return 'No file is waiting on this card. If you wrote one before, the handheld most likely used it and deleted it.'
}

/** Dots for the password: one for each character, so the length shows but not the text. */
export function dots(length: number): string {
  return '•'.repeat(length)
}

type Step = { kind: 'form' } | { kind: 'preview'; ssid: string; pass: string }

function WifiFile({ driveId, run }: ToolScreenProps) {
  const [file, setFile] = useState<WifiFileState | null>(null)
  const [wifi, setWifi] = useState<WifiView | null>(null)
  const [ssid, setSsid] = useState('')
  const [pass, setPass] = useState('')
  const [step, setStep] = useState<Step>({ kind: 'form' })
  const [reveal, setReveal] = useState(false)
  const [problems, setProblems] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<string | null>(null)
  const [network, setNetwork] = useState<ComputerNetwork | null>(null)

  async function readFile() {
    const result = await run('status')
    setFile(result.ok ? (result.value as WifiFileState) : null)
  }

  useEffect(() => {
    let live = true
    void readFile()
    void window.studio.readWifiCheck(driveId).then((next) => {
      if (live) setWifi(next)
    })
    return () => {
      live = false
    }
    // Reads once for each card. The screen re-reads after each write.
  }, [driveId])

  async function useComputerName() {
    setBusy(true)
    const result = await run('network')
    setBusy(false)
    if (!result.ok) {
      setNetwork({ status: 'unknown', message: "That didn't work. Type the name." })
      return
    }
    const answer = result.value as ComputerNetwork
    setNetwork(answer)
    if (answer.status === 'found') setSsid(answer.name)
  }

  async function preview() {
    setBusy(true)
    setDone(null)
    const result = await run('check', { ssid, pass })
    setBusy(false)
    const found = result.ok ? ((result.value as { problems?: string[] }).problems ?? []) : ["That didn't work. Try again."]
    setProblems(found)
    if (found.length === 0) {
      setReveal(false)
      setStep({ kind: 'preview', ssid, pass })
    }
  }

  async function write(current: { ssid: string; pass: string }) {
    setBusy(true)
    const result = await run('write', { ssid: current.ssid, pass: current.pass })
    setBusy(false)
    // The password leaves the screen's memory once it has been sent.
    setPass('')
    setStep({ kind: 'form' })
    setReveal(false)
    if (!result.ok) {
      setProblems(["That didn't work. Nothing was kept. Check the card is still in, then try again."])
      return
    }
    const value = result.value as { status: string; problems?: string[] }
    if (value.status === 'done') {
      setProblems([])
      setDone('Written. The handheld reads the file at its next start with this card. Check here after that: it will say used, refused, or still waiting.')
      await readFile()
    } else {
      setProblems(value.problems ?? ["That didn't work. Try again."])
    }
  }

  const preview_ = step.kind === 'preview' ? step : null

  return (
    <div className="wifi-file">
      <section className="section" aria-labelledby="wifi-here">
        <h2 id="wifi-here">Wi-Fi on this handheld</h2>
        <WifiBadge driveId={driveId} view={wifi ?? undefined} />
        {wifi?.kind === 'answer' && wifi.state === 'none' && (
          <p className="callout">
            This handheld&apos;s last start found no Wi-Fi. The system still shows its Wi-Fi menu, but a USB Wi-Fi adapter is needed for
            this file to help. Plug one in before you write it.
          </p>
        )}
      </section>

      <section className="section" aria-labelledby="wifi-card">
        <h2 id="wifi-card">The file on this card</h2>
        <p role="status">{fileWords(file)}</p>
      </section>

      <section className="section" aria-labelledby="wifi-write">
        <h2 id="wifi-write">Write the network name and password</h2>
        <p>
          The handheld joins this network at its next start, so you don&apos;t need to type on it. Nothing is saved on this computer.
        </p>
        <p className="callout">
          The password lies readable on the card until the handheld has used it. Anyone who reads the card can read it. Only use a card you
          trust.
        </p>

        {preview_ === null ? (
          <form
            className="wifi-form"
            onSubmit={(event) => {
              event.preventDefault()
              void preview()
            }}
          >
            <label htmlFor="wifi-ssid">Network name</label>
            <input
              id="wifi-ssid"
              type="text"
              value={ssid}
              onChange={(event) => setSsid(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              maxLength={64}
            />
            <div className="inline-actions">
              <button type="button" className="outline" disabled={busy} onClick={() => void useComputerName()}>
                Use this computer&apos;s network name
              </button>
            </div>
            {network && network.status !== 'found' && <p className="muted small">{network.message}</p>}
            {network?.status === 'found' && <p className="muted small">Filled in the name only. Type the password yourself.</p>}

            <label htmlFor="wifi-pass">Password</label>
            <input
              id="wifi-pass"
              type="password"
              value={pass}
              onChange={(event) => setPass(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              maxLength={200}
            />
            <p className="muted small">8 to 63 characters. No double quotes or backslashes: the handheld cannot read them.</p>
            <div className="inline-actions">
              <button type="submit" className="primary" disabled={busy || ssid.trim() === '' || pass === ''}>
                Check and preview
              </button>
            </div>
          </form>
        ) : (
          <div className="wifi-preview" aria-label="Preview before writing">
            <p>
              <span className="wifi-label">Network name</span> {preview_.ssid}
            </p>
            <p>
              <span className="wifi-label">Password</span>{' '}
              <span className="wifi-dots" aria-live="polite">
                {reveal ? preview_.pass : dots(preview_.pass.length)}
              </span>{' '}
              <button type="button" className="outline" aria-pressed={reveal} onClick={() => setReveal(!reveal)}>
                {reveal ? 'Hide' : 'Show'}
              </button>
            </p>
            <p className="muted small">The file goes in the tools folder of this card, as tools/wifikeyfile.txt.</p>
            <div className="inline-actions">
              <button type="button" className="primary" disabled={busy} onClick={() => void write(preview_)}>
                {busy ? 'Writing…' : 'Write the file to this card'}
              </button>
              <button
                type="button"
                className="outline"
                disabled={busy}
                onClick={() => {
                  setStep({ kind: 'form' })
                  setReveal(false)
                }}
              >
                Back
              </button>
            </div>
          </div>
        )}

        {problems.length > 0 && (
          <ul className="wifi-problems" role="alert">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        {done && <p role="status">{done}</p>}
        <p className="muted small">You can undo this in History. Undo removes the file only if it is still the one written.</p>
      </section>
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'wifi-file',
  title: 'Wi-Fi for the handheld',
  summary: 'Writes the network name and password to the card, so the handheld joins Wi-Fi at its next start. Nothing is kept on this computer.',
  group: 'Handheld',
  Screen: WifiFile
}
