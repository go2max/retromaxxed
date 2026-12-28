import { useEffect, useState } from 'react'
import type { ComputerView } from '../../../../core/ssh-switch'
import type { Need, StatusResult } from '../../../../core/ssh-switch-flow'
import type { ToolScreen, ToolScreenProps } from '../index'
import './ssh-switch.css'

/** Plain words for each state. Never claims more than the answer says. */
export function stateWords(view: ComputerView | null): string {
  if (view === null) return 'Reading the card…'
  if (view.kind === 'off') return 'Off.'
  if (view.kind === 'asked') return view.wish === 'on' ? 'Asked to turn on. Waiting for the handheld to start.' : 'Asked to turn off. Waiting for the handheld to start.'
  if (view.kind === 'on') return `The handheld says this computer may connect: on, as of ${view.day}.`
  if (view.kind === 'off-confirmed') return `The handheld says this computer may not connect: off, as of ${view.day}.`
  if (view.kind === 'could-not') return 'SSH could not be set up on the handheld. Read the needs below.'
  if (view.kind === 'unreadable') return "Couldn't read the handheld's answer. Nothing is assumed."
  return `Connected to ${view.address}.`
}

/** Shown in the window only. The app never puts it on the card. */
type Pending = { kind: 'none' } | { kind: 'confirm-on' } | { kind: 'confirm-forget' }

export const SSH_CONFIRM_ITEMS = [
  'This computer can then do anything on the handheld. The user ark has full rights.',
  'Anyone who can use this computer account can use it too.',
  'Logging in with a password stops while it is on.',
  'Other keys on the handheld keep working.',
  'Only use it on a network you trust.'
]

function SshSwitch({ driveId, run }: ToolScreenProps) {
  const [status, setStatus] = useState<StatusResult | null>(null)
  const [pending, setPending] = useState<Pending>({ kind: 'none' })
  const [tick, setTick] = useState(false)
  const [address, setAddress] = useState('')
  const [compare, setCompare] = useState<{ address: string; shortCode: string; matched: boolean } | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [helperAsk, setHelperAsk] = useState(true)

  async function read() {
    const result = await run('status')
    if (result.ok) setStatus(result.value as StatusResult)
    else setMessage("Couldn't read this card's state. Nothing was changed.")
  }

  useEffect(() => {
    void read()
    // Reads again for each card. Writes call read() again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driveId])

  async function act(action: string, args?: unknown): Promise<boolean> {
    setBusy(true)
    const result = await run(action, args)
    setBusy(false)
    if (!result.ok) {
      setMessage(result.reason === 'busy' ? 'Something else is using the card. Try again in a moment.' : 'That did not work. Nothing else was changed.')
      return false
    }
    const value = result.value as { ok?: boolean; message?: string; stage?: string; shortCode?: string; address?: string; matched?: boolean }
    if (value && value.ok === false) setMessage(value.message ?? 'That did not work.')
    else if (value && value.stage === 'stop') setMessage(value.message ?? 'That did not work.')
    else setMessage(null)
    if (value && value.stage === 'compare' && value.shortCode && value.address) {
      setCompare({ address: value.address, shortCode: value.shortCode, matched: value.matched === true })
    }
    if (value && value.stage === 'connected') setCompare(null)
    await read()
    return true
  }

  async function copy(text: string) {
    await navigator.clipboard.writeText(text)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }

  const view = status?.view ?? null
  const needs: Need[] = status?.needs ?? []
  const helperMissing = needs.some((n) => n.id === 'app' && n.ok === false)

  return (
    <div className="ssh-switch">
      <h2>Let this computer connect (SSH)</h2>
      <p className="ssh-line">Lets this computer reach the handheld over SSH, with a key, so you can use a terminal on the handheld.</p>

      <section className="ssh-block" aria-label="State">
        <p role="status">{stateWords(view)}</p>
        {view?.kind === 'on' && view.address && (
          <p className="small">Address: {view.address}{view.shortCode ? ` · Code: ${view.shortCode}` : ''}</p>
        )}
      </section>

      <section className="ssh-block" aria-label="Needs">
        <h3>What is needed</h3>
        <ul className="ssh-needs">
          {needs.map((n) => (
            <li key={n.id}>
              <span className="ssh-mark">{n.ok === true ? 'Ready' : n.ok === false ? 'Not yet' : 'Not checked'}</span> {n.text}
            </li>
          ))}
        </ul>
        {helperMissing && helperAsk && (
          <div className="ssh-ask">
            <p>Add the handheld app to the card? It is needed for this, and it can be removed later.</p>
            <div className="ssh-row">
              <button type="button" disabled={busy} onClick={() => void act('addHelper', { confirmed: true })}>Yes, add it</button>
              <button type="button" onClick={() => void window.studio.openHandheldSource()}>See it on GitHub</button>
              <button type="button" onClick={() => setHelperAsk(false)}>Not now</button>
            </div>
          </div>
        )}
      </section>

      <section className="ssh-block" aria-label="Switch">
        {pending.kind === 'confirm-on' ? (
          <div className="ssh-confirm">
            <h3>Before you turn this on</h3>
            <ul>
              {SSH_CONFIRM_ITEMS.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
            <p className="small">Turning this on replaces the key of an earlier computer, if one was set up.</p>
            <label className="ssh-tick">
              <input type="checkbox" checked={tick} onChange={(e) => setTick(e.target.checked)} /> I understand, and I want this computer to connect
            </label>
            <div className="ssh-row">
              <button type="button" disabled={!tick || busy} onClick={async () => {
                if (await act('on', { confirmed: true })) setPending({ kind: 'none' })
                setTick(false)
              }}>Turn on</button>
              <button type="button" onClick={() => { setPending({ kind: 'none' }); setTick(false) }}>Cancel</button>
            </div>
          </div>
        ) : (
          <div className="ssh-row">
            <button type="button" disabled={busy} onClick={() => setPending({ kind: 'confirm-on' })}>Turn on</button>
            <button type="button" disabled={busy} onClick={() => void act('off')}>Turn off</button>
          </div>
        )}
        <p className="small">Turning off takes effect at the handheld's next start.</p>
      </section>

      <section className="ssh-block" aria-label="Check the connection">
        <h3>Check the connection</h3>
        <label className="ssh-field">
          Handheld address (optional; leave it empty to use the one the handheld reports)
          <input value={address} onChange={(e) => setAddress(e.target.value)} inputMode="decimal" />
        </label>
        <div className="ssh-row">
          <button type="button" disabled={busy} onClick={() => void act('check', { address: address.trim() || null })}>Check the connection</button>
        </div>
        {compare && (
          <div className="ssh-compare">
            <p>
              Code for {compare.address}: <strong>{compare.shortCode}</strong>
            </p>
            {compare.matched ? (
              <p className="small">The handheld reported the same code.</p>
            ) : (
              <p className="small">Compare this code with the handheld's Status page (screen 7). Only go on if they are the same.</p>
            )}
            <div className="ssh-row">
              <button type="button" disabled={busy} onClick={() => void act('accept')}>They match</button>
              <button type="button" onClick={() => setCompare(null)}>Not now</button>
            </div>
          </div>
        )}
      </section>

      {status?.command && (
        <section className="ssh-block" aria-label="Command">
          <h3>Command for a terminal</h3>
          <p className="ssh-command">{status.command}</p>
          <div className="ssh-row">
            <button type="button" onClick={() => void copy(status.command!)}>{copied ? 'Copied' : 'Copy'}</button>
          </div>
        </section>
      )}

      <section className="ssh-block" aria-label="Forget">
        {pending.kind === 'confirm-forget' ? (
          <div className="ssh-confirm">
            <p>This deletes this computer's own key and its saved host record. The handheld keeps the old key until SSH is turned off there and it has started once.</p>
            <div className="ssh-row">
              <button type="button" disabled={busy} onClick={async () => { await act('forget', { confirmed: true }); setPending({ kind: 'none' }) }}>Forget this computer's key</button>
              <button type="button" onClick={() => setPending({ kind: 'none' })}>Cancel</button>
            </div>
          </div>
        ) : (
          <button type="button" disabled={busy} onClick={() => setPending({ kind: 'confirm-forget' })}>Forget this computer's key</button>
        )}
      </section>

      {message && <p role="alert" className="ssh-message">{message}</p>}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'ssh-switch',
  title: 'Let this computer connect',
  summary: 'Lets this computer reach the handheld over SSH, with a key of its own. Turn it on, check the code, and copy the command.',
  group: 'Handheld',
  Screen: SshSwitch
}

