import { Fragment, useEffect, useId, useState } from 'react'
import type { HandheldStatus, ThemeBackgrounds } from '../../../core/handheld-types'
import { plural, REMOVED_TEXT } from './text'
import { SETTINGS_CATALOGUE, type SettingEntry } from '../../../core/handheld-catalogue'
import type { HandheldState, Note } from './useHandheld'
import './handheld.css'

const APP_STATE: Record<HandheldStatus['helper'], string> = {
  'not-installed': 'Not on this card yet.',
  waiting: 'On the card. It has not been run on the handheld yet.',
  ready: 'On the card, and it has been run on the handheld.',
  outdated: 'An older version is on the card. Add it again to update it.'
}

const BACKGROUND_OPTIONS: { value: HandheldStatus['settings']['backgrounds']; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'every-start', label: 'Every start' },
  { value: 'every-day', label: 'Every day' }
]

function NoteLine({ note }: { note: Note | null }) {
  if (!note) return null
  return (
    <p className={note.tone === 'warn' ? 'callout result' : 'result'} role="status">
      {note.text}
    </p>
  )
}

function ThemeLine({ theme }: { theme: ThemeBackgrounds }) {
  return (
    <li>
      <span className="row-name">{theme.theme}</span>{' '}
      <span className="muted small">
        {theme.places > 0
          ? `The handheld app can change ${plural(theme.places, 'picture')}.`
          : "Can't be used: it has no background picture the handheld app can change."}
      </span>
    </li>
  )
}

function HandheldApp({ view, status, toolName }: { view: HandheldState; status: HandheldStatus; toolName: string }) {
  const busy = view.helperBusy !== null
  const installed = status.helper !== 'not-installed'
  return (
    <section className="section" aria-labelledby="hh-app">
      <h2 id="hh-app">Handheld app</h2>
      <p>It runs on the handheld. It sets the startup volume and background pictures, and records play time and games that won't start, if you turn that on.</p>
      <p className="muted">{APP_STATE[status.helper]}</p>
      <div className="inline-actions">
        {status.helper !== 'ready' && (
          <button type="button" className="primary" disabled={busy} onClick={view.installHelper}>
            {view.helperBusy === 'installing' ? 'Adding it…' : 'Add it to this card'}
          </button>
        )}
        {installed && (
          <button type="button" className="outline" disabled={busy} onClick={view.removeHelper}>
            {view.helperBusy === 'removing' ? 'Asking…' : 'Remove the handheld app'}
          </button>
        )}
      </div>
      {status.helper === 'waiting' && toolName !== '' && (
        <p>Put the card in your handheld, open Options, then Tools, and choose {toolName}. You only do this once.</p>
      )}
      <NoteLine note={view.helperNote} />
    </section>
  )
}

function Volume({ view }: { view: HandheldState }) {
  const draft = view.draft!
  const sliderId = useId()
  const set = draft.startupVolume !== null
  return (
    <section className="section" aria-labelledby="hh-volume">
      <h2 id="hh-volume">Startup volume</h2>
      <p className="muted">The handheld restarts at full volume. Set a volume here and it is applied at each start.</p>
      <label className="check-line">
        <input type="checkbox" checked={set} onChange={(event) => view.updateDraft({ startupVolume: event.target.checked ? 50 : null })} />
        <span>Set the volume at start-up</span>
      </label>
      {set && (
        <div className="slider-row">
          <label htmlFor={sliderId}>Volume at start</label>
          <input
            id={sliderId}
            type="range"
            min={0}
            max={100}
            step={1}
            value={draft.startupVolume ?? 50}
            onChange={(event) => view.updateDraft({ startupVolume: Number(event.target.value) })}
            aria-valuetext={`${draft.startupVolume ?? 50} out of 100`}
          />
          <output htmlFor={sliderId}>{draft.startupVolume ?? 50}</output>
        </div>
      )}
    </section>
  )
}

function Backgrounds({ view, status }: { view: HandheldState; status: HandheldStatus }) {
  const draft = view.draft!
  const groupName = useId()
  return (
    <section className="section" aria-labelledby="hh-backgrounds">
      <h2 id="hh-backgrounds">Backgrounds</h2>
      <p className="muted">The handheld app can change the menu's background picture at each start, or once a day.</p>
      <fieldset className="segmented background-choice">
        <legend className="sr-only">Change the background</legend>
        {BACKGROUND_OPTIONS.map((option) => (
          <label key={option.value}>
            <input
              type="radio"
              name={groupName}
              value={option.value}
              checked={draft.backgrounds === option.value}
              onChange={() => view.updateDraft({ backgrounds: option.value })}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </fieldset>

      <h3 className="sub">Pictures</h3>
      {status.backgrounds.length === 0 ? (
        <p className="muted">No pictures yet.</p>
      ) : (
        <ul className="pictures">
          {status.backgrounds.map((picture) => (
            <li key={picture.id}>
              {view.thumbs[picture.id] ? (
                <img src={view.thumbs[picture.id]} alt="" width={160} height={120} />
              ) : (
                <span className="thumb-empty" aria-hidden="true" />
              )}
              <span className="small muted block">{picture.name}</span>
              <button type="button" className="link" aria-label={`Remove ${picture.name}`} onClick={() => view.removePicture(picture.id)}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="inline-actions">
        <button type="button" className="outline" disabled={view.picking} onClick={view.addPicture}>
          {view.picking ? 'Choosing…' : 'Add a picture'}
        </button>
      </div>
      <p className="muted small">Pictures are fitted to 640 by 480 and saved as JPEG or PNG, under 2 MB.</p>
      <NoteLine note={view.pictureNote} />

      {status.themes.length > 0 && (
        <>
          <h3 className="sub">Themes</h3>
          <ul className="rows themes">
            {status.themes.map((theme) => (
              <ThemeLine key={theme.theme} theme={theme} />
            ))}
          </ul>
        </>
      )}

      <label className="check-line">
        <input
          type="checkbox"
          checked={draft.screensaver}
          onChange={(event) => view.updateDraft({ screensaver: event.target.checked })}
        />
        <span>Use these for the screensaver too</span>
      </label>
    </section>
  )
}

function Recording({ view }: { view: HandheldState }) {
  const draft = view.draft!
  return (
    <section className="section" aria-labelledby="hh-recording">
      <h2 id="hh-recording">Recording</h2>
      <label className="check-line">
        <input type="checkbox" checked={draft.recordGames} onChange={(event) => view.updateDraft({ recordGames: event.target.checked })} />
        <span>Record play time and games that won't start</span>
      </label>
      <p className="muted small">Stays on your card. Nothing is sent anywhere.</p>
    </section>
  )
}

/** One setting: a plain name, one line of help, and the listed values. "Leave as it is" is the default. */
function EmulatorSetting({ entry, value, onChange }: { entry: SettingEntry; value: string | undefined; onChange: (value: string | null) => void }) {
  const groupName = useId()
  return (
    <fieldset className="emulator-setting">
      <legend className="row-name">{entry.name}</legend>
      <p className="muted small">{entry.help}</p>
      <div className="segmented">
        <label>
          <input type="radio" name={groupName} checked={value === undefined} onChange={() => onChange(null)} />
          <span>Leave as it is</span>
        </label>
        {entry.values.map((choice) => (
          <label key={choice.value}>
            <input type="radio" name={groupName} value={choice.value} checked={value === choice.value} onChange={() => onChange(choice.value)} />
            <span>{choice.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

function EmulatorSettings({ view }: { view: HandheldState }) {
  const choices = view.choices ?? {}
  return (
    <section className="section" aria-labelledby="hh-emulator">
      <h2 id="hh-emulator">Emulator settings</h2>
<<<<<<< HEAD
      <p className="muted">These apply at the next start of the handheld, not while a game is running. Leave as it is keeps the handheld's own setting.</p>
      {SETTINGS_CATALOGUE.map((entry, index) => (
        <Fragment key={entry.id}>
          {entry.group !== SETTINGS_CATALOGUE[index - 1]?.group && <h3 className="sub">{entry.group}</h3>}
          <EmulatorSetting entry={entry} value={choices[entry.id]} onChange={(value) => view.updateChoice(entry.id, value)} />
        </Fragment>
=======
      <p className="muted">These apply at the next start of the handheld, not while a game is running. “Leave as it is” keeps the handheld's own setting.</p>
      {SETTINGS_CATALOGUE.map((entry) => (
        <EmulatorSetting key={entry.id} entry={entry} value={choices[entry.id]} onChange={(value) => view.updateChoice(entry.id, value)} />
>>>>>>> origin/issue-126-settings-access
      ))}
    </section>
  )
}

function LastPlayed({ view }: { view: HandheldState }) {
  const lp = view.lastPlayed
  const [showList, setShowList] = useState(false)
  const { open } = lp
  useEffect(() => {
    if (lp.status === 'idle') open()
  }, [lp.status, open])

  const plan = lp.plan
  const total = plan?.games.length ?? 0
  const recorded = plan?.games.filter((g) => g.recordedHere).length ?? 0
  const picked = lp.picked.size

  return (
    <section className="section" aria-labelledby="hh-last">
      <h2 id="hh-last">Last played</h2>
      {lp.status === 'loading' && <p className="muted">Looking at the list…</p>}
      {lp.status === 'error' && <p className="callout">Couldn't read the Last Played list on this card. Nothing was changed.</p>}
      {lp.status === 'busy' && <p className="callout">Another change to this card is still running. Try again when it finishes.</p>}
      {plan && lp.status !== 'loading' && (
        <>
          <p>
            {plural(total, 'game')} {total === 1 ? 'is' : 'are'} marked as played. {plural(recorded, 'game')} {recorded === 1 ? 'was' : 'were'} played on this
            handheld.
          </p>
          <p className="muted small">The menu's list is built from this. Games it marks as played but this handheld never ran are ticked for clearing.</p>
          {!showList ? (
            <div className="inline-actions">
              <button type="button" className="outline" disabled={total === 0} onClick={() => setShowList(true)}>
                Clean up
              </button>
            </div>
          ) : (
            <>
              <div className="inline-actions">
                <button type="button" className="link" onClick={() => lp.setAll(true)}>
                  Select all
                </button>
                <button type="button" className="link" onClick={() => lp.setAll(false)}>
                  Select none
                </button>
              </div>
              <ul className="rows last-played-list">
                {plan.games.map((game) => (
                  <li key={game.gameId}>
                    <label className="check-line">
                      <input type="checkbox" checked={lp.picked.has(game.gameId)} onChange={() => lp.toggle(game.gameId)} />
                      <span>
                        <span className="row-name">{game.title}</span>{' '}
                        <span className="muted small">
                          {game.console} · {game.recordedHere ? 'Played on this handheld' : 'Not recorded here'}
                        </span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              <div className="inline-actions">
                <button type="button" className="primary" disabled={picked === 0 || lp.cleaning} onClick={lp.clean}>
                  {lp.cleaning ? 'Clearing…' : `Clear ${plural(picked, 'game')} from Last Played`}
                </button>
                <button type="button" className="outline" onClick={() => setShowList(false)}>
                  Hide the list
                </button>
              </div>
            </>
          )}
        </>
      )}
      <NoteLine note={lp.note} />
      {lp.undoId && (
        <p>
          <button type="button" className="link" onClick={lp.putBack}>
            Undo
          </button>
        </p>
      )}
    </section>
  )
}

export function HandheldTab({ view }: { view: HandheldState }) {
  const { ensureLoaded, read } = view
  useEffect(() => {
    ensureLoaded()
  }, [ensureLoaded])

  if (read.status === 'loading') return <p className="muted">Reading the card…</p>
  if (read.status === 'busy')
    return (
      <p className="callout">
        Another change to this card is still running. Try again when it finishes. <button type="button" className="link" onClick={view.reload}>Try again</button>
      </p>
    )
  if (read.status === 'error' || !view.draft || !view.base)
    return (
      <p className="callout">
        {REMOVED_TEXT} <button type="button" className="link" onClick={view.reload}>Try again</button>
      </p>
    )

  const status = read.value
  const helperReady = status.helper === 'ready'
  return (
    <div className="handheld">
      <p className="muted">These settings are kept on the card. The handheld app reads them at each start.</p>
      <HandheldApp view={view} status={status} toolName={view.toolName} />
      <Volume view={view} />
      <Backgrounds view={view} status={status} />
      <Recording view={view} />
      <EmulatorSettings view={view} />
      <div className="save-bar" role="region" aria-label="Save settings">
        <p className="save-state" aria-live="polite">
          {view.dirty ? 'Not saved yet' : view.saveNote?.text ?? ''}
        </p>
        <button type="button" className="primary" disabled={!view.dirty || view.saving} onClick={view.save}>
          {view.saving ? 'Saving…' : 'Save to card'}
        </button>
        {!helperReady && (
          <p className="muted small">
            {status.helper === 'not-installed'
              ? 'These take effect after the handheld app has been added to this card and run on the handheld.'
              : 'These take effect once the handheld app has been run on the handheld.'}
          </p>
        )}
      </div>
      <LastPlayed view={view} />
    </div>
  )
}
