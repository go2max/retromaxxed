import { useEffect, useRef, useState } from 'react'
import type { ComputerView } from '../../../../core/ssh-switch'
import type { Need, StatusResult } from '../../../../core/ssh-switch-flow'
import type { ToolScreen, ToolScreenProps } from '../index'
import './ssh-switch.css'

/** Plain words for each state. Never claims more than the answer says. */
export function stateWords(view: ComputerView | null): string {
  if (view === null) return 'Reading the card…'
  if (view.kind === 'off') return 'Off.'
  if (view.kind === 'asked') {
    return view.wish === 'on'
      ? 'Asked to turn on. Waiting for the handheld to start.'
      : 'Asked to turn off. Waiting for the handheld to start.'
  }
  if (view.kind === 'started-no-answer') {
    return "The handheld has started, but didn't report back. It may not have joined Wi-Fi in time. You can type its address below."
  }
  if (view.kind === 'on') return `The handheld says this computer may connect: on, as of ${view.day}.`
  if (view.kind === 'off-confirmed') return `The handheld says this computer may not connect: off, as of ${view.day}.`
  if (view.kind === 'could-not') return 'SSH could not be set up on the handheld. Read the needs below.'
  if (view.kind === 'unreadable') return "Couldn't read the handheld's answer. Nothing is assumed."
  return `Connected to ${view.address}.`
}

type Pending = { kind: 'none' } | { kind: 'confirm-on' } | { kind: 'confirm-forget' }

export const SSH_CONFIRM_ITEMS = [
  'This computer can then do anything on the handheld. The user ark has full rights.',
  'Anyone who can use this computer account can use it too.',
  'Logging in with a password stops while it is on.',
  'Other keys on the handheld keep working.',
  'Only use it on a network you trust.'
]

function needButtons(need: Need, busy: boolean, onAdd: () => void, onUpdate: () => void, onGithub: () => void, onNotNow: () => void) {
  if (need.action === 'add') {
    return (
      <div className="inline-actions">
        <button type="button" className="primary" disabled={busy} onClick={onAdd}>Yes, add it</button>
        <button type="button" className="outline" onClick={onGithub}>See it on GitHub</button>
        <button type="button" className="link" onClick={onNotNow}>Not now</button>
      </div>
    )
  }
  if (need.action === 'update') {
    return (
      <div className="inline-actions">
        <button type="button" className="primary" disabled={busy} onClick={onUpdate}>Update it</button>
      </div>
    )
  }
  return null
}

function SshSwitch({ driveId, run }: ToolScreenProps) {
  const [status, setStatus] = useState<StatusResult | null>(null)
  const [pending, setPending] = useState<Pending>({ kind: 'none' })
  const [tick, setTick] = useState(false)
  const [address, setAddress] = useState('')
  const [compare, setCompare] = useState<{ address: string; shortCode: string; matched: boolean; changed: boolean } | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [helperAsk, setHelperAsk] = useState(true)
  const cancelRef = useRef<HTMLButtonElement | null>(null)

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

  // Focus goes to Cancel when a confirm step opens, never to the button that makes a change.
  useEffect(() => {
    if (pending.kind !== 'none') cancelRef.current?.focus()
  }, [pending.kind])

  async function act(action: string, args?: unknown): Promise<boolean> {
    setBusy(true)
    const result = await run(action, args)
    setBusy(false)
    if (!result.ok) {
      setMessage(result.reason === 'busy' ? 'Something else is using the card. Try again in a moment.' : 'That did not work. Nothing else was changed.')
      return false
    }
    const value = result.value as {
      ok?: boolean
      message?: string | null
      reason?: string | null
      stage?: string
      shortCode?: string
      address?: string
      matched?: boolean
      changed?: boolean
    }
    if (value && (value.ok === false || value.stage === 'stop')) setMessage(value.message ?? value.reason ?? 'That did not work.')
    else setMessage(value && value.message ? value.message : null)
    if (value && value.stage === 'compare' && value.shortCode && value.address) {
      setCompare({ address: value.address, shortCode: value.shortCode, matched: value.matched === true, changed: value.changed === true })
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
  const switchBlocked = status?.switchBlocked === true

  return (
    <div className="ssh-switch">
      <section className="section" aria-label="What SSH is">
        <p className="muted small">
          SSH lets a terminal on this computer open the handheld over the network. It is off unless you turn it on here. Nothing is turned on for
          you, and it is never suggested. Turning it on opens the handheld to the network, so only do it on a network you trust.
        </p>
      </section>
      <section className="section" aria-label="State">
        <p role="status">{stateWords(view)}</p>
        {view?.kind === 'on' && view.address && (
          <p className="muted small">Address: {view.address}{view.shortCode ? ` · Code: ${view.shortCode}` : ''}</p>
        )}
      </section>

      <section className="section" aria-label="Needs">
        <h3>What is needed</h3>
        <ul className="ssh-list">
          {needs.map((n) => (
            <li key={n.id}>
              <span className="muted small">{n.ok === true ? 'Ready' : n.ok === false ? 'Not yet' : 'Not checked'}</span> {n.text}
              {n.action === 'add' && helperAsk && (
                <>
                  <p className="muted small">It is needed for this, and it can be removed later.</p>
                  {needButtons(n, busy, () => void act('addHelper', { confirmed: true }), () => void act('addHelper', { confirmed: true }), () => void window.studio.openHandheldSource(), () => setHelperAsk(false))}
                </>
              )}
              {n.action === 'update' && needButtons(n, busy, () => {}, () => void act('addHelper', { confirmed: true }), () => {}, () => {})}
            </li>
          ))}
        </ul>
      </section>

      <section className="section" aria-label="Switch">
        {pending.kind === 'confirm-on' ? (
          <div className="callout">
            <h3>Before you turn this on</h3>
            <ul className="ssh-list">
              {SSH_CONFIRM_ITEMS.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
            <p className="muted small">Turning this on replaces the key of an earlier computer, if one was set up.</p>
            <label className="ssh-tick">
              <input type="checkbox" checked={tick} onChange={(e) => setTick(e.target.checked)} /> I understand, and I want this computer to connect
            </label>
            <div className="inline-actions">
              <button ref={cancelRef} type="button" className="outline" onClick={() => { setPending({ kind: 'none' }); setTick(false) }}>Cancel</button>
              <button type="button" className="primary" disabled={!tick || busy} onClick={async () => {
                if (await act('on', { confirmed: true })) setPending({ kind: 'none' })
                setTick(false)
              }}>Turn on</button>
            </div>
          </div>
        ) : (
          <div className="inline-actions">
            <button type="button" className="primary" disabled={busy || switchBlocked} onClick={() => setPending({ kind: 'confirm-on' })}>Turn on</button>
            <button type="button" className="outline" disabled={busy} onClick={() => void act('off')}>Turn off</button>
          </div>
        )}
        {switchBlocked && <p className="muted small">Add the handheld app to the card first, to turn this on.</p>}
        <p className="muted small">Turning off takes effect at the handheld's next start.</p>
      </section>

      <section className="section" aria-label="Check the connection">
        <h3>Check the connection</h3>
        <label className="ssh-field">
          Handheld address (optional; leave it empty to use the one the handheld reports)
          <input value={address} onChange={(e) => setAddress(e.target.value)} inputMode="decimal" />
        </label>
        <div className="inline-actions">
          <button type="button" className="outline" disabled={busy} onClick={() => void act('check', { address: address.trim() || null })}>Check the connection</button>
        </div>
        {compare && (
          <div className="callout">
            {compare.changed && <p>The handheld's host key has changed. Compare it again before the new key is saved.</p>}
            <p>Code for {compare.address}: <strong>{compare.shortCode}</strong></p>
            {compare.matched ? (
              <p className="muted small">The handheld reported the same code.</p>
            ) : (
              <p className="muted small">Compare this code with Status in RK3326 Studio on the handheld. Only go on if they are the same.</p>
            )}
            <div className="inline-actions">
              <button type="button" className="outline" onClick={() => setCompare(null)}>Cancel</button>
              <button type="button" className="primary" disabled={busy} onClick={() => void act('accept')}>{compare.matched ? 'Connect' : 'They match'}</button>
            </div>
          </div>
        )}
      </section>

      {status?.command && (
        <section className="section" aria-label="Command">
          <h3>Command for a terminal</h3>
          <p className="ssh-command">{status.command}</p>
          <div className="inline-actions">
            <button type="button" className="outline" onClick={() => void copy(status.command!)}>{copied ? 'Copied' : 'Copy'}</button>
          </div>
        </section>
      )}

      <section className="section" aria-label="Forget">
        {pending.kind === 'confirm-forget' ? (
          <div className="callout">
            <p>This deletes this computer's own key and its saved host record. The handheld keeps the old key until SSH is turned off there and it has started once.</p>
            <div className="inline-actions">
              <button ref={cancelRef} type="button" className="outline" onClick={() => setPending({ kind: 'none' })}>Cancel</button>
              <button type="button" className="outline" disabled={busy} onClick={async () => { await act('forget', { confirmed: true }); setPending({ kind: 'none' }) }}>Forget this computer's key</button>
            </div>
          </div>
        ) : (
          <div className="inline-actions">
            <button type="button" className="link" disabled={busy} onClick={() => setPending({ kind: 'confirm-forget' })}>Forget this computer's key</button>
          </div>
        )}
      </section>

      {message && <p role="alert" className="callout">{message}</p>}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'ssh-switch',
  title: 'Let this computer connect',
  summary: 'Lets this computer connect to the handheld (SSH): a key in place of a password, so a terminal can open it.',
  group: 'Handheld',
  Screen: SshSwitch
}
