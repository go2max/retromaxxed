import { CardFileListNotice, useFileListStatus } from '../CardFileListNotice'
import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import type { HandheldStatus, ThemeBackgrounds } from '../../../core/handheld-types'
import type { KidGamesCount } from '../../../core/kid-mode'
import { CLOCK_WARNING_TEXT, clockTurningOn, plural, REMOVED_TEXT } from './text'
import { MATCH_SAVED_OPEN_ONCE_TEXT, MATCH_SAVED_TEXT } from '../../../core/clock-match'
import { ConsoleMenu } from './ConsoleMenu'
import { ConsoleCores } from './ConsoleCores'
import { ButtonLayouts } from './ButtonLayouts'
import type { LayoutStart } from '../button-layout-start'
import { Borders } from './Borders'
import { WifiBadge } from './WifiBadge'
import { ProjectFacts } from './ProjectFacts'
import { SpeedPresets } from './SpeedPresets'
import { EFFECT_SETTINGS, EVERY_SETTING, SHAPE_SETTINGS, UI_SETTINGS, type SettingEntry } from '../../../core/handheld-catalogue'
import type { EffectList, EffectOption } from '../../../core/handheld-types'
import { clockFillAllowed, CLOCK_REASON, zoneFill } from '../../../core/clock-fill'
import { useHelpLevel } from '../help-level/useHelpLevel'
import type { HandheldState, Note } from './useHandheld'
import { SHAPE_CAPTION, ShapeDrawing, type ShapeChoice } from './ShapeDrawing'
import { EFFECT_KIND_CAPTION, EffectDrawing, effectKind } from './EffectDrawing'
import './handheld.css'
import { HelpWord } from '../help/HelpWord'
import { AutosaveFill } from './AutosaveFill'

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
      <AutosaveFill view={view} />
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
        <button type="button" className="link" onClick={() => void window.studio.openHandheldSource()}>
          See it on GitHub
        </button>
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
      <p className="muted small">
        {view.base && view.base.settings.startupVolume !== null
          ? `The card has ${view.base.settings.startupVolume} at start-up. Nothing is suggested here.`
          : 'The card has no start-up volume. Nothing is suggested: the handheld keeps its own.'}{' '}
        Sleep is not known to this app on any card, so it is not filled in or changed.
      </p>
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

/** The lowest starting brightness the app allows, in percent of the screen's maximum. Lower could leave the screen unreadable. */
const BRIGHTNESS_FLOOR = 20

function Brightness({ view }: { view: HandheldState }) {
  const draft = view.draft!
  const sliderId = useId()
  const set = draft.startupBrightness !== null && draft.startupBrightness !== undefined
  const value = set ? draft.startupBrightness! : 60
  return (
    <section className="section" aria-labelledby="hh-brightness">
      <h2 id="hh-brightness">Starting brightness</h2>
      <p className="muted">The handheld starts at its own brightness. Set one here and it is applied at each start, after the menu is up.</p>
      <p className="muted small">
        {view.base && view.base.settings.startupBrightness !== null && view.base.settings.startupBrightness !== undefined
          ? `The card has ${view.base.settings.startupBrightness} at start-up. Nothing is suggested here.`
          : 'The card has no starting brightness. Nothing is suggested: the handheld keeps its own.'}{' '}
        The lowest you can pick is {BRIGHTNESS_FLOOR} %, so the screen stays readable.
      </p>
      <p className="muted small">
        You can still change the brightness with the handheld's own buttons (ArkOS's hotkey list: hold R3 and press Up or Down).
        Not tested on a real handheld yet: whether the value still holds once the handheld has finished starting is unknown.
      </p>
      <label className="check-line">
        <input
          type="checkbox"
          checked={set}
          onChange={(event) => view.updateDraft({ startupBrightness: event.target.checked ? 60 : null })}
        />
        <span>Set the brightness at start-up</span>
      </label>
      {set && (
        <div className="slider-row">
          <label htmlFor={sliderId}>Brightness at start</label>
          <input
            id={sliderId}
            type="range"
            min={BRIGHTNESS_FLOOR}
            max={100}
            step={1}
            value={value}
            onChange={(event) => view.updateDraft({ startupBrightness: Number(event.target.value) })}
            aria-valuetext={`${value} percent`}
          />
          <output htmlFor={sliderId}>{value} %</output>
        </div>
      )}
    </section>
  )
}

/** The zones this computer's system knows. Empty when the system can't list them. */
function allZones(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone')
  } catch {
    return []
  }
}

/** This computer's own zone. Offered as a suggestion only; it is never chosen for the person. */
function computerZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null
  } catch {
    return null
  }
}

const ZONE_SHOWN = 60

function TimeZone({ view }: { view: HandheldState }) {
  const draft = view.draft!
  const groupName = useId()
  const searchId = useId()
  const listName = useId()
  const zones = useMemo(allZones, [])
  const here = useMemo(computerZone, [])
  // Whether the person chose a zone. Kept apart from the draft, so choosing the list does not pick a zone for them.
  const [choosing, setChoosing] = useState(draft.timeZone !== null)
  const [query, setQuery] = useState('')
  // "Do it for me": the computer's zone is filled in once, only while the card has no zone and the person has not chosen.
  const { level } = useHelpLevel()
  const [touched, setTouched] = useState(false)
  const fill = useMemo(() => zoneFill(here, zones), [here, zones])
  const [filled, setFilled] = useState(false)
  // Both ways once answered: the zone is suggested with its reason. Nothing is written until Save.
  const canFill = level !== null && !touched && !filled && draft.timeZone === null && fill !== null
  useEffect(() => {
    if (!canFill || fill === null) return
    setFilled(true)
    setChoosing(true)
    view.updateDraft({ timeZone: fill.value })
    // Runs once for this screen: after the person changes anything, the fill is not used again.
  }, [canFill])
  const search = query.trim().toLowerCase()
  const matches = zones.filter((zone) => zone.toLowerCase().includes(search))
  const shown = matches.slice(0, ZONE_SHOWN)
  const suggest = here !== null && draft.timeZone !== here
  return (
    <section className="section" aria-labelledby="hh-zone">
      <h2 id="hh-zone">Time zone</h2>
      <p className="muted">The time zone is applied at the next start of the handheld. Save it to the card, then turn the handheld on.</p>
      <fieldset className="segmented">
        <legend className="sr-only">Time zone</legend>
        <label>
          <input
            type="radio"
            name={groupName}
            checked={!choosing}
            onChange={() => {
              setTouched(true)
              setChoosing(false)
              view.updateDraft({ timeZone: null })
            }}
          />
          <span>Leave as it is</span>
        </label>
        <label>
          <input
            type="radio"
            name={groupName}
            checked={choosing}
            onChange={() => {
              setTouched(true)
              setChoosing(true)
            }}
          />
          <span>Choose a time zone</span>
        </label>
      </fieldset>
      {choosing && (
        <>
          {filled && !touched && fill !== null && draft.timeZone === fill.value && (
            <p className="small">
              {fill?.reason} <span className="muted">Pick another below to change it.</span>
            </p>
          )}
          {suggest && (
            <p className="small">
              This computer is set to {here}.{' '}
              <button type="button" className="link" onClick={() => view.updateDraft({ timeZone: here })}>
                Use {here}
              </button>
            </p>
          )}
          {zones.length === 0 ? (
            <p className="callout">This computer can't list its time zones, so none can be chosen here.</p>
          ) : (
            <>
              <label htmlFor={searchId} className="block">
                Search time zones
              </label>
              <input
                id={searchId}
                type="search"
                className="zone-search"
                value={query}
                placeholder="For example London or Tokyo"
                onChange={(event) => setQuery(event.target.value)}
                autoComplete="off"
              />
              <p className="muted small" aria-live="polite">
                {matches.length === 0
                  ? 'No time zone matches.'
                  : `${plural(matches.length, 'time zone')} match.${matches.length > ZONE_SHOWN ? ` Showing the first ${ZONE_SHOWN}. Type more to narrow the list.` : ''}`}
              </p>
              <ul className="zone-list" aria-labelledby={listName}>
                {shown.map((zone) => (
                  <li key={zone}>
                    <label className="check-line">
                      <input
                        type="radio"
                        name={`${listName}-zone`}
                        value={zone}
                        checked={draft.timeZone === zone}
                        onChange={() => view.updateDraft({ timeZone: zone })}
                      />
                      <span>{zone}</span>
                    </label>
                  </li>
                ))}
              </ul>
              <span id={listName} className="sr-only">
                Time zones
              </span>
            </>
          )}
        </>
      )}
      <p className="muted small">This sets the zone, not the clock. If the time is wrong after the handheld has been off, put it online once.</p>
    </section>
  )
}

function Clock({ view, onOpenBackup }: { view: HandheldState; onOpenBackup: () => void }) {
  const draft = view.draft!
  // Both ways once answered: the clock is set to on once, with the reason, unless the person chose off for this card or touched it.
  const { level } = useHelpLevel()
  const [clockTouched, setClockTouched] = useState(false)
  const [clockFilled, setClockFilled] = useState(false)
  const canFillClock = level !== null && !clockTouched && !clockFilled && !draft.setClock && view.askState !== 'off' && clockFillAllowed(Date.now())
  useEffect(() => {
    if (!canFillClock) return
    setClockFilled(true)
    view.updateDraft({ setClock: true })
    // Once for this screen. Written only with Save to card.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canFillClock])
  return (
    <section className="section" aria-labelledby="hh-clock">
      <h2 id="hh-clock">Clock</h2>
      <p className="muted">
        Many handhelds lose the time when they are switched off, so games that show the time of day can be stuck. This sets
        the handheld's clock from this computer's time at each start.
      </p>
      <div className="clock-routes">
        <p className="muted small">There are two ways to set the time:</p>
        <ul>
          <li>
            With Wi-Fi: put the handheld online once, then check its clock. Many systems set the time by themselves when they are
            online.
          </li>
          <li>Without Wi-Fi: turn on the choice below. The handheld sets the time from this card at each start.</li>
        </ul>
      </div>
      <p className="callout">
        Some games use a real clock, such as some Pokémon games. Changing the clock can change what they show or when events happen.
        Make a save backup before you turn this on.{' '}
        <button type="button" className="link" onClick={onOpenBackup}>
          Go to Backup
        </button>
      </p>
      <label className="check-line">
        <input
          type="checkbox"
          checked={draft.setClock}
          onChange={(event) => {
            setClockTouched(true)
            view.updateDraft({ setClock: event.target.checked })
          }}
        />
        <span>Set the clock from this card</span>
      </label>
      {clockFilled && !clockTouched && draft.setClock && <p className="small">{CLOCK_REASON} <span className="muted">Untick to keep the clock as it is.</span></p>}
      <p className="muted small">
        The time will be close, not exact. The handheld can't know how long it was off, so it uses the later of the time saved on
        this card and the last time a game ended on the handheld. The clock only moves forward, and the hardware clock is not changed.
        Turning this off, or removing the handheld app, removes the setting and the last-seen time. The clock itself stays as it is.
      </p>
      <label className="check-line">
        <input
          type="checkbox"
          checked={view.askState === 'ask'}
          disabled={view.askState !== 'ask' && view.askState !== 'off'}
          onChange={(event) => view.setDontAsk(!event.target.checked)}
        />
        <span>Ask about matching this computer's clock and time zone for this card</span>
      </label>
      {view.askState === 'unavailable' && <p className="muted small">This card can't be told apart on this computer, so it is never asked about.</p>}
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

function SaveCopies({ view }: { view: HandheldState }) {
  const draft = view.draft!
  return (
    <section className="section" aria-labelledby="hh-save-copies">
      <h2 id="hh-save-copies">Save copies</h2>
      <label className="check-line">
        <input type="checkbox" checked={draft.saveCopies} onChange={(event) => view.updateDraft({ saveCopies: event.target.checked })} />
        <span>Keep a second copy of each save on the card</span>
      </label>
      <p className="muted small">
        The handheld keeps the last 5 versions of each save in its own folder, so a save that goes missing can be brought
        back from the handheld. Empty or much smaller saves never replace a good copy. Nothing is sent anywhere.
      </p>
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

/** One console's screen shape: a drawing and plain words for each choice. "Leave as it is" is the default. */
function ShapeSetting({ entry, value, onChange }: { entry: SettingEntry; value: string | undefined; onChange: (value: string | null) => void }) {
  const groupName = useId()
  return (
    <fieldset className="emulator-setting shape-setting">
      <legend className="row-name">{entry.name}</legend>
      <p className="muted small">{entry.help}</p>
      <div className="shape-options">
        <label className="shape-option">
          <span className="shape-head">
            <input type="radio" name={groupName} checked={value === undefined} onChange={() => onChange(null)} />
            <span>Leave as it is</span>
          </span>
          <ShapeDrawing choice="leave" />
          <span className="muted small">{SHAPE_CAPTION.leave}</span>
        </label>
        {entry.values.map((choice) => (
          <label className="shape-option" key={choice.value}>
            <span className="shape-head">
              <input type="radio" name={groupName} value={choice.value} checked={value === choice.value} onChange={() => onChange(choice.value)} />
              <span>{choice.label}</span>
            </span>
            <ShapeDrawing choice={choice.value as ShapeChoice} />
            <span className="muted small">{SHAPE_CAPTION[choice.value as ShapeChoice]}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

/** What the Kid count says, in plain words. Nothing is saved while the count is missing, unreadable or zero. */
function KidCountNote({ state, onOpenGames }: { state: KidGamesCount | 'loading' | null; onOpenGames: () => void }) {
  if (state === 'loading' || state === null) return <p className="muted" role="status">Counting the games marked for children…</p>
  if (state.status === 'failed')
    return <p className="callout" role="alert">The games on this card could not be counted. Kid mode will not be saved.</p>
  if (state.unreadable > 0)
    return (
      <p className="callout" role="alert">
        {plural(state.unreadable, 'game list', 'game lists')} on this card could not be read, so this count may be too low. Kid mode will not be saved
        until they can be read.
      </p>
    )
  if (state.marked === 0)
    return (
      <div className="callout" role="alert">
        <p>No games are marked for children on this card. Kid mode would show an empty menu, so it will not be saved. Nothing is written.</p>
        <p>
          <button type="button" className="link" onClick={onOpenGames}>
            Open the Games tab
          </button>{' '}
          to find the games. This app does not mark games for children yet (see #57), so the mark has to be added by hand for now.
        </p>
      </div>
    )
  return <p className="muted">{plural(state.marked, 'game is marked', 'games are marked')} for children. Kid mode shows only these.</p>
}

/**
 * The handheld's menu mode: Full, Kiosk or Kid. Applied when the handheld starts, before the menu opens. Kid counts the
 * marked games first (reading only), and is not saved without at least one.
 */
function MenuMode({ view, driveId, onOpenGames }: { view: HandheldState; driveId: string; onOpenGames: () => void }) {
  const entry = UI_SETTINGS[0]
  const [kids, setKids] = useState<KidGamesCount | 'loading' | null>(null)
  const choice = entry ? (view.choices ?? {})[entry.id] : undefined
  const wantsKid = choice === 'Kid'
  // The count is read only while Kid is chosen, so the tab does not read every game list on each open.
  useEffect(() => {
    if (!wantsKid) return
    let live = true
    setKids('loading')
    window.studio
      .readKidGames(driveId)
      .then((result) => {
        if (live) setKids(result ?? { status: 'failed' })
      })
      .catch(() => {
        if (live) setKids({ status: 'failed' })
      })
    return () => {
      live = false
    }
  }, [driveId, wantsKid])
  if (!entry) return null
  return (
    <section className="section" aria-labelledby="hh-menu">
      <h2 id="hh-menu">Menu mode</h2>
      <p className="muted">
        The handheld's game menu can show fewer choices. The choice is applied when the handheld starts, before the menu opens. Choosing Full is meant
        to bring the normal menus back at the next start, even when the Tools menu is hidden. That has not been tried on a handheld yet.
      </p>
      <p className="muted">
        <strong>Full</strong>: every menu, as the handheld normally shows them.
      </p>
      <p className="muted">
        <strong>Kiosk</strong>: fewer menus. Which ones are hidden has not been checked on a real handheld.
      </p>
      <p className="muted">
        <strong>Kid</strong>: only the games marked for children. Needs at least one marked game.
      </p>
      <p className="muted">The computer can't read the handheld's own menu mode. This shows the choice saved on this card.</p>
      <EmulatorSetting entry={entry} value={choice} onChange={(value) => view.updateChoice(entry.id, value)} />
      {wantsKid && <KidCountNote state={kids} onOpenGames={onOpenGames} />}
      <h3 className="sub">Unlock on the handheld</h3>
      <p className="muted">
        On the handheld, press these in order: Up, Up, Down, Down, Left, Right, Left, Right, B, A. This is EmulationStation's default. One person
        reported that it did not work for them, so do not rely on it. Anyone with the card can change this setting back; it is not a lock.
      </p>
    </section>
  )
}

/** Where the screen-effect list stands: still being read, the card could not be read, the handheld has not listed yet, or the list. */
type EffectsState = { state: 'loading' } | { state: 'unreadable' } | { state: 'not-listed' } | { state: 'listed'; list: EffectList }

function effectsState(view: HandheldState): EffectsState {
  if (view.read.status === 'loading' || view.read.status === 'busy') return { state: 'loading' }
  if (view.read.status === 'error') return { state: 'unreadable' }
  const list = view.read.value.effects
  return list === null ? { state: 'not-listed' } : { state: 'listed', list }
}

/** Plain words for the RetroArch folders a preset is in. */
function foldersText(builds: EffectOption['builds']): string {
  if (builds.length === 2) return 'Found in 64-bit and 32-bit RetroArch'
  return builds[0] === '64' ? 'Found in 64-bit RetroArch' : 'Found in 32-bit RetroArch'
}

function passesText(passes: number | null): string {
  if (passes === null) return 'Pass count not stated'
  return passes === 1 ? '1 pass' : `${passes} passes`
}

/** One console's screen effect: "None", then the presets the handheld listed, each with a drawing. */
function EffectSetting({ entry, value, list, onChange }: { entry: SettingEntry; value: string | undefined; list: EffectList; onChange: (value: string | null) => void }) {
  const groupName = useId()
  const chosenListed = value === undefined || list.options.some((option) => option.name === value)
  return (
    <fieldset className="emulator-setting shape-setting effect-setting">
      <legend className="row-name">{entry.name}</legend>
      <p className="muted small">{entry.help}</p>
      <div className="shape-options">
        <label className="shape-option">
          <span className="shape-head">
            <input type="radio" name={groupName} checked={value === undefined} onChange={() => onChange(null)} />
            <span>None</span>
          </span>
          <ShapeDrawing choice="leave" />
          <span className="muted small">Nothing is added for this <HelpWord id="system">system</HelpWord>.</span>
        </label>
        {list.options.map((option) => (
          <label className="shape-option" key={option.name}>
            <span className="shape-head">
              <input type="radio" name={groupName} value={option.name} checked={value === option.name} onChange={() => onChange(option.name)} />
              <span className="effect-name">{option.name}</span>
            </span>
            <EffectDrawing kind={effectKind(option.name)} />
            <span className="muted small">{EFFECT_KIND_CAPTION[effectKind(option.name)]}</span>
            <span className="muted small">{passesText(option.passes)}. {foldersText(option.builds)}.</span>
          </label>
        ))}
        {!chosenListed && value !== undefined && (
          <label className="shape-option effect-gone" aria-disabled="true">
            <span className="shape-head">
              <input type="radio" name={groupName} checked disabled />
              <span className="effect-name">{value}</span>
            </span>
            <span className="muted small">Not on this handheld any more. Nothing is written for it. Pick None, or another effect.</span>
          </label>
        )}
      </div>
    </fieldset>
  )
}

function EffectsSection({ view }: { view: HandheldState }) {
  const choices = view.choices ?? {}
  const effects = effectsState(view)
  let body: ReactNode
  if (effects.state === 'loading') body = <p className="muted">Reading the card…</p>
  else if (effects.state === 'unreadable') body = <p className="muted">The card could not be read, so the effects on the handheld are not shown.</p>
  else if (effects.state === 'not-listed') body = <p className="muted">Start the handheld once with our app, then the effects on it show here.</p>
  else {
    const { list } = effects
    body = (
      <>
        {list.folders === 0 && <p className="muted">RetroArch's shader folders were not found on the handheld, so there is nothing to choose from.</p>}
        {list.folders > 0 && list.options.length === 0 && <p className="muted">No screen effects were found in RetroArch's shader folders on the handheld.</p>}
        {list.skipped > 0 && (
          <p className="muted small">
            {list.skipped === 1 ? 'One effect was' : `${list.skipped} effects were`} left out, because {list.skipped === 1 ? 'its name has' : 'their names have'}{' '}
            characters this app does not use.
          </p>
        )}
        {EFFECT_SETTINGS.map((entry) => (
          <EffectSetting key={entry.id} entry={entry} value={choices[entry.id]} list={list} onChange={(value) => view.updateChoice(entry.id, value)} />
        ))}
      </>
    )
  }
  return (
    <section className="section" aria-labelledby="hh-effect">
      <h2 id="hh-effect">Screen effect</h2>
      <p className="muted">
        Each console is set on its own. Only effects already on the handheld are offered, and only the NES, SNES, Game Boy and Mega Drive cores
        are changed. Heavy effects can slow games down; the light ones are listed first.
      </p>
      <p className="muted small">Not sure? Choose None. It is the quickest, and nothing is written for that console.</p>
      {body}
    </section>
  )
}

function EmulatorSettings({ view }: { view: HandheldState }) {
  const choices = view.choices ?? {}
  // The menu mode has its own section (MenuMode), with its warning.
  const listed = EVERY_SETTING.filter((entry) => entry.file !== 'shape_core' && entry.file !== 'es_settings')
  return (
    <>
      <section className="section" aria-labelledby="hh-emulator">
        <h2 id="hh-emulator">Emulator settings</h2>
        <p className="muted">These apply at the next start of the handheld, not while a game is running. “Leave as it is” keeps the handheld's own setting.</p>
        {listed.map((entry, index) => (
          <Fragment key={entry.id}>
            {entry.group !== listed[index - 1]?.group && <h3 className="sub">{entry.group}</h3>}
            <EmulatorSetting entry={entry} value={choices[entry.id]} onChange={(value) => view.updateChoice(entry.id, value)} />
          </Fragment>
        ))}
      </section>
      <section className="section" aria-labelledby="hh-shape">
        <h2 id="hh-shape">Screen shape</h2>
        <p className="muted">
          Each console is set on its own, and only RetroArch's NES, SNES, Game Boy and Mega Drive cores are changed. The drawings show a sample
          picture on a 640 by 480 screen, the size this app fits pictures to. The handheld's own screen may be a different size.
        </p>
        {SHAPE_SETTINGS.map((entry) => (
          <ShapeSetting key={entry.id} entry={entry} value={choices[entry.id]} onChange={(value) => view.updateChoice(entry.id, value)} />
        ))}
      </section>
      <EffectsSection view={view} />
    </>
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

export function HandheldTab({
  view,
  driveId,
  onOpenBackup,
  onOpenGames,
  layoutStart
}: {
  view: HandheldState
  driveId: string
  onOpenBackup: () => void
  onOpenGames: () => void
  layoutStart: LayoutStart | null
}) {
  const { ensureLoaded, read } = view
  const [clockAsk, setClockAsk] = useState(false)
  const fileList = useFileListStatus(driveId)
  const clockAskRef = useRef<HTMLElement>(null)
  // The warning sits above the sticky save bar: bring it into view, so it is read before the save.
  useEffect(() => {
    if (clockAsk) clockAskRef.current?.scrollIntoView({ block: 'center' })
  }, [clockAsk])
  useEffect(() => {
    ensureLoaded()
  }, [ensureLoaded])
  // "Yes, match it" on the card's Overview: the same warning and backup offer, before the save.
  const { matchTick } = view
  useEffect(() => {
    if (matchTick > 0) setClockAsk(true)
  }, [matchTick])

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
  const clockOn = clockTurningOn(view.base.settings, view.draft)
  // The zone changes with the clock when "Yes, match it" was pressed, so the same warning covers both.
  const zoneChanged = view.draft.timeZone !== view.base.settings.timeZone
  return (
    <div className="handheld">
      {fileList && <CardFileListNotice status={fileList} driveId={driveId} />}
      <p className="muted">These settings are kept on the card. The handheld app reads them at each start.</p>
      <section className="section" aria-labelledby="hh-wifi">
        <h2 id="hh-wifi">Wi-Fi</h2>
        <WifiBadge driveId={driveId} />
      </section>
      <HandheldApp view={view} status={status} toolName={view.toolName} />
      <Volume view={view} />
      <Brightness view={view} />
      <TimeZone view={view} />
      <Clock view={view} onOpenBackup={onOpenBackup} />
      <Backgrounds view={view} status={status} />
      <Recording view={view} />
      <SaveCopies view={view} />
      <SpeedPresets view={view} />
      <MenuMode view={view} driveId={driveId} onOpenGames={onOpenGames} />
      <EmulatorSettings view={view} />
      {(clockOn || zoneChanged) && clockAsk && (
        <section className="clock-ask" ref={clockAskRef} tabIndex={-1} aria-labelledby="hh-clock-ask">
          <h2 id="hh-clock-ask">Before you change the clock</h2>
          <p>{CLOCK_WARNING_TEXT}</p>
          <p className="clock-ask-buttons">
            <button type="button" className="link" onClick={onOpenBackup}>
              Go to Backup
            </button>
            <button type="button" onClick={() => setClockAsk(false)}>
              Not now
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => {
                setClockAsk(false)
                void view.save()
              }}
            >
              Save and set the clock
            </button>
          </p>
        </section>
      )}
      <div className="save-bar" role="region" aria-label="Save settings">
        <p className="save-state" aria-live="polite">
          {view.dirty ? 'Not saved yet' : view.matchSaved ? (status.helper === 'ready' ? MATCH_SAVED_TEXT : MATCH_SAVED_OPEN_ONCE_TEXT) : view.saveNote?.text ?? ''}
        </p>
        <button
          type="button"
          className="primary"
          disabled={!view.dirty || view.saving}
          onClick={() => {
            // The clock is changed only by this save: ask first, so the warning and the backup offer come before any change.
            if (clockOn) setClockAsk(true)
            else void view.save()
          }}
        >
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
      {/* After the save bar, so the bar (sticky to the bottom of the window) never covers these rows. */}
      <ConsoleMenu driveId={driveId} />
      <ConsoleCores driveId={driveId} />
      <ButtonLayouts driveId={driveId} start={layoutStart} />
      <Borders driveId={driveId} settingsVersion={view.read.status === 'ready' ? view.read.value.version : null} />
      <LastPlayed view={view} />
      <ProjectFacts driveId={driveId} />
    </div>
  )
}
