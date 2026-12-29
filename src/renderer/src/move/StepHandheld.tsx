import { useEffect, useState } from 'react'
import { formatSize } from '../format'
import { move, type ModelApplyView, type ModelPlanView, type ModelRow, type ModelsView } from './useMove'
import { NextStep, type StepProps } from './MoveFlow'
import { differenceWords } from './text'
import { StepBackup } from './StepBackup'

/**
 * Step 5: choose the handheld folder for the new card. Nothing is chosen for the person: the folder that matches the
 * old card's screen is preselected, and must still be confirmed. Models already tried are marked.
 */
export function StepHandheld(props: StepProps) {
  const { driveId, view, apply } = props
  const [data, setData] = useState<ModelsView | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [plan, setPlan] = useState<ModelPlanView | null>(null)
  const [result, setResult] = useState<ModelApplyView | null>(null)
  const [busy, setBusy] = useState(false)
  const [useBackup, setUseBackup] = useState(false)

  useEffect(() => {
    let alive = true
    void move.models(driveId).then(async (r) => {
      if (!alive) return
      setData(r ?? { status: 'no-card' })
      // The one folder that matches the old screen is shown first, so its plan can be read. Nothing is applied until Apply.
      const start = r?.applied ?? r?.picked ?? null
      setSelected(start)
      if (start && r && !r.applied) {
        const preview = await move.modelPlan(driveId, start)
        if (alive) setPlan(preview)
      }
    })
    return () => {
      alive = false
    }
  }, [driveId])

  const folders: ModelRow[] = data?.folders ?? []
  const groupOf = (folder: string) => data?.groups?.groups.flatMap((g) => g.folders).find((f) => f.folder === folder) ?? null
  const chosen = folders.find((f) => f.folder === selected) ?? null

  const showPlan = async (folder: string) => {
    setSelected(folder)
    setPlan(null)
    setResult(null)
    setPlan(await move.modelPlan(driveId, folder))
  }

  const applyChosen = async () => {
    if (!selected) return
    setBusy(true)
    try {
      const outcome = (await move.modelApply(driveId, selected)) as ModelApplyView
      setResult(outcome)
      apply(await move.view(driveId))
      setData(await move.models(driveId))
    } finally {
      setBusy(false)
    }
  }

  if (!data) return <p>Looking at the new card…</p>
  if (data.status === 'no-card') return <p className="callout">Put in the new card, the one you wrote in step 4, then open this step again.</p>
  if (data.status === 'no-start-part') {
    return <p className="callout">The new card's start-up part isn't showing. Take the card out, plug it in again, and open this step again.</p>
  }

  return (
    <div className="move-step-body">
      <p>
        Choose the handheld your card is for. Pick the one that matches your handheld's screen and parts. If you're not sure, try them in order: the screen check helps, but it doesn't prove which handheld it is.
      </p>
      {data.picked && !view.model && (
        <p className="muted small">The folder marked as matching your old card's screen is shown first. Check it, then choose Apply. Nothing is applied until you do.</p>
      )}
      {view.model && (
        <p role="status">
          <strong>Applied:</strong> {view.model.board}. {view.model.folder}
        </p>
      )}
      <fieldset className="move-models">
        <legend className="muted">Handheld folders on the new card</legend>
        <ul className="move-options">
          {folders.map((f) => {
            const detail = groupOf(f.folder)
            const disabled = f.refusal !== null || busy
            return (
              <li key={f.folder} className="move-option">
                <label className="check">
                  <input
                    type="radio"
                    name="handheld"
                    value={f.folder}
                    checked={(selected ?? data.picked) === f.folder}
                    disabled={disabled}
                    onChange={() => void showPlan(f.folder)}
                  />
                  <span>
                    <span className="row-name">{f.board}</span>
                    {f.sameScreen && <span className="block accent small">Same screen as your old card</span>}
                    {data.picked === f.folder && !view.model && (
                      <span className="block muted small">Suggested: the board and the screen both match your old card. Move to another to change it.</span>
                    )}
                    {f.tried && f.folder !== view.model?.folder && <span className="block muted small">You tried this one before</span>}
                    {detail && (
                      <span className="block muted small">
                        {differenceWords(detail.kinds)}
                        {detail.likeOldCard && ` Matches your old card on ${detail.likeOldCard.matches} of ${detail.likeOldCard.compared} details.`}
                        {detail.partial && ' Some of its files couldn\u2019t be read in full, so this may be incomplete.'}
                      </span>
                    )}
                    {f.refusal && <span className="block warn-text small">{f.refusal}</span>}
                  </span>
                </label>
              </li>
            )
          })}
        </ul>
      </fieldset>
      {folders.length === 0 && (
        <>
          <p className="callout">No handheld folders were found on the new card, so it has no screen files for your handheld. You can use your own backup instead.</p>
          <StepBackup driveId={driveId} onApplied={() => void move.view(driveId).then(apply)} />
        </>
      )}
      {folders.length > 0 && !useBackup && (
        <p>
          <button className="link" onClick={() => setUseBackup(true)}>
            None of these is my handheld: use my own backup instead
          </button>
        </p>
      )}
      {folders.length > 0 && useBackup && <StepBackup driveId={driveId} onApplied={() => void move.view(driveId).then(apply)} />}
      {chosen && plan && !useBackup && (
        <section className="section">
          <h3>What will change on the new card</h3>
          <ul className="rows">
            <li>
              <span className="row-name">Files written</span>
              <span className="figure">{plan.writes.length}</span>
            </li>
            <li>
              <span className="row-name">Size</span>
              <span className="figure">{formatSize(plan.bytes)}</span>
            </li>
            <li>
              <span className="row-name">Moved aside, not deleted</span>
              <span className="figure">{plan.moveAside.length}</span>
            </li>
          </ul>
          {plan.refusal && <p className="callout">{plan.refusal}</p>}
          <p className="muted small">The files already on the card are moved into a folder called rk3326-studio-original. Nothing is deleted.</p>
          <p>
            <button className="primary" disabled={busy || plan.refusal !== null} onClick={() => void applyChosen()}>
              {view.model ? `Apply ${chosen.board} as well` : `Apply ${chosen.board}`}
            </button>
          </p>
        </section>
      )}
      {result?.status === 'done' && (
        <p role="status">The handheld folder is on the card. Next, start the handheld once.</p>
      )}
      {result?.status === 'failed' && 'reason' in result && (
        <p className="callout" role="status">
          The change didn't finish. {result.restored ? 'Your files are back as they were.' : 'Some files may be out of place, so check the new card before you use it.'}
        </p>
      )}
      <NextStep props={props} step={5} />
    </div>
  )
}
