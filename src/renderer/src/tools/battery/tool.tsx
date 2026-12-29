import { useMemo, useState } from 'react'
import { loadBatteryGuide, readOvernight, SWOLLEN_ID, type Claim, type NightInput, type Symptom } from '../../../../core/battery'
import type { ToolScreen } from '../index'
import './tool.css'

/** Written words only: this tool reads nothing from the card and runs nothing. The words are checked when loaded. */
const guide = loadBatteryGuide()

/** Where a sentence comes from, shown small after it. Advice is labelled as this app's own. */
function tagOf(claim: Claim): string {
  return 'advice' in claim ? "This app's advice" : `Source: ${guide.sources[claim.source]?.short ?? claim.source}`
}

function Claims({ claims, ordered = false }: { claims: Claim[]; ordered?: boolean }) {
  const items = claims.map((claim, i) => (
    <li key={i}>
      {claim.text} <span className="muted small">{tagOf(claim)}</span>
    </li>
  ))
  return ordered ? <ol className="battery-steps">{items}</ol> : <ul className="battery-claims">{items}</ul>
}

function SymptomResult({ symptom }: { symptom: Symptom }) {
  const swollen = symptom.id === SWOLLEN_ID
  return (
    <section className="battery-result" aria-live="polite">
      <h3>{symptom.label}</h3>
      {/* The safety message comes first, before anything else, for the swollen symptom. */}
      {symptom.safety.length > 0 && (
        <section className="battery-safety" aria-label="Safety first">
          <h4>Stop. Read this first.</h4>
          <Claims claims={symptom.safety} />
        </section>
      )}
      {symptom.explanation.length > 0 && (
        <>
          <h4>What this usually means</h4>
          <Claims claims={symptom.explanation} />
        </>
      )}
      <h4>{swollen ? 'What to do next' : 'Next steps'}</h4>
      <Claims claims={symptom.steps} ordered />
    </section>
  )
}

function NightFields({ title, value, onChange }: { title: string; value: NightInput; onChange: (next: NightInput) => void }) {
  return (
    <fieldset className="battery-night">
      <legend>{title}</legend>
      <label>
        <span>Start %</span>
        <input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={value.start}
          onChange={(event) => onChange({ ...value, start: event.target.value })}
        />
      </label>
      <label>
        <span>Morning %</span>
        <input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={value.end}
          onChange={(event) => onChange({ ...value, end: event.target.value })}
        />
      </label>
    </fieldset>
  )
}

function Screen() {
  const [picked, setPicked] = useState<string | null>(null)
  const [off, setOff] = useState<NightInput>({ start: '', end: '' })
  const [sleep, setSleep] = useState<NightInput>({ start: '', end: '' })
  // Kept only while this screen is open. Nothing is saved to the card or the computer.
  const reading = useMemo(() => readOvernight(off, sleep), [off, sleep])
  const chosen = guide.symptoms.find((symptom) => symptom.id === picked) ?? null

  return (
    <>
      <section>
        <h3>What is happening?</h3>
        <ul className="battery-choices">
          {guide.symptoms.map((symptom) => (
            <li key={symptom.id}>
              <button
                type="button"
                className="outline"
                aria-pressed={picked === symptom.id}
                onClick={() => setPicked(symptom.id)}
              >
                {symptom.label}
              </button>
            </li>
          ))}
        </ul>
        {chosen && <SymptomResult symptom={chosen} />}
      </section>

      <section className="battery-section">
        <h3>About the percentage</h3>
        <Claims claims={guide.estimate} />
      </section>

      <section className="battery-section">
        <h3>Overnight test: off compared with sleep</h3>
        <p className="muted">Do this over several nights. Write down the two readings here as you go.</p>
        <Claims claims={guide.overnight.steps} ordered />
        <form className="battery-nights" onSubmit={(event) => event.preventDefault()}>
          <NightFields title="Off" value={off} onChange={setOff} />
          <NightFields title="Sleep" value={sleep} onChange={setSleep} />
          <p>
            <button type="button" className="link" onClick={() => { setOff({ start: '', end: '' }); setSleep({ start: '', end: '' }) }}>
              Clear the readings
            </button>
          </p>
        </form>
        <ul className="battery-reading rows" role="status">
          {reading.lines.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      </section>

      <section className="battery-section">
        <h3>Settings your system already has</h3>
        <p className="muted small">Only on the named systems. Check your own system's menus before relying on these.</p>
        <ul className="rows">
          {guide.systemTools.map((tool) => (
            <li key={tool.name}>
              <div>
                <span className="row-name">{tool.name}</span>
                <span className="muted small block">{tool.where}</span>
                <span className="block">
                  {tool.claim.text} <span className="muted small">{tagOf(tool.claim)}</span>
                </span>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="battery-section">
        <h3>Related</h3>
        <Claims claims={guide.related} />
      </section>

      <section className="battery-section">
        <h3>Sources</h3>
        <p className="muted small">Read on {guide.checked}. Addresses are shown as text; nothing opens from here.</p>
        <ul className="battery-sources">
          {Object.values(guide.sources).map((source) => (
            <li key={source.short}>
              {source.title}, {source.publisher}. {source.url}. Read {source.read}; page date: {source.pageDate}.
            </li>
          ))}
        </ul>
      </section>
    </>
  )
}

export const tool: ToolScreen = {
  id: 'battery',
  title: 'Battery helper',
  summary: 'Explains odd battery readings and what to do next. It only shows written guidance and changes nothing.',
  group: 'Handheld',
  Screen
}
