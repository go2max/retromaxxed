import { useState } from 'react'
import { WHY_CHOICES, WHY_WORDS, type WhyChoice } from '../../../core/fix-recipe-words'
import type { ProblemRow, RecipeLook, RecipeOpen, RecipePreview } from '../../../preload/handheld-api'
import type { ProblemsState } from './useProblems'
import './handheld.css'

/*
 * "It starts, but breaks later": one step at a time, each with its own result. Only ids and typed words go to the
 * window. Recipe files are picked and read in the main process.
 */

type Answer = 'yes' | 'no' | 'not-tried'

const ANSWER_WORDS: Record<Answer, string> = { yes: 'Yes', no: 'No', 'not-tried': 'Not tried yet' }

function lookText(look: RecipeLook): string {
  if (look.status !== 'read') return look.reason
  const parts = [`Size ${look.size.toLocaleString()} bytes. The file reads the same both times.`]
  if (look.biosMissing) parts.push('A BIOS file this game needs is missing.')
  if (look.archiveDamaged) parts.push('The archive looks damaged.')
  return parts.join(' ')
}

export function RecipePanel({ driveId, problem, view }: { driveId: string; problem: ProblemRow; view: ProblemsState }) {
  const [where, setWhere] = useState('')
  const [look, setLook] = useState<RecipeLook | null>(null)
  const [recipe, setRecipe] = useState<Extract<RecipeOpen, { status: 'ok' }> | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [undoId, setUndoId] = useState<string | null>(null)
  const [answer, setAnswer] = useState<Answer>('not-tried')
  const [why, setWhy] = useState<WhyChoice>('bad-file')
  const [system, setSystem] = useState(problem.consoleName)
  const [emulatorVersion, setEmulatorVersion] = useState('')
  const [preview, setPreview] = useState<RecipePreview | null>(null)
  const [saved, setSaved] = useState<string | null>(null)

  const gameId = problem.gameId
  const emulatorFixes = problem.fixes.filter((f) => f.kind === 'switch-emulator')
  const tried = view.results[gameId]
  const triedEmulator = tried?.state === 'done' && emulatorFixes.find((f) => f.label === tried.label)

  const doLook = async () => {
    setMessage(null)
    const next = await window.studio.recipeLook(driveId, gameId)
    setLook(next)
  }

  const doOpen = async () => {
    setMessage(null)
    const next = await window.studio.recipeOpen(driveId, gameId)
    if (!next) return setMessage('The card has gone.')
    if (next.status === 'cancelled') return
    if (next.status === 'failed') return setMessage(next.reason)
    setRecipe(next)
    setPreview(null)
    setSaved(null)
  }

  const doTryPatch = async () => {
    if (!recipe) return
    setMessage(null)
    const out = await window.studio.recipeTryPatch(driveId, gameId, recipe.token)
    if (!out || out.status === 'busy') return setMessage('Another job is running. Try again in a moment.')
    if (out.status === 'failed') return setMessage(out.reason)
    setUndoId(out.undoId)
    setMessage(`Copy made: ${out.name}. The original is unchanged.`)
  }

  const doUndo = async () => {
    if (!undoId) return
    const out = await window.studio.putBack(driveId, undoId)
    if (out && out.status === 'done') {
      setUndoId(null)
      setMessage('Put back. The copy is gone.')
    } else {
      setMessage('The copy could not be put back, so nothing was changed.')
    }
  }

  const onAnswer = async (next: Answer) => {
    setAnswer(next)
    if (next !== 'not-tried') await window.studio.recipeAnswer(driveId, gameId, next)
  }

  const doPreview = async () => {
    setSaved(null)
    const source = recipe ? { token: recipe.token } : triedEmulator ? { fixId: triedEmulator.id } : null
    if (!source) return setPreview({ status: 'failed', reason: 'Try a fix that got past the spot first.' })
    const out = await window.studio.recipePreviewSave(driveId, gameId, { why, brokeAt: where, system, emulatorVersion, ...source })
    setPreview(out)
  }

  const doSave = async () => {
    if (!preview || preview.status !== 'ok') return
    const out = await window.studio.recipeSave(driveId, preview.token)
    if (out?.status === 'saved') setSaved('Saved.')
    else if (out?.status === 'failed') setSaved(out.reason ?? 'The file could not be saved.')
  }

  return (
    <section className="recipe-panel" aria-label={`It starts, but breaks later: ${problem.title}`}>
      <h4>It starts, but breaks later</h4>
      <p className="muted small">Each step changes nothing until you choose it. Each change can be undone.</p>

      <div className="recipe-step">
        <label className="recipe-label" htmlFor={`where-${gameId}`}>
          Where does it break?
        </label>
        <input id={`where-${gameId}`} type="text" maxLength={120} value={where} onChange={(e) => setWhere(e.target.value)} placeholder="For example: stage 2" />
        <div className="inline-actions">
          <button type="button" className="outline" onClick={doLook}>
            Look at this game
          </button>
        </div>
        {look && (
          <p className={look.status === 'read' ? 'small' : 'small warn-text'} role="status">
            {lookText(look)}
          </p>
        )}
      </div>

      {emulatorFixes.length > 0 && (
        <div className="recipe-step">
          <p className="recipe-label">Try another emulator for this game</p>
          <div className="problem-actions" role="group" aria-label="Emulators for this game">
            {emulatorFixes.map((fix) => (
              <button key={fix.id} type="button" className="outline" disabled={view.fixing !== null} onClick={() => view.ask(gameId, fix.id)}>
                {fix.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="recipe-step">
        <p className="recipe-label">A fix file</p>
        <div className="inline-actions">
          <button type="button" className="outline" onClick={doOpen}>
            Open a fix file
          </button>
        </div>
        {recipe && (
          <>
            <p className="small">
              {recipe.title} · {recipe.system} · {WHY_WORDS[recipe.why as WhyChoice] ?? recipe.why}
            </p>
            {recipe.kind === 'patch' ? (
              <div className="inline-actions">
                <button type="button" className="primary" onClick={doTryPatch}>
                  Make a copy with this patch
                </button>
              </div>
            ) : (
              <p className="muted small">This fix changes the emulator. Use the emulator buttons above.</p>
            )}
          </>
        )}
        {message && (
          <p className="small" role="status">
            {message}{' '}
            {undoId && (
              <button type="button" className="link" onClick={doUndo}>
                Undo
              </button>
            )}
          </p>
        )}
      </div>

      <fieldset className="recipe-step recipe-answer">
        <legend className="recipe-label">Did it get past that spot?</legend>
        {(['yes', 'no', 'not-tried'] as Answer[]).map((value) => (
          <label key={value} className="check-line">
            <input type="radio" name={`answer-${gameId}`} checked={answer === value} onChange={() => onAnswer(value)} />
            <span>{ANSWER_WORDS[value]}</span>
          </label>
        ))}
      </fieldset>

      {answer === 'yes' && (
        <div className="recipe-step">
          <p className="recipe-label">Save this fix as a file</p>
          <label className="recipe-label" htmlFor={`why-${gameId}`}>
            Why it broke
          </label>
          <select id={`why-${gameId}`} value={why} onChange={(e) => setWhy(e.target.value as WhyChoice)}>
            {WHY_CHOICES.map((choice) => (
              <option key={choice} value={choice}>
                {WHY_WORDS[choice]}
              </option>
            ))}
          </select>
          <label className="recipe-label" htmlFor={`sys-${gameId}`}>
            System
          </label>
          <select id={`sys-${gameId}`} value={system} onChange={(e) => setSystem(e.target.value)}>
            <option value={problem.consoleName}>{problem.consoleName}</option>
            <option value="other">Other</option>
          </select>
          <label className="recipe-label" htmlFor={`emu-${gameId}`}>
            Emulator version
          </label>
          <input id={`emu-${gameId}`} type="text" maxLength={60} value={emulatorVersion} onChange={(e) => setEmulatorVersion(e.target.value)} />
          <div className="inline-actions">
            <button type="button" className="outline" onClick={doPreview}>
              Show the file text
            </button>
          </div>
          {preview?.status === 'failed' && <p className="small warn-text">{preview.reason}</p>}
          {preview?.status === 'ok' && (
            <>
              <p className="muted small">This exact text is what gets saved. Nothing else is in it.</p>
              <pre className="recipe-text">{preview.text}</pre>
              <div className="inline-actions">
                <button type="button" className="primary" onClick={doSave}>
                  Save file
                </button>
              </div>
            </>
          )}
          {saved && <p className="small" role="status">{saved}</p>}
        </div>
      )}
    </section>
  )
}
