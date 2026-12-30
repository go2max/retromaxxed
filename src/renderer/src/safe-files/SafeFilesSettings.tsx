import { useEffect, useId, useState } from 'react'
import type { SafeFilesStatus } from '../../../main/safe-files-ipc'
import { MoreChoices } from '../help-level/MoreChoices'
import './safe-files.css'

/**
 * The "Safe files" settings place (#362). Says what is sent and what is not, asks for a yes, and takes a free key once.
 * The key field is cleared after saving and the key is never shown again. Only a checksum ever leaves the computer.
 */
export function SafeFilesSettings({ onExit, part = false }: { onExit?: () => void; part?: boolean }) {
  const [status, setStatus] = useState<SafeFilesStatus | null>(null)
  const [key, setKey] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const keyId = useId()
  const Heading = part ? 'h2' : 'h1'

  useEffect(() => {
    let stopped = false
    window.studio.safeFiles
      .status()
      .then((s) => !stopped && setStatus(s))
      .catch(() => !stopped && setProblem("Couldn't read the Safe files settings. Nothing has been changed."))
    return () => {
      stopped = true
    }
  }, [])

  async function run(action: () => Promise<SafeFilesStatus>, failed: string) {
    setBusy(true)
    setProblem(null)
    try {
      setStatus(await action())
    } catch {
      setProblem(failed)
    } finally {
      setBusy(false)
    }
  }

  async function saveKey() {
    setBusy(true)
    setProblem(null)
    try {
      const r = await window.studio.safeFiles.saveKey(key)
      setKey('')
      setStatus(r.status)
      if (!r.ok) {
        setProblem(
          r.reason === 'no-protection'
            ? "This computer can't keep a key safely, so the app won't save one. Files will say \"Not checked\" and you can still look them up yourself."
            : 'Type your key first.'
        )
      }
    } catch {
      setKey('')
      setProblem("Couldn't save the key. Nothing has been changed.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="safe-files" aria-labelledby="safe-files-title">
      {/* As a part of Settings, the heading is one level down. */}
      <Heading id="safe-files-title">Safe files</Heading>
      <p>
        Before a game, port or program goes on a card, the app can ask VirusTotal, a free public service, whether scanners have reported it as
        harmful. It is a check, not a promise: a file that is not known there is not the same as a safe file.
      </p>

      <h2>What is sent</h2>
      <ul className="plain">
        <li>A checksum (SHA-256) of each file, one at a time.</li>
        <li>Not sent: the file itself, its name, or your card.</li>
        <li>Who gets it: VirusTotal.</li>
      </ul>
      <MoreChoices title="Technical details">
        <ul className="plain small">
          <li>One request per file: GET to www.virustotal.com, the checksum in the address, nothing else in the body.</li>
          <li>The key goes only in the request header, and only to that one address.</li>
          <li>Redirects to other addresses are refused, and an answer over 256 KB is refused.</li>
          <li>Each request waits 15 seconds at most.</li>
        </ul>
      </MoreChoices>

      {status && !status.consent && (
        <div className="block">
          <p>Use this only if you say yes.</p>
          <button className="primary" disabled={busy} onClick={() => void run(() => window.studio.safeFiles.consent(true), "Couldn't save your yes. Nothing has been changed.")}>
            Yes, check files this way
          </button>
        </div>
      )}
      {status?.consent && <p className="muted">You said yes. Checksums may now be sent.</p>}

      <h2>Your free key</h2>
      <p>
        VirusTotal gives a free key to anyone who signs up. Make one on VirusTotal's own page. The key is kept on this computer, encrypted by
        the system, and is never shown again or written to a report.
      </p>
      <p>
        <button className="link" onClick={() => void window.studio.safeFiles.openKeyPage()}>
          Open VirusTotal's page for a free key
        </button>
      </p>

      {status?.note && (
        <p className="callout problem" role="status">
          {status.note}
        </p>
      )}
      {status?.unreadable && (
        <p className="callout problem" role="status">
          The saved check settings file exists but cannot be read. Nothing is saved until it can be. Close other programs that may be using it, then open this page again.
        </p>
      )}
      {status && !status.canProtect && (
        <p className="callout problem" role="status">
          This computer can't keep a key safely, so the app won't save one here.
        </p>
      )}

      {status?.hasKey ? (
        <div className="block">
          <p>A key is saved on this computer.</p>
          <button disabled={busy} onClick={() => void run(() => window.studio.safeFiles.removeKey(), "Couldn't remove the key. Nothing has been changed.")}>
            Remove key
          </button>
        </div>
      ) : (
        status?.canProtect && (
          <div className="block">
            <label htmlFor={keyId}>Paste your key</label>
            <input
              id={keyId}
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              maxLength={200}
            />
            <div>
              <button className="primary" disabled={busy || key.trim() === ''} onClick={() => void saveKey()}>
                Save key
              </button>
            </div>
          </div>
        )
      )}

      {problem && <p className="callout problem" role="alert">{problem}</p>}

      {onExit && (
        <p className="actions">
          <button onClick={onExit}>Back</button>
        </p>
      )}
    </section>
  )
}
