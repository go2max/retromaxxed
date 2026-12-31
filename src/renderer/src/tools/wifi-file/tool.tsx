import { useEffect, useRef, useState } from 'react'
import type { ComputerNetwork } from '../../../../core/computer-wifi'
import { fillIfUntyped } from '../../../../core/help-level'
import { networkNameFill, shouldResetFill, type FilledValue } from '../../../../core/wifi-fill'
import { useHelpLevel } from '../../help-level/useHelpLevel'
import type { KeptList, KeptView } from '../../../../core/known-networks'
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

/** Words for the kept list. Never a password, and never "empty" when the list could not be read. */
function keptWords(list: KeptList | null): string {
  if (list === null) return 'Reading the kept networks…'
  if (list.status === 'unreadable') return list.message
  if (list.status === 'none') return 'No networks are kept on this computer.'
  return 'Kept on this computer, newest used first. The passwords are not shown here.'
}

function lastUsed(time: number): string {
  return new Date(time).toLocaleDateString()
}

type Step = { kind: 'form' } | { kind: 'preview'; ssid: string; pass: string; knownId: string | null; fromToken: string | null; keptName: string | null }
type FromComputer = { name: string; token: string }

/** The one sentence shown while this computer's password is read. */
export const READ_SENTENCE =
  "This reads the Wi-Fi password this computer already has; on a Mac, macOS shows its own password window first. Nothing is shown here, and nothing is kept unless you tick the box."
type Confirm = { kind: 'one'; id: string } | { kind: 'all' } | null

function WifiFile({ driveId, run }: ToolScreenProps) {
  const [file, setFile] = useState<WifiFileState | null>(null)
  const [wifi, setWifi] = useState<WifiView | null>(null)
  const [known, setKnown] = useState<KeptList | null>(null)
  const [ssid, setSsid] = useState('')
  const [pass, setPass] = useState('')
  const [chosen, setChosen] = useState<KeptView | null>(null)
  const [keep, setKeep] = useState(false)
  const [step, setStep] = useState<Step>({ kind: 'form' })
  const [reveal, setReveal] = useState(false)
  const [problems, setProblems] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<string | null>(null)
  const [network, setNetwork] = useState<ComputerNetwork | null>(null)
  const [confirm, setConfirm] = useState<Confirm>(null)
  const [fromComputer, setFromComputer] = useState<FromComputer | null>(null)
  const [reading, setReading] = useState(false)
  const [needName, setNeedName] = useState<string | null>(null)
  // The name is filled in only in "Do it for me". Once the person types a name, the filled one is never used.
  const { level } = useHelpLevel()
  const [nameTyped, setNameTyped] = useState(false)
  const [nameFilled, setNameFilled] = useState<FilledValue | null>(null)
  const lastCard = useRef<string | null>(null)

  async function readFile() {
    const result = await run('status')
    setFile(result.ok ? (result.value as WifiFileState) : null)
  }

  async function readKnown() {
    const result = await run('known')
    setKnown(result.ok ? (result.value as KeptList) : { status: 'unreadable', networks: [], keepProblem: null, message: "The kept networks couldn't be read." })
  }

  useEffect(() => {
    let live = true
    // A new card starts with nothing typed and nothing filled in from the last one.
    if (shouldResetFill(lastCard.current, driveId)) {
      lastCard.current = driveId
      setNameTyped(false)
      setNameFilled(null)
      setSsid('')
      setChosen(null)
    }
    void readFile()
    void readKnown()
    void window.studio.readWifiCheck(driveId).then((next) => {
      if (live) setWifi(next)
    })
    return () => {
      live = false
    }
    // Reads once for each card. The screen re-reads after each write.
  }, [driveId])

  // Both ways, once the question is answered: fill in the name this computer is on, once per card, and only while the person has typed nothing.
  useEffect(() => {
    if (level === null || nameTyped) return
    let live = true
    void run('network').then((result) => {
      if (!live || !result.ok) return
      const fill = networkNameFill(result.value as ComputerNetwork)
      if (fill === null) return
      setNameFilled(fill)
      setSsid((current) => fillIfUntyped(current, fill.value, nameTyped))
    })
    return () => {
      live = false
    }
    // Runs for each card once the answer is known. The person's typing stops it from being filled in later.
  }, [driveId, level])

  async function fromThisComputer(name?: string) {
    setBusy(true)
    setReading(true)
    setDone(null)
    setProblems([])
    setNeedName(null)
    const result = await run('fromComputer', name === undefined ? {} : { name })
    setReading(false)
    setBusy(false)
    if (!result.ok) {
      setProblems(["That didn't work. Nothing was changed. Type the password yourself."])
      return
    }
    const value = result.value as { status: string; name?: string; token?: string; message?: string }
    if (value.status === 'filled' && value.name && value.token) {
      unpick()
      setFromComputer({ name: value.name, token: value.token })
      setSsid(value.name)
      setNameTyped(true)
      setDone(`Filled in from this computer: the network name is ${value.name}. The password is not shown here.`)
    } else if (value.status === 'needs-name') {
      setNeedName(value.message ?? 'Type the network name, then press the button again.')
    } else {
      setProblems([value.message ?? "That didn't work. Nothing was changed."])
    }
  }

  function pickKept(network: KeptView) {
    setFromComputer(null)
    setChosen(network)
    setSsid(network.name)
    setPass('')
    setKeep(false)
    setProblems([])
    setDone(null)
  }

  function unpick() {
    setChosen(null)
    setPass('')
  }

  async function useComputerName() {
    setFromComputer(null)
    setBusy(true)
    const result = await run('network')
    setBusy(false)
    if (!result.ok) {
      setNetwork({ status: 'unknown', message: "That didn't work. Type the name." })
      return
    }
    const answer = result.value as ComputerNetwork
    setNetwork(answer)
    if (answer.status === 'found') {
      unpick()
      setSsid(answer.name)
    }
  }

  async function preview() {
    setBusy(true)
    setDone(null)
    const args = chosen ? { knownId: chosen.id } : fromComputer ? { computerToken: fromComputer.token } : { ssid, pass }
    const result = await run('check', args)
    setBusy(false)
    const found = result.ok ? ((result.value as { problems?: string[] }).problems ?? []) : ["That didn't work. Try again."]
    setProblems(found)
    if (found.length === 0) {
      setReveal(false)
      setStep({
        kind: 'preview',
        ssid: chosen ? chosen.name : fromComputer ? fromComputer.name : ssid,
        pass,
        knownId: chosen ? chosen.id : null,
        fromToken: fromComputer ? fromComputer.token : null,
        keptName: chosen ? chosen.name : null
      })
    }
  }

  async function write(current: Extract<Step, { kind: 'preview' }>) {
    setBusy(true)
    const args = current.knownId
      ? { knownId: current.knownId }
      : current.fromToken
        ? { computerToken: current.fromToken, keep }
        : { ssid: current.ssid, pass: current.pass, keep }
    const result = await run('write', args)
    setBusy(false)
    // The password leaves the screen's memory once it has been sent.
    setPass('')
    setStep({ kind: 'form' })
    setReveal(false)
    if (!result.ok) {
      setProblems(["That didn't work. Nothing was kept. Check the card is still in, then try again."])
      return
    }
    const value = result.value as { status: string; problems?: string[]; keep?: string; keepWhy?: string | null }
    if (value.status === 'done') {
      setProblems([])
      const keepLine =
        value.keep === 'kept'
          ? ' The network is kept on this computer.'
          : value.keep === 'not-kept' && value.keepWhy
            ? ` It is not kept on this computer: ${value.keepWhy}`
            : ''
      setDone(`Written. The handheld reads the file at its next start with this card. Check here after that: it will say used, refused, or still waiting.${keepLine}`)
      setChosen(null)
      setFromComputer(null)
      setKeep(false)
      await readFile()
      await readKnown()
    } else {
      setProblems(value.problems ?? ["That didn't work. Try again."])
    }
  }

  async function forget(target: Confirm) {
    if (target === null) return
    setBusy(true)
    const result = target.kind === 'all' ? await run('forgetAll') : await run('forget', { knownId: target.id })
    setBusy(false)
    setConfirm(null)
    if (!result.ok) setProblems(["The kept networks couldn't be changed. Nothing was forgotten. Try again."])
    if (chosen && target.kind === 'all') unpick()
    if (chosen && target.kind === 'one' && chosen.id === target.id) unpick()
    await readKnown()
  }

  const preview_ = step.kind === 'preview' ? step : null
  const keepBlocked = known?.keepProblem ?? null
  const keptList = known?.status === 'ok' ? known.networks : []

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

      <section className="section" aria-labelledby="wifi-kept">
        <h2 id="wifi-kept">Kept networks</h2>
        <p role="status">{keptWords(known)}</p>
        {known?.status === 'unreadable' && <p className="muted small">Nothing was forgotten or changed.</p>}
        {keptList.length > 0 && (
          <ul className="wifi-kept-list" aria-label="Kept networks">
            {keptList.map((n) => (
              <li key={n.id} className="wifi-kept-row">
                <span className="wifi-kept-name">{n.name}</span>
                <span className="muted small">Last used {lastUsed(n.lastUsed)}</span>
                <span className="inline-actions">
                  <button type="button" className="outline" disabled={busy || preview_ !== null} onClick={() => pickKept(n)}>
                    Use for the next card
                  </button>
                  {confirm?.kind === 'one' && confirm.id === n.id ? (
                    <>
                      <button type="button" className="primary" disabled={busy} onClick={() => void forget(confirm)}>
                        Yes, forget {n.name}
                      </button>
                      <button type="button" className="outline" disabled={busy} onClick={() => setConfirm(null)}>
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button type="button" className="outline" disabled={busy} onClick={() => setConfirm({ kind: 'one', id: n.id })}>
                      Forget
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
        {(keptList.length > 1 || known?.status === 'unreadable') && (
          <div className="inline-actions">
            {confirm?.kind === 'all' ? (
              <>
                <button type="button" className="primary" disabled={busy} onClick={() => void forget(confirm)}>
                  {known?.status === 'unreadable' ? 'Yes, forget all kept networks' : `Yes, forget all ${keptList.length} networks`}
                </button>
                <button type="button" className="outline" disabled={busy} onClick={() => setConfirm(null)}>
                  Cancel
                </button>
              </>
            ) : (
              <button type="button" className="outline" disabled={busy} onClick={() => setConfirm({ kind: 'all' })}>
                Forget all
              </button>
            )}
          </div>
        )}
      </section>

      <section className="section" aria-labelledby="wifi-write">
        <h2 id="wifi-write">Write the network name and password</h2>
        <p>
          The handheld joins this network at its next start, so you don&apos;t need to type on it. Nothing is saved on this computer unless you
          tick the box below.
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
              onChange={(event) => {
                setSsid(event.target.value)
                setNameTyped(true)
                if (chosen) unpick()
                // The password read for the old name can't be used for a new one.
                setFromComputer(null)
              }}
              autoComplete="off"
              spellCheck={false}
              maxLength={64}
            />
            {nameFilled !== null && !nameTyped && ssid === nameFilled.value && (
              <p className="muted small">
                {nameFilled.reason} Type the password yourself.
              </p>
            )}
            <div className="inline-actions">
              <button type="button" className="outline" disabled={busy || chosen !== null} onClick={() => void useComputerName()}>
                Use this computer&apos;s network name
              </button>
            </div>
            {network && network.status !== 'found' && <p className="muted small">{network.message}</p>}
            {network?.status === 'found' && <p className="muted small">Filled in the name only. Type the password yourself.</p>}

            <div className="wifi-from-computer">
              <h3>From this computer</h3>
              <p className="muted small">Takes the password this computer already has for its Wi-Fi. Only when you press the button, each time.</p>
              <div className="inline-actions">
                <button type="button" className="outline" disabled={busy || chosen !== null} onClick={() => void fromThisComputer()}>
                  Use this computer&apos;s Wi-Fi
                </button>
              </div>
              {reading && <p role="status">{READ_SENTENCE}</p>}
              {needName && (
                <>
                  <p className="muted small">{needName}</p>
                  {keptList.length > 0 && (
                    <ul className="wifi-kept-list" aria-label="Names this computer knows">
                      {keptList.map((n) => (
                        <li key={n.id}>
                          <button type="button" className="outline" disabled={busy} onClick={() => void fromThisComputer(n.name)}>
                            Read the password for {n.name}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
              <p className="muted small">Not tried on a real Mac or Windows PC yet.</p>
            </div>

            {fromComputer ? (
              <p className="muted small">Filled in from this computer. The password is not shown here.</p>
            ) : chosen ? (
              <p className="muted small">Kept on this computer. The password is filled in when you write. It is not shown here.</p>
            ) : (
              <>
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
              </>
            )}

            {!chosen && (
              <div className="wifi-keep">
                <label className="wifi-keep-label">
                  <input
                    type="checkbox"
                    checked={keep}
                    disabled={keepBlocked !== null}
                    onChange={(event) => setKeep(event.target.checked)}
                  />{' '}
                  Keep this network on this computer
                </label>
                {keepBlocked ? (
                  <p className="muted small">{keepBlocked}</p>
                ) : (
                  <p className="muted small">Kept encrypted by this computer&apos;s own key store, so the next card needs no typing.</p>
                )}
              </div>
            )}

            {!busy && ssid.trim() === '' && <p className="muted small">Type the network name first.</p>}
            {!busy && ssid.trim() !== '' && chosen === null && fromComputer === null && pass === '' && (
              <p className="muted small">Type the password, or use this computer&apos;s Wi-Fi above.</p>
            )}
            <div className="inline-actions">
              <button
                type="submit"
                className="primary"
                disabled={busy || ssid.trim() === '' || (chosen === null && fromComputer === null && pass === '')}
              >
                Check and preview
              </button>
              {chosen && (
                <button type="button" className="outline" disabled={busy} onClick={unpick}>
                  Type a password instead
                </button>
              )}
            </div>
          </form>
        ) : (
          <div className="wifi-preview" aria-label="Preview before writing">
            <p>
              <span className="wifi-label">Network name</span> {preview_.ssid}
            </p>
            {preview_.knownId ? (
              <p>
                <span className="wifi-label">Password</span> Kept on this computer. Hidden.
              </p>
            ) : preview_.fromToken ? (
              <p>
                <span className="wifi-label">Password</span> Filled in from this computer. Hidden.
              </p>
            ) : (
              <p>
                <span className="wifi-label">Password</span>{' '}
                <span className="wifi-dots" aria-live="polite">
                  {reveal ? preview_.pass : dots(preview_.pass.length)}
                </span>{' '}
                <button type="button" className="outline" aria-pressed={reveal} onClick={() => setReveal(!reveal)}>
                  {reveal ? 'Hide' : 'Show'}
                </button>
              </p>
            )}
            {!preview_.knownId && keep && <p className="muted small">It will be kept on this computer after the file is written.</p>}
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
  summary: 'Writes the network name and password to the card, so the handheld joins Wi-Fi at its next start. Kept networks are optional.',
  group: 'Handheld',
  Screen: WifiFile
}
