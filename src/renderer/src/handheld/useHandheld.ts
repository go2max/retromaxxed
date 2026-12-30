import { useCallback, useEffect, useRef, useState } from 'react'
import type { HandheldSettings, HandheldStatus, LastPlayedPlan } from '../../../core/handheld-types'
import type { Busy, PictureOutcome } from '../../../preload/handheld-api'
import { chosenDuplicates } from '../duplicate-prefs'
import { BUSY_TEXT, FAILED_TEXT, REMOVED_TEXT, SAVE_COPIES_REMOVE_TEXT, isBusy } from './text'
import { AUTOSAVE_CHOICE, AUTOSAVE_DEFAULT, autosaveToInstall, type AutosaveValue } from '../../../core/autosave-offer'

export type ReadState = { status: 'loading' } | { status: 'ready'; value: HandheldStatus } | { status: 'busy' } | { status: 'error' }

export interface Note {
  tone: 'good' | 'warn'
  text: string
}

export interface LastPlayedView {
  /** Idle until "Clean up" is pressed. */
  status: 'idle' | 'loading' | 'ready' | 'error' | 'busy'
  plan: LastPlayedPlan | null
  /** Games ticked for clearing. */
  picked: ReadonlySet<string>
  cleaning: boolean
  note: Note | null
  /** Set after a clear, so the person can put it back. */
  undoId: string | null
  open: () => void
  close: () => void
  toggle: (gameId: string) => void
  setAll: (value: boolean) => void
  clean: () => void
  putBack: () => void
}

const PICTURE_MESSAGES: Record<Extract<PictureOutcome, { status: 'failed' }>['reason'], string> = {
  'not-picture': "That file isn't a PNG or JPEG picture.",
  'card-file-list': 'Nothing was changed. This card\'s file list is damaged. Back up this card first.',
  'too-large': 'That picture is too large to use. Try a smaller one.',
  unreadable: "That file couldn't be read.",
  'card-full': 'The card is full, so the picture was not added.',
  'card-removed': REMOVED_TEXT,
  'not-supported': "This card can't take pictures from this app.",
  invalid: FAILED_TEXT,
  other: FAILED_TEXT,
  'settings-unreadable': FAILED_TEXT,
  'all-hidden': FAILED_TEXT,
  'games-unreadable': FAILED_TEXT,
  'no-kid-games': FAILED_TEXT,
  'effect-not-listed': FAILED_TEXT
}

function sameSettings(a: HandheldSettings, b: HandheldSettings): boolean {
  return a.startupVolume === b.startupVolume && (a.startupBrightness ?? null) === (b.startupBrightness ?? null) && a.timeZone === b.timeZone && a.backgrounds === b.backgrounds && a.screensaver === b.screensaver && a.recordGames === b.recordGames && a.saveCopies === b.saveCopies && a.setClock === b.setClock
}

function sameChoices(a: Record<string, string>, b: Record<string, string>): boolean {
  const ids = new Set([...Object.keys(a), ...Object.keys(b)])
  return [...ids].every((id) => a[id] === b[id])
}

/** Everything on the Handheld tab: the helper, the settings draft, pictures, and Last Played. Held per card. */
export function useHandheld(driveId: string) {
  const [read, setRead] = useState<ReadState>({ status: 'loading' })
  // The settings as read from the card, and the draft the person is editing. The draft is only replaced by the card on the first read.
  const [base, setBase] = useState<{ settings: HandheldSettings; version: string | null; choices: Record<string, string> } | null>(null)
  const [draft, setDraft] = useState<HandheldSettings | null>(null)
  // The emulator settings: "leave as it is" is the absence of an id. Only the choices the person made are kept here.
  const [draftChoices, setDraftChoices] = useState<Record<string, string> | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveNote, setSaveNote] = useState<Note | null>(null)
  const [helperBusy, setHelperBusy] = useState<'installing' | 'removing' | null>(null)
  const [helperNote, setHelperNote] = useState<Note | null>(null)
  /** The name the handheld's Tools menu gives the app. Empty until it is known. */
  const [toolName, setToolName] = useState('')
  const [pictureNote, setPictureNote] = useState<Note | null>(null)
  /** Whether the clock question may be asked for this card. "unavailable": the card can't be told apart here. */
  const [askState, setAskState] = useState<'loading' | 'ask' | 'off' | 'unavailable'>('loading')
  /** Counts each time "Yes, match it" starts, so the screen shows the clock warning once per press. */
  const [matchTick, setMatchTick] = useState(0)
  /** The card's clock and zone as the question saw them, before the Handheld page has read the card. */
  const [clockCard, setClockCard] = useState<{ helperOnCard: boolean; setClock: boolean; timeZone: string | null } | null>(null)
  /** "Not now": until this card is taken out, because the card's page and this state go with it. */
  const [notNow, setNotNow] = useState(false)
  /** "Yes" pressed before the settings were read: applied once they are here. */
  const [wanted, setWanted] = useState<{ zone: string | null } | null>(null)
  /** Set after the save that came from "Yes, match it" went through. */
  const [matchSaved, setMatchSaved] = useState(false)
  const matchPending = useRef(false)
  // "Write in-game saves to the card" for a new card (#383): the value offered with the install, and "Turn it on" from the Saves tab.
  const [newAutosave, setNewAutosave] = useState<AutosaveValue>(AUTOSAVE_DEFAULT)
  const [wantedAutosave, setWantedAutosave] = useState(false)
  const [picking, setPicking] = useState(false)
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [lastPlayed, setLastPlayed] = useState<Omit<LastPlayedView, 'open' | 'close' | 'toggle' | 'setAll' | 'clean' | 'putBack'>>({
    status: 'idle',
    plan: null,
    picked: new Set(),
    cleaning: false,
    note: null,
    undoId: null
  })
  const mounted = useRef(true)
  const started = useRef(false)
  const thumbUrls = useRef<Map<string, string>>(new Map())
  const lastPlayedRun = useRef(0)

  useEffect(() => {
    mounted.current = true
    const urls = thumbUrls.current
    return () => {
      mounted.current = false
      for (const url of urls.values()) URL.revokeObjectURL(url)
      urls.clear()
    }
  }, [])

  /** Reads the card again. Keeps the draft the person is editing; only a first read sets it. */
  const reload = useCallback(async () => {
    let result: HandheldStatus | Busy | null
    try {
      result = await window.studio.readHandheld(driveId)
    } catch {
      if (mounted.current) setRead({ status: 'error' })
      return
    }
    if (!mounted.current) return
    if (result === null) {
      setRead({ status: 'error' })
      return
    }
    if (isBusy(result)) {
      setRead({ status: 'busy' })
      return
    }
    const next: HandheldStatus = result
    setRead({ status: 'ready', value: next })
    setBase({ settings: next.settings, version: next.version, choices: next.choices })
    setDraft((current) => current ?? next.settings)
    setDraftChoices((current) => current ?? next.choices)
    // Thumbnails for pictures not yet loaded. Pictures that are gone lose theirs.
    const ids = new Set(next.backgrounds.map((p) => p.id))
    for (const [id, url] of thumbUrls.current) {
      if (!ids.has(id)) {
        URL.revokeObjectURL(url)
        thumbUrls.current.delete(id)
      }
    }
    for (const picture of next.backgrounds) {
      if (thumbUrls.current.has(picture.id)) continue
      const image = await window.studio.pictureImage(driveId, picture.id).catch(() => null)
      if (!mounted.current || !image) continue
      const url = URL.createObjectURL(new Blob([new Uint8Array(image.data)], { type: image.type }))
      thumbUrls.current.set(picture.id, url)
      setThumbs((current) => ({ ...current, [picture.id]: url }))
    }
  }, [driveId])

  const ensureLoaded = useCallback(() => {
    if (started.current) return
    started.current = true
    void reload()
    void window.studio.handheldToolName().then((name) => mounted.current && setToolName(name), () => undefined)
  }, [reload])

  /** What the clock question needs. Only looks at the card, so it may run as soon as the card is opened. */
  const askStarted = useRef(false)
  const ensureAsk = useCallback(() => {
    if (askStarted.current) return
    askStarted.current = true
    void window.studio.clockAskGet(driveId).then(
      (answer) => {
        if (!mounted.current) return
        setClockCard(answer?.card ?? null)
        if (answer === null || !answer.remembered) setAskState('unavailable')
        else setAskState(answer.dontAsk ? 'off' : 'ask')
      },
      () => mounted.current && setAskState('unavailable')
    )
  }, [driveId])

  /** "Don't ask for this card", or back on. Kept on this computer only. */
  const setDontAsk = useCallback(
    (dontAsk: boolean) => {
      void window.studio.clockAskSet(driveId, dontAsk).then(
        (done) => {
          if (mounted.current && done === true) setAskState(dontAsk ? 'off' : 'ask')
        },
        () => undefined
      )
    },
    [driveId]
  )

  /**
   * "Yes, match it": sets the clock choice on, and the zone when one is given. Nothing is written here: the person
   * confirms the backup warning and then the existing save writes both together.
   */
  const startMatch = useCallback((zone: string | null) => {
    setMatchSaved(false)
    setSaveNote(null)
    setWanted({ zone })
    ensureLoaded()
  }, [ensureLoaded])

  /** "Turn it on" from the Saves tab: sets the save setting on the draft, for the existing save to write (with its preview). */
  const startAutosave = useCallback(() => {
    setSaveNote(null)
    setWantedAutosave(true)
    ensureLoaded()
  }, [ensureLoaded])

  useEffect(() => {
    if (!wantedAutosave || draftChoices === null) return
    setWantedAutosave(false)
    setDraftChoices((current) => (current ? { ...current, [AUTOSAVE_CHOICE]: AUTOSAVE_DEFAULT } : current))
  }, [wantedAutosave, draftChoices])

  useEffect(() => {
    if (wanted === null || draft === null) return
    const { zone } = wanted
    setWanted(null)
    setDraft((current) => (current ? { ...current, setClock: true, ...(zone !== null ? { timeZone: zone } : {}) } : current))
    matchPending.current = true
    setMatchTick((n) => n + 1)
  }, [wanted, draft])

  const dirty =
    draft !== null && base !== null && (!sameSettings(draft, base.settings) || (draftChoices !== null && !sameChoices(draftChoices, base.choices)))

  const updateDraft = useCallback((patch: Partial<HandheldSettings>) => {
    setDraft((current) => (current ? { ...current, ...patch } : current))
    setSaveNote(null)
  }, [])

  /** Sets one emulator setting to a listed value, or back to "leave as it is" with null. */
  const updateChoice = useCallback((id: string, value: string | null) => {
    setDraftChoices((current) => {
      if (!current) return current
      const next = { ...current }
      if (value === null) delete next[id]
      else next[id] = value
      return next
    })
    setSaveNote(null)
  }, [])

  const save = useCallback(async () => {
    if (!draft || !base || !draftChoices || saving) return
    // Turning the save copies off: ask whether the copies on the cards go too. Nothing is removed unless the answer is yes.
    const removeCopies = base.settings.saveCopies && !draft.saveCopies && window.confirm(SAVE_COPIES_REMOVE_TEXT)
    setSaving(true)
    setSaveNote(null)
    try {
      const outcome = await window.studio.saveHandheld(driveId, draft, base.version, draftChoices, removeCopies, chosenDuplicates())
      if (!mounted.current) return
      if (outcome === null) setSaveNote({ tone: 'warn', text: REMOVED_TEXT })
      else if (isBusy(outcome)) setSaveNote({ tone: 'warn', text: BUSY_TEXT })
      else if (outcome.status === 'done') {
        setSaveNote({ tone: 'good', text: 'Saved to the card.' })
        if (matchPending.current) {
          matchPending.current = false
          setMatchSaved(true)
        }
        await reload()
      } else if (outcome.status === 'changed') {
        setSaveNote({
          tone: 'warn',
          text: 'The settings changed on the card since they were read. Nothing was saved. Look again, then save.'
        })
        await reload()
      } else if (outcome.status === 'failed') {
        setSaveNote({
          tone: 'warn',
          text:
            outcome.reason === 'invalid'
              ? "Those settings can't be saved. Check the volume and try again."
              : outcome.reason === 'no-kid-games'
                ? 'No games are marked for children on this card, so Kid mode was not saved. Nothing was written.'
                : outcome.reason === 'games-unreadable'
                  ? "Some game lists on this card couldn't be read, so Kid mode was not saved. Nothing was written."
                  : outcome.reason === 'effect-not-listed'
                    ? 'One of the screen effects is not on the handheld any more, so nothing was saved. Pick another effect or None.'
                    : FAILED_TEXT
        })
      }
    } catch {
      if (mounted.current) setSaveNote({ tone: 'warn', text: FAILED_TEXT })
    } finally {
      if (mounted.current) setSaving(false)
    }
  }, [draft, base, draftChoices, saving, driveId, reload])

  const runHelper = useCallback(
    async (kind: 'installing' | 'removing') => {
      if (helperBusy) return
      setHelperBusy(kind)
      setHelperNote(null)
      try {
        // The save setting goes with the install only for a card without the app, and only when the card has no choice of its own.
        const offer = read.status === 'ready' && read.value.helper === 'not-installed' ? autosaveToInstall(read.value.choices, newAutosave) : null
        const outcome = kind === 'installing' ? await window.studio.installHelper(driveId, offer) : await window.studio.requestHelperRemoval(driveId)
        if (!mounted.current) return
        if (outcome === null) setHelperNote({ tone: 'warn', text: REMOVED_TEXT })
        else if (isBusy(outcome)) setHelperNote({ tone: 'warn', text: BUSY_TEXT })
        else if (outcome.status === 'failed') {
          setHelperNote({
            tone: 'warn',
            text: outcome.reason === 'card-removed' ? REMOVED_TEXT : outcome.reason === 'card-full' ? 'The card is full, so the handheld app was not copied.' : FAILED_TEXT
          })
        } else if (kind === 'installing') {
          setHelperNote({ tone: 'good', text: 'Added to the card.' })
        } else {
          setHelperNote({
            tone: 'good',
            text: 'Asked. The next time you run the app from the handheld\'s Tools menu, it removes itself.'
          })
        }
        await reload()
      } catch {
        if (mounted.current) setHelperNote({ tone: 'warn', text: FAILED_TEXT })
      } finally {
        if (mounted.current) setHelperBusy(null)
      }
    },
    [driveId, helperBusy, read, newAutosave, reload]
  )

  const addPicture = useCallback(async () => {
    if (picking) return
    setPicking(true)
    setPictureNote(null)
    try {
      const outcome = await window.studio.pickPicture(driveId)
      if (!mounted.current) return
      if (outcome === null) setPictureNote({ tone: 'warn', text: REMOVED_TEXT })
      else if (outcome.status === 'cancelled') setPictureNote(null)
      else if (isBusy(outcome)) setPictureNote({ tone: 'warn', text: BUSY_TEXT })
      else if (outcome.status === 'added') {
        setPictureNote({ tone: 'good', text: `Added ${outcome.name}. It was fitted to the screen size.` })
        await reload()
      } else setPictureNote({ tone: 'warn', text: PICTURE_MESSAGES[outcome.reason] })
    } catch {
      if (mounted.current) setPictureNote({ tone: 'warn', text: FAILED_TEXT })
    } finally {
      if (mounted.current) setPicking(false)
    }
  }, [driveId, picking, reload])

  const removePicture = useCallback(
    async (pictureId: string) => {
      setPictureNote(null)
      try {
        const outcome = await window.studio.removePicture(driveId, pictureId)
        if (!mounted.current) return
        if (outcome === null) setPictureNote({ tone: 'warn', text: REMOVED_TEXT })
        else if (isBusy(outcome)) setPictureNote({ tone: 'warn', text: BUSY_TEXT })
        else if (outcome.status === 'done') {
          setPictureNote({ tone: 'good', text: 'Taken out of the rotation. It was moved to the card\'s archive folder, not deleted.' })
          await reload()
        } else setPictureNote({ tone: 'warn', text: FAILED_TEXT })
      } catch {
        if (mounted.current) setPictureNote({ tone: 'warn', text: FAILED_TEXT })
      }
    },
    [driveId, reload]
  )

  /* Last played */

  const loadPlan = useCallback(async () => {
    const run = ++lastPlayedRun.current
    setLastPlayed((s) => ({ ...s, status: 'loading', note: null, undoId: null }))
    try {
      const plan = await window.studio.lastPlayedPlan(driveId)
      if (!mounted.current || run !== lastPlayedRun.current) return
      if (plan === null) {
        setLastPlayed((s) => ({ ...s, status: 'error', plan: null }))
        return
      }
      setLastPlayed((s) => ({
        ...s,
        status: 'ready',
        plan,
        picked: new Set(plan.games.filter((g) => !g.recordedHere).map((g) => g.gameId))
      }))
    } catch {
      if (mounted.current) setLastPlayed((s) => ({ ...s, status: 'error', plan: null }))
    }
  }, [driveId])

  const clean = useCallback(async () => {
    const plan = lastPlayed.plan
    const ids = [...lastPlayed.picked]
    if (!plan || ids.length === 0 || lastPlayed.cleaning) return
    setLastPlayed((s) => ({ ...s, cleaning: true, note: null, undoId: null }))
    try {
      const outcome = await window.studio.cleanLastPlayed(driveId, ids, plan.version)
      if (!mounted.current) return
      if (outcome === null) setLastPlayed((s) => ({ ...s, note: { tone: 'warn', text: REMOVED_TEXT } }))
      else if (isBusy(outcome)) setLastPlayed((s) => ({ ...s, note: { tone: 'warn', text: BUSY_TEXT } }))
      else if (outcome.status === 'done') {
        setLastPlayed((s) => ({
          ...s,
          note: { tone: 'good', text: `Cleared ${ids.length === 1 ? '1 game' : `${ids.length} games`} from Last Played.` },
          undoId: outcome.undoId
        }))
        await loadPlan()
      } else if (outcome.status === 'changed') {
        setLastPlayed((s) => ({ ...s, note: { tone: 'warn', text: 'The list changed since you opened it, so nothing was cleared. Open it again.' } }))
      } else {
        setLastPlayed((s) => ({ ...s, note: { tone: 'warn', text: FAILED_TEXT } }))
      }
    } catch {
      if (mounted.current) setLastPlayed((s) => ({ ...s, note: { tone: 'warn', text: FAILED_TEXT } }))
    } finally {
      if (mounted.current) setLastPlayed((s) => ({ ...s, cleaning: false }))
    }
  }, [driveId, lastPlayed.plan, lastPlayed.picked, lastPlayed.cleaning, loadPlan])

  const putBackLastPlayed = useCallback(async () => {
    const undoId = lastPlayed.undoId
    if (!undoId) return
    try {
      const outcome = await window.studio.putBack(driveId, undoId)
      if (!mounted.current) return
      if (outcome !== null && !isBusy(outcome) && outcome.status === 'done') {
        setLastPlayed((s) => ({ ...s, note: { tone: 'good', text: 'Put back. Last Played is as it was.' }, undoId: null }))
        await loadPlan()
      } else {
        setLastPlayed((s) => ({ ...s, note: { tone: 'warn', text: outcome !== null && isBusy(outcome) ? BUSY_TEXT : FAILED_TEXT } }))
      }
    } catch {
      if (mounted.current) setLastPlayed((s) => ({ ...s, note: { tone: 'warn', text: FAILED_TEXT } }))
    }
  }, [driveId, lastPlayed.undoId, loadPlan])

  const lastPlayedView: LastPlayedView = {
    ...lastPlayed,
    open: () => void loadPlan(),
    close: () => setLastPlayed((s) => ({ ...s, status: 'idle', plan: null, note: null, undoId: null })),
    toggle: (gameId) =>
      setLastPlayed((s) => {
        const picked = new Set(s.picked)
        if (picked.has(gameId)) picked.delete(gameId)
        else picked.add(gameId)
        return { ...s, picked }
      }),
    setAll: (value) =>
      setLastPlayed((s) => ({
        ...s,
        picked: value ? new Set(s.plan?.games.map((g) => g.gameId) ?? []) : new Set()
      })),
    clean: () => void clean(),
    putBack: () => void putBackLastPlayed()
  }

  return {
    read,
    base,
    draft,
    choices: draftChoices,
    updateChoice,
    dirty,
    updateDraft,
    save,
    saving,
    saveNote,
    helperBusy,
    helperNote,
    toolName,
    installHelper: () => void runHelper('installing'),
    // The save setting shown with the install: only for a card without the app and with no choice of its own.
    autosaveOffered: read.status === 'ready' && read.value.helper === 'not-installed' && read.value.choices[AUTOSAVE_CHOICE] === undefined,
    newAutosave,
    setNewAutosave,
    startAutosave,
    removeHelper: () => void runHelper('removing'),
    pictureNote,
    picking,
    thumbs,
    addPicture: () => void addPicture(),
    removePicture: (id: string) => void removePicture(id),
    ensureLoaded,
    askState,
    ensureAsk,
    clockCard,
    notNow,
    sayNotNow: () => setNotNow(true),
    setDontAsk,
    matchTick,
    matchSaved,
    startMatch,
    reload: () => void reload(),
    lastPlayed: lastPlayedView
  }
}

export type HandheldState = ReturnType<typeof useHandheld>
