import { useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

/** What the main process returns for each action. Names and sizes only: no paths reach the window. */
interface Preview {
  id: string
  game: string
  gameSize: number
  patch: string
  format: string
  checkNote: string
  outputSize: number
  saveName: string
}

type Shown =
  | { kind: 'start' }
  | { kind: 'checked'; preview: Preview }
  | { kind: 'saved'; name: string }
  | { kind: 'problem'; text: string }

const FAILED = "That didn't work. Try again, and check the card is still in."
const BUSY = 'Something else is using the card. Wait for it to finish, then try again.'

function sizeText(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function PatchScreen({ run }: ToolScreenProps) {
  const [shown, setShown] = useState<Shown>({ kind: 'start' })
  const [busy, setBusy] = useState(false)

  /** Runs one action and turns the result into what to show. A cancelled dialog changes nothing on screen. */
  async function act(action: string, args: unknown, onValue: (value: Record<string, unknown>) => Shown | null) {
    setBusy(true)
    try {
      const result = await run(action, args)
      if (!result.ok) {
        setShown({ kind: 'problem', text: result.reason === 'busy' ? BUSY : result.reason === 'cancelled' ? 'Stopped.' : FAILED })
        return
      }
      const value = (result.value ?? {}) as Record<string, unknown>
      if ('cancelled' in value) return
      if (typeof value.problem === 'string') {
        setShown({ kind: 'problem', text: value.problem })
        return
      }
      const next = onValue(value)
      if (next) setShown(next)
    } catch {
      setShown({ kind: 'problem', text: FAILED })
    } finally {
      setBusy(false)
    }
  }

  const choose = () =>
    act('choose', undefined, (value) =>
      value.preview && typeof value.id === 'string'
        ? { kind: 'checked', preview: { ...(value.preview as Omit<Preview, 'id'>), id: value.id } }
        : null
    )

  const save = (preview: Preview) =>
    act('save', { id: preview.id }, (value) => (typeof value.saved === 'string' ? { kind: 'saved', name: value.saved } : null))

  if (shown.kind === 'checked') {
    const p = shown.preview
    return (
      <section className="section">
        <ul className="rows patch-facts">
          <li>
            <span className="muted">Game</span>
            <span>
              {p.game} <span className="muted small">({sizeText(p.gameSize)})</span>
            </span>
          </li>
          <li>
            <span className="muted">Patch</span>
            <span>
              {p.patch} <span className="muted small">({p.format})</span>
            </span>
          </li>
          <li>
            <span className="muted">New copy</span>
            <span>{sizeText(p.outputSize)}</span>
          </li>
        </ul>
        <p className={p.format === 'IPS' ? 'callout' : 'muted'}>{p.checkNote}</p>
        <p className="callout patch-note">
          The new copy has a new name. Saves made for the original may not load with it. Saves are not copied in this version.
        </p>
        <p className="inline-actions">
          <button type="button" className="primary" onClick={() => save(p)} disabled={busy}>
            Save patched copy
          </button>
          <button type="button" className="link" onClick={() => setShown({ kind: 'start' })} disabled={busy}>
            Choose other files
          </button>
        </p>
        {busy && <p className="muted small" role="status">Saving. Wait for the save window to close.</p>}
      </section>
    )
  }

  if (shown.kind === 'saved') {
    return (
      <section className="section">
        <p className="callout" role="status">
          Saved as <strong>{shown.name}</strong>. The original game is unchanged.
        </p>
        <p>
          <button type="button" className="outline" onClick={() => setShown({ kind: 'start' })}>
            Patch another game
          </button>
        </p>
      </section>
    )
  }

  return (
    <section className="section">
      {shown.kind === 'problem' && (
        <p className="callout problem" role="alert">
          {shown.text}
        </p>
      )}
      <p>
        Choose the game and a patch file. The patched copy is saved as a new file on this computer. The original game is not changed.
      </p>
      <p>
        <button type="button" className="primary" onClick={choose} disabled={busy}>
          {busy ? 'Checking…' : 'Choose game and patch'}
        </button>
      </p>
      <p className="muted small">IPS, BPS and UPS patches are read. Xdelta patches are not supported yet.</p>
    </section>
  )
}

export const tool: ToolScreen = {
  id: 'patches',
  title: 'Apply a patch to a game',
  summary: 'Makes a new, patched copy of a game from a patch file. The original is never changed.',
  group: 'Games',
  Screen: PatchScreen
}
