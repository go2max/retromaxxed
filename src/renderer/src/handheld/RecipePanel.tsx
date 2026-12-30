import { useEffect, useState } from 'react'
import { WHY_CHOICES, WHY_WORDS, type WhyChoice } from '../../../core/fix-recipe-words'
import { fixReportText } from '../../../core/game-fixes'
import { useHelpLevel } from '../help-level/useHelpLevel'
import type { RecipeKnownFix, RecipeLook, RecipeOpen, RecipeOptions, RecipePreview, RecipeSuggestion } from '../../../preload/handheld-api'
import './handheld.css'

/*
 * "It starts, but breaks later": one step at a time, each with its own result. Used from a game row in the
 * Problems list and from the search for any game on the card. Only ids and typed words go to the window.
 */

type Answer = 'yes' | 'no' | 'not-tried'
type Tried = { emulator: string; core: string | null }

const ANSWER_WORDS: Record<Answer, string> = { yes: 'Yes', no: 'No', 'not-tried': 'Not tried yet' }

function lookText(look: RecipeLook): string {
  if (look.status !== 'read') return look.reason
  // Only what was checked. A file with no archive says nothing about one.
  const parts = [`Size ${look.size.toLocaleString()} bytes. The two reads matched.`]
  if (look.biosMissing) parts.push('A BIOS file this game needs is missing.')
  if (look.archiveDamaged) parts.push('The archive looks damaged.')
  return parts.join(' ')
}

/** The app's suggestion for one game, with its reason. A broken disc or a PSP game says that first, with no emulator. */
function SuggestionBlock({
  suggestion,
  onChange,
  onUse
}: {
  suggestion: RecipeSuggestion
  onChange: () => void
  onUse: (choice: { emulator: string; core: string | null; label: string }) => void
}) {
  if (suggestion.kind === 'problem') return <p className="small warn-text recipe-step">{suggestion.text}</p>
  if (suggestion.kind === 'leave') return <p className="muted small recipe-step">{suggestion.reason}</p>
  return (
    <div className="recipe-step">
      <p className="recipe-label">Suggested emulator</p>
      <p className="small">{suggestion.label}</p>
      <p className="muted small">{suggestion.reason}</p>
      <div className="inline-actions">
        <button type="button" className="outline" onClick={() => onUse({ emulator: suggestion.value.emulator, core: suggestion.value.core, label: suggestion.label })}>
          Use it
        </button>
        <button type="button" className="link" onClick={onChange}>
          Change
        </button>
      </div>
    </div>
  )
}

/*
 * The shared known-fixes list (#301). Shown only for this exact file. Nothing is set until "Try it" is pressed,
 * and that uses the same emulator step and Undo as the other choices. "Give a fix back" makes text to send by hand.
 */
function KnownFixBlock({
  known,
  tried,
  where,
  onTry
}: {
  known: RecipeKnownFix
  /** The emulator the person last set here, if any. Goes into the text to send. */
  tried: Tried | null
  /** Where it breaks, as typed. Optional. */
  where: string
  onTry: (choice: { emulator: string; core: string | null; label: string }) => void
}) {
  const [previewed, setPreviewed] = useState<number | null>(null)
  const [report, setReport] = useState<{ text: string } | null>(null)
  if (known.status !== 'checked') return <p className="small warn-text recipe-step">{known.reason}</p>
  const reportBase = known.report
  return (
    <div className="recipe-step">
      {known.exact.length > 0 ? (
        <>
          <p className="recipe-label">There is a known fix for this exact file</p>
          {known.exact.map((entry, i) => {
            const label = `${entry.emulator}${entry.core ? ` (${entry.core})` : ''}`
            return (
              <div key={`${entry.source}-${i}`} className="known-fix">
                <p className="small">{entry.breaks}</p>
                <p className="muted small">Helps: {label}. Set for this game only.</p>
                <p className="muted small">
                  Written down: {entry.source} · {entry.date} · {entry.seen}
                </p>
                {previewed === i ? (
                  <>
                    <p className="small">This sets {label} for this game in the game list. Nothing else changes. Undo puts the list back.</p>
                    <div className="inline-actions">
                      <button type="button" className="outline" onClick={() => onTry({ emulator: entry.emulator, core: entry.core, label })}>
                        Try it
                      </button>
                      <button type="button" className="link" onClick={() => setPreviewed(null)}>
                        Cancel
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="inline-actions">
                    <button type="button" className="outline" onClick={() => setPreviewed(i)}>
                      Preview
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </>
      ) : (
        known.otherVersion && <p className="small">A fix is known for another version of this game; it may not fit.</p>
      )}
      <div className="recipe-step">
        <p className="recipe-label">Give a fix back</p>
        <p className="muted small">Make the text, check it, and send it yourself as a GitHub issue. Nothing is sent from here.</p>
        <div className="inline-actions">
          <button
            type="button"
            className="outline"
            onClick={() => setReport({ text: fixReportText({ ...reportBase, emulator: tried?.emulator ?? null, core: tried?.core ?? null, breaks: where }) })}
          >
            Make the text
          </button>
        </div>
        {report && (
          <>
            <pre className="recipe-text">{report.text}</pre>
            <div className="inline-actions">
              <button type="button" className="link" onClick={() => void navigator.clipboard?.writeText(report.text)}>
                Copy the text
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

export function RecipePanel({ driveId, gameId, title, consoleName }: { driveId: string; gameId: string; title: string; consoleName: string }) {
  const [options, setOptions] = useState<RecipeOptions | null>(null)
  const [where, setWhere] = useState('')
  const [look, setLook] = useState<RecipeLook | null>(null)
  const [recipe, setRecipe] = useState<Extract<RecipeOpen, { status: 'ok' }> | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [undoId, setUndoId] = useState<string | null>(null)
  const [tried, setTried] = useState<Tried | null>(null)
  const [pick, setPick] = useState(-1)
  const [answer, setAnswer] = useState<Answer>('not-tried')
  const [why, setWhy] = useState<WhyChoice>('bad-file')
  const [system, setSystem] = useState('')
  const [emulatorVersion, setEmulatorVersion] = useState('')
  const [preview, setPreview] = useState<RecipePreview | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  // The shared "How much it does" answer: "Do it for me" shows the suggestion; "Let me decide" opens every choice.
  const help = useHelpLevel()
  /** Set by "Change" in "Do it for me" for this game and card only. Cleared when either changes. */
  const [opened, setOpened] = useState(false)
  const manual = help.level === 'technical' || opened

  useEffect(() => {
    let live = true
    setOpened(false)
    setPick(-1)
    void window.studio.recipeOptions(driveId, gameId).then((next) => {
      if (!live || !next) return
      setOptions(next)
      setSystem(next.preselect ?? '')
    })
    return () => {
      live = false
    }
  }, [driveId, gameId])

  const busyText = 'Another job is running. Try again in a moment.'

  const doLook = async () => {
    setMessage(null)
    setLook(await window.studio.recipeLook(driveId, gameId))
  }

  const doTryEmulator = async (choice: { emulator: string; core: string | null; label: string }) => {
    setMessage(null)
    const out = await window.studio.recipeTryEmulator(driveId, gameId, choice.emulator, choice.core)
    if (!out || out.status === 'busy') return setMessage(busyText)
    if (out.status === 'failed') return setMessage(out.reason)
    // The last thing tried is what gets saved, never an earlier fix file.
    setRecipe(null)
    setPreview(null)
    setTried({ emulator: choice.emulator, core: choice.core })
    setUndoId(out.undoId)
    setMessage(`Set to ${choice.label}. Undo puts the game list back.`)
  }

  const doOpen = async () => {
    setMessage(null)
    const next = await window.studio.recipeOpen(driveId, gameId)
    if (!next) return setMessage('The card has gone.')
    if (next.status === 'cancelled') return
    if (next.status === 'failed') return setMessage(next.reason)
    setRecipe(next)
    setTried(null)
    setPreview(null)
    setSaved(null)
  }

  const doTryPatch = async () => {
    if (!recipe) return
    setMessage(null)
    const out = await window.studio.recipeTryPatch(driveId, gameId, recipe.token)
    if (!out || out.status === 'busy') return setMessage(busyText)
    if (out.status === 'failed') return setMessage(out.reason)
    setUndoId(out.undoId)
    setMessage(out.status === 'done' ? `Copy made: ${out.name}. The original is unchanged.` : out.reason)
  }

  const doUndo = async () => {
    if (!undoId) return
    const out = await window.studio.putBack(driveId, undoId)
    if (out && out.status === 'done') {
      setUndoId(null)
      setMessage('Put back.')
    } else {
      setMessage('This could not be put back, so nothing was changed. History can undo it.')
    }
  }

  const onAnswer = async (next: Answer) => {
    setAnswer(next)
    if (next !== 'not-tried') await window.studio.recipeAnswer(driveId, gameId, next)
  }

  const doPreview = async () => {
    setSaved(null)
    const source = recipe ? { token: recipe.token } : tried ? { emulator: tried } : null
    if (!source) return setPreview({ status: 'failed', reason: 'Try a fix that got past the spot first.' })
    if (system === '') return setPreview({ status: 'failed', reason: 'Choose the system first.' })
    setPreview(await window.studio.recipePreviewSave(driveId, gameId, { why, brokeAt: where, system, emulatorVersion, ...source }))
  }

  const doSave = async () => {
    if (!preview || preview.status !== 'ok') return
    const out = await window.studio.recipeSave(driveId, preview.token)
    if (out?.status === 'saved') setSaved('Saved.')
    else if (out?.status === 'failed') setSaved(out.reason ?? 'The file could not be saved.')
  }

  return (
    <section className="recipe-panel" aria-label={`It starts, but breaks later: ${title}`}>
      <h4>It starts, but breaks later</h4>
      <p className="muted small">
        {title} · {consoleName}. Each step changes nothing until you choose it. Each change can be undone.
      </p>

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
        {look?.status === 'read' && look.knownFix && <KnownFixBlock known={look.knownFix} tried={tried} where={where} onTry={(choice) => void doTryEmulator(choice)} />}
        {look?.status === 'read' && look.fixes && (look.fixes.offer.length > 0 || look.fixes.readOnly.length > 0) && (
          <div className="recipe-step">
            <p className="recipe-label">Known fixes for this file</p>
            {[...look.fixes.offer, ...look.fixes.readOnly].map((fix) => (
              <div key={fix.id} className="small">
                <p>
                  {fix.title}
                  {fix.readOnly ? ' (for reading only)' : ''}
                </p>
                <p className="muted">{fix.seen}</p>
                <p className="muted">{fix.check}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      {options && options.suggestion && (!manual || options.suggestion.kind === 'problem') && <SuggestionBlock suggestion={options.suggestion} onChange={() => setOpened(true)} onUse={(choice) => void doTryEmulator(choice)} />}

      {options && options.emulators.length > 0 && (manual || !options.suggestion || options.suggestion.kind === 'leave') && (
        <div className="recipe-step">
          <p className="recipe-label">Try another emulator for this game</p>
          <div className="inline-actions">
            <select aria-label="Emulator" value={pick} onChange={(e) => setPick(Number(e.target.value))}>
              <option value={-1}>Choose one</option>
              {options.emulators.map((choice, i) => (
                <option key={choice.label} value={i}>
                  {choice.label}
                </option>
              ))}
            </select>
            <button type="button" className="outline" disabled={!options.emulators[pick]} onClick={() => void doTryEmulator(options.emulators[pick]!)}>
              Try it
            </button>
          </div>
          <p className="muted small">Try one, play to that spot, then come back. If you don't know which, go from the top.</p>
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
            <option value="">Choose a system</option>
            {(options?.systems ?? []).map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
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
          {saved && (
            <p className="small" role="status">
              {saved}
            </p>
          )}
        </div>
      )}
    </section>
  )
}
