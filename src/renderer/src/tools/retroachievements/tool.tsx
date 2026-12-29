import { useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'
import './retro.css'

/** What the page says before saving. Shown every time, not only after an error. */
export const RETRO_WARNING = [
  'Until the handheld has started once, the password lies on the games card in plain text. Windows and Mac can read it there.',
  'After that, RetroArch keeps it in its settings file on the handheld, in plain text, because RetroArch reads it from there.',
  'When you turn it off, the old lines go back. A password that was there before is not kept, so it cannot be given back.',
  'Achievements need a connection while you play. The menu may have its own RetroAchievements setting; check it on the handheld.'
]

type Result = { kind: 'none' } | { kind: 'message'; text: string } | { kind: 'saved'; lines: string[] }

function RetroAchievements({ run }: ToolScreenProps) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [result, setResult] = useState<Result>({ kind: 'none' })
  const [busy, setBusy] = useState(false)

  async function send(wish: 'on' | 'off') {
    setBusy(true)
    const args = wish === 'on' ? { wish, username, password } : { wish }
    const reply = await run(wish === 'on' ? 'saveOn' : 'saveOff', args)
    setBusy(false)
    // The password is cleared after every attempt, whatever the answer, so it does not stay on screen.
    setPassword('')
    if (!reply.ok) {
      setResult({ kind: 'message', text: "Couldn't save. Nothing was changed on the card." })
      return
    }
    const value = reply.value as { status: string; message?: string; lines?: string[] }
    if (value.status === 'saved') setResult({ kind: 'saved', lines: value.lines ?? [] })
    else setResult({ kind: 'message', text: value.message ?? "Couldn't save. Nothing was changed on the card." })
  }

  return (
    <div className="retro">
      <section className="retro-warning" aria-label="Before you save">
        {RETRO_WARNING.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </section>

      <form
        className="retro-form"
        onSubmit={(event) => {
          event.preventDefault()
          void send('on')
        }}
      >
        <label>
          RetroAchievements user name
          <input
            type="text"
            autoComplete="off"
            spellCheck={false}
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
        </label>
        <label>
          Password
          <input
            type="password"
            autoComplete="new-password"
            spellCheck={false}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        <div className="inline-actions">
          <button type="submit" className="primary" disabled={busy}>
            Save for the handheld's next start
          </button>
          <button type="button" className="outline" disabled={busy} onClick={() => void send('off')}>
            Turn it off
          </button>
        </div>
      </form>

      {result.kind === 'saved' && (
        <div role="status" className="retro-result">
          <p>Saved. The handheld does this when it next starts.</p>
          <ul>
            {result.lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
      {result.kind === 'message' && (
        <p role="alert" className="callout">
          {result.text}
        </p>
      )}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'retroachievements',
  title: 'RetroAchievements login',
  summary: 'Puts your RetroAchievements user name and password into the handheld, so you do not type them with the d-pad.',
  group: 'Handheld',
  Screen: RetroAchievements
}
