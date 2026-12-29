import { useEffect, useMemo, useState } from 'react'
import type { Colour, GameView, MissingView, RuleField, TagScreen, TagView } from '../../../../core/game-tags'
import type { ToolResult } from '../../../../core/tool-types'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

/* The window never imports the core (it reads files). These names match COLOURS in src/core/game-tags.ts. */
const COLOURS: { id: Colour; label: string }[] = [
  { id: 'red', label: 'Red' },
  { id: 'orange', label: 'Orange' },
  { id: 'green', label: 'Green' },
  { id: 'teal', label: 'Teal' },
  { id: 'blue', label: 'Blue' },
  { id: 'purple', label: 'Purple' },
  { id: 'pink', label: 'Pink' },
  { id: 'grey', label: 'Grey' }
]
const LABEL = Object.fromEntries(COLOURS.map((c) => [c.id, c.label])) as Record<Colour, string>

const STARTERS: { name: string; color: Colour }[] = [
  { name: 'Co-op', color: 'blue' },
  { name: 'Beaten', color: 'green' },
  { name: 'Kids', color: 'pink' },
  { name: 'To play', color: 'orange' }
]

const PAGE = 200
const MAX_NAME = 40

type Outcome = { status: 'done' | 'refused' | 'changed'; reason?: string; screen?: TagScreen }
type Open = { id: string; mode: 'rename' | 'colour' | 'merge' | 'delete' } | null

const PROBLEMS: Record<'busy' | 'card-gone' | 'cancelled' | 'failed', string> = {
  busy: 'Something else is using the card. Wait for it to finish, then try again.',
  'card-gone': 'The card was taken out. Put it back in and try again.',
  cancelled: 'Stopped.',
  failed: "That didn't work. Try again, and check the card is still in."
}

function problem(result: Exclude<ToolResult, { ok: true }>): string {
  return PROBLEMS[result.reason]
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`

function Swatch({ color }: { color: Colour }) {
  return <span className={`gt-swatch gt-${color}`} aria-hidden="true" />
}

function ConfirmRow({ text, action, onConfirm, onCancel, busy }: { text: string; action: string; onConfirm: () => void; onCancel: () => void; busy: boolean }) {
  return (
    <div className="gt-panel">
      <p>{text}</p>
      <p className="gt-actions">
        <button type="button" className="outline" onClick={onConfirm} disabled={busy}>
          {action}
        </button>
        <button type="button" className="link" onClick={onCancel}>
          Cancel
        </button>
      </p>
    </div>
  )
}

/* Rules: the window's copy of the names. The core checks every choice again before it is saved. */
const RULE_LABEL: Record<RuleField, string> = {
  console: 'Console',
  genre: 'Genre',
  region: 'Region in the file name',
  players: 'Players',
  year: 'Year'
}
const LACK_WORD: Record<RuleField, string> = { console: 'console', genre: 'genre', region: 'region', players: 'players', year: 'year' }
const RULE_NOTE: Record<RuleField, string> = {
  console: 'The console the game is in.',
  genre: 'Matches any genre that contains these letters, so "Role" finds "Role playing game".',
  region: 'Read from the file name, such as (USA). Many files have none.',
  players: 'Read from gamelist.xml.',
  year: 'Read from gamelist.xml.'
}

interface RuleOptionSet {
  values: { value: string; count: number }[]
  lacking: number
  unreadable: number
}
type RuleOptions = Record<RuleField, RuleOptionSet>
interface RuleSummary {
  changed: number
  matched: number
  alreadyTagged: number
  skippedByHand: number
  lacking: number
  unreadable: number
}
interface RulePreview {
  key: string
  summary: RuleSummary | null
  sample: { name: string; console: string }[]
}

function RulesPanel({
  screen,
  editable,
  busy,
  run,
  change
}: {
  screen: TagScreen
  editable: boolean
  busy: boolean
  run: ToolScreenProps['run']
  change: (action: string, args?: Record<string, unknown>) => Promise<{ status: string; reason?: string; report?: RuleSummary | null } | null>
}) {
  const [options, setOptions] = useState<RuleOptions | null>(null)
  const [optionsError, setOptionsError] = useState<string | null>(null)
  const [field, setField] = useState<RuleField>('console')
  const [value, setValue] = useState('')
  const [tagId, setTagId] = useState('')
  const [preview, setPreview] = useState<RulePreview | null>(null)
  const [result, setResult] = useState<string | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [deleteAsk, setDeleteAsk] = useState<string | null>(null)

  const loadOptions = async () => {
    try {
      const outcome = await run('ruleOptions')
      if (!outcome.ok) return setOptionsError('The choices could not be read. Nothing was changed.')
      setOptions((outcome.value as { options: RuleOptions }).options)
      setOptionsError(null)
    } catch {
      setOptionsError('The choices could not be read. Nothing was changed.')
    }
  }

  useEffect(() => {
    void loadOptions()
    // Read once when the panel opens, and again after each change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen.version])

  const key = `${tagId}|${field}|${value}`
  useEffect(() => setPreview(null), [key])
  useEffect(() => setValue(''), [field])
  useEffect(() => {
    if (!tagId && screen.tags.length > 0) setTagId(screen.tags[0]!.id)
  }, [screen.tags, tagId])

  const consoleName = new Map(screen.consoles.map((c) => [c.folder, c.name]))
  const tagName = new Map(screen.tags.map((t) => [t.id, t.name]))
  const choices = options?.[field]
  const chosenValue = value || choices?.values[0]?.value || ''
  const canUse = editable && screen.tags.length > 0 && chosenValue !== ''
  const nameOf = (v: string) => (field === 'console' ? consoleName.get(v) ?? v : v)

  const doPreview = async () => {
    if (!canUse) return
    setPreviewing(true)
    setResult(null)
    try {
      const outcome = await run('previewRule', { version: screen.version, tagId, field, value: chosenValue })
      if (!outcome.ok) return setResult('The preview could not be made. Nothing was changed.')
      const v = outcome.value as { status: string; reason?: string; summary?: RuleSummary | null; sample?: { name: string; console: string }[] }
      if (v.status !== 'done') return setResult(v.reason ?? 'The file changed since it was read, so it has been reloaded. Check it and try again.')
      setPreview({ key, summary: v.summary ?? null, sample: v.sample ?? [] })
    } catch {
      setResult('The preview could not be made. Nothing was changed.')
    } finally {
      setPreviewing(false)
    }
  }

  const save = async () => {
    const outcome = await change('saveRule', { tagId, field, value: chosenValue })
    if (outcome?.status === 'done') {
      setResult(`Saved the rule. It tagged ${plural(outcome.report?.changed ?? 0, 'game')}.`)
      setPreview(null)
      void loadOptions()
    }
  }

  const runAll = async () => {
    const outcome = await change('runRules')
    if (outcome?.status === 'done') setResult(`Ran the rules again. It tagged ${plural(outcome.report?.changed ?? 0, 'game')}.`)
  }

  const remove = async (ruleId: string) => {
    setDeleteAsk(null)
    const outcome = await change('deleteRule', { ruleId })
    if (outcome?.status === 'done') setResult('Deleted the rule. The tag stays on the games. Undo can put it back.')
  }

  const lackingOf = (f: RuleField) => options?.[f].lacking ?? 0
  const unreadableOf = (f: RuleField) => options?.[f].unreadable ?? 0

  return (
    <section className="gt-section" aria-labelledby="gt-rules-head">
      <h2 id="gt-rules-head">Rules</h2>
      <p className="muted small">
        A rule puts one tag on every game that matches. It only adds tags. It never removes one, and it never puts back a
        tag you took off a game by hand.
      </p>
      {optionsError && <p className="gt-problem">{optionsError}</p>}
      {editable && screen.tags.length === 0 && <p className="muted small">Make a tag first, then write a rule for it.</p>}

      {editable && screen.tags.length > 0 && options && (
        <div className="gt-rule">
          <label>
            <span>Field</span>
            <select value={field} onChange={(e) => setField(e.target.value as RuleField)} disabled={busy}>
              {(Object.keys(RULE_LABEL) as RuleField[]).map((f) => (
                <option key={f} value={f}>
                  {RULE_LABEL[f]}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Is</span>
            {field === 'genre' ? (
              <>
                <input
                  type="text"
                  list="gt-rule-genres"
                  value={value}
                  maxLength={100}
                  placeholder={choices?.values[0]?.value ?? ''}
                  onChange={(e) => setValue(e.target.value)}
                  disabled={busy}
                />
                <datalist id="gt-rule-genres">
                  {choices?.values.map((v) => (
                    <option key={v.value} value={v.value} />
                  ))}
                </datalist>
              </>
            ) : (
              <select value={chosenValue} onChange={(e) => setValue(e.target.value)} disabled={busy || !choices?.values.length}>
                {choices?.values.length ? (
                  choices.values.map((v) => (
                    <option key={v.value} value={v.value}>
                      {nameOf(v.value)} ({v.count.toLocaleString()})
                    </option>
                  ))
                ) : (
                  <option value="">Nothing to choose</option>
                )}
              </select>
            )}
          </label>
          <label>
            <span>Give the tag</span>
            <select value={tagId} onChange={(e) => setTagId(e.target.value)} disabled={busy}>
              {screen.tags.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          <p className="muted small">{RULE_NOTE[field]}</p>
          {field !== 'console' && (
            <p className="muted small" aria-live="polite">
              {plural(lackingOf(field), 'game')} have no {LACK_WORD[field]} detail, so they are not matched.
              {unreadableOf(field) > 0 &&
                ` ${plural(unreadableOf(field), 'game')} are in a console whose list could not be read, so they are not matched either.`}
            </p>
          )}
          <p className="gt-actions">
            <button type="button" className="outline" onClick={doPreview} disabled={busy || previewing || !canUse}>
              Preview
            </button>
          </p>

          {preview && preview.key === key && preview.summary && (
            <div className="gt-preview" aria-live="polite">
              <p>
                <strong>This would tag {plural(preview.summary.changed, 'game')}.</strong>{' '}
                <span className="muted small">
                  {plural(preview.summary.alreadyTagged, 'game')} already have it. {plural(preview.summary.skippedByHand, 'game')} were
                  taken off by hand, so they are left out.
                </span>
              </p>
              {preview.sample.length > 0 && (
                <ul className="gt-sample" aria-label="Games this rule would tag">
                  {preview.sample.slice(0, 20).map((g, i) => (
                    <li key={`${g.console}/${g.name}/${i}`}>
                      {g.name} <span className="muted small">{g.console}</span>
                    </li>
                  ))}
                </ul>
              )}
              {preview.sample.length > 20 && (
                <p className="muted small">and {plural(preview.summary.changed - 20, 'more game')}</p>
              )}
              <p className="gt-actions">
                <button type="button" onClick={save} disabled={busy}>
                  Save the rule and tag now
                </button>
              </p>
            </div>
          )}
        </div>
      )}

      {result && (
        <p className="muted small" role="status">
          {result}
        </p>
      )}

      {screen.rules.length > 0 && (
        <>
          <h3 className="gt-subhead">Saved rules</h3>
          <ul className="gt-rules">
            {screen.rules.map((rule) => (
              <li key={rule.id}>
                <span>
                  <strong>{tagName.get(rule.tagId) ?? rule.tagName}</strong>: {RULE_LABEL[rule.field]} is "
                  {rule.field === 'console' ? consoleName.get(rule.value) ?? rule.value : rule.value}"
                </span>
                {editable && deleteAsk !== rule.id && (
                  <button type="button" className="link" onClick={() => setDeleteAsk(rule.id)} disabled={busy}>
                    Delete rule
                  </button>
                )}
                {editable && deleteAsk === rule.id && (
                  <ConfirmRow
                    text="Delete this rule? The tag stays on the games that have it."
                    action="Delete rule"
                    busy={busy}
                    onConfirm={() => remove(rule.id)}
                    onCancel={() => setDeleteAsk(null)}
                  />
                )}
              </li>
            ))}
          </ul>
          {editable && (
            <p className="gt-actions">
              <button type="button" className="outline" onClick={runAll} disabled={busy}>
                Run all rules again
              </button>
              <span className="muted small">Tags games added to the card since the rules were saved. Adds only.</span>
            </p>
          )}
        </>
      )}
    </section>
  )
}

export function TagsScreen({ run }: ToolScreenProps) {
  const [screen, setScreen] = useState<TagScreen | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [open, setOpen] = useState<Open>(null)
  const [draftName, setDraftName] = useState('')
  const [draftColour, setDraftColour] = useState<Colour>('blue')
  const [editName, setEditName] = useState('')
  const [editColour, setEditColour] = useState<Colour>('blue')
  const [mergeInto, setMergeInto] = useState('')
  const [setAsideAsk, setSetAsideAsk] = useState(false)
  const [query, setQuery] = useState('')
  const [consoleFilter, setConsoleFilter] = useState('')
  const [tagFilter, setTagFilter] = useState<Set<string>>(new Set())
  const [mode, setMode] = useState<'any' | 'all'>('any')
  const [limit, setLimit] = useState(PAGE)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [addTag, setAddTag] = useState('')
  const [removeTag, setRemoveTag] = useState('')
  const [dropAsk, setDropAsk] = useState<string | null>(null)

  const load = async () => {
    try {
      const result = await run('load')
      if (!result.ok) return setLoadError(problem(result))
      setLoadError(null)
      setScreen(result.value as TagScreen)
    } catch {
      setLoadError(PROBLEMS.failed)
    }
  }

  useEffect(() => {
    void load()
    // Load once when the screen opens. Later changes return the new screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** Runs one change. Replaces the screen with the one it returns. Nothing is shown as saved unless the card said so. */
  const change = async (action: string, args: Record<string, unknown> = {}): Promise<Outcome | null> => {
    if (!screen) return null
    setBusy(true)
    setNotice(null)
    try {
      const result = await run(action, { ...args, version: screen.version })
      if (!result.ok) {
        setNotice(problem(result))
        return null
      }
      const value = result.value as Outcome
      if (value.screen) setScreen(value.screen)
      if (value.status === 'done') setNotice('Saved.')
      else if (value.status === 'changed') setNotice('The file changed since it was read, so it has been reloaded. Check it and try again.')
      else setNotice(value.reason ?? 'Nothing was changed.')
      if (value.status === 'done') setSelected(new Set())
      return value
    } catch {
      setNotice(PROBLEMS.failed)
      return null
    } finally {
      setBusy(false)
    }
  }

  const tagName = useMemo(() => new Map((screen?.tags ?? []).map((t) => [t.id, t.name])), [screen])
  const tagById = useMemo(() => new Map((screen?.tags ?? []).map((t) => [t.id, t])), [screen])
  const editable = !!screen && screen.ready && (screen.file === 'ok' || screen.file === 'absent')

  const filtered = useMemo(() => {
    if (!screen) return [] as GameView[]
    const needle = query.trim().toLocaleLowerCase()
    const wanted = [...tagFilter]
    return screen.games.filter((game) => {
      if (consoleFilter && game.consoleFolder !== consoleFilter) return false
      if (needle && !game.title.toLocaleLowerCase().includes(needle) && !game.fileName.toLocaleLowerCase().includes(needle)) return false
      if (wanted.length === 0) return true
      return mode === 'all' ? wanted.every((id) => game.tags.includes(id)) : wanted.some((id) => game.tags.includes(id))
    })
  }, [screen, query, consoleFilter, tagFilter, mode])

  useEffect(() => setLimit(PAGE), [query, consoleFilter, tagFilter, mode, screen])

  if (loadError) return <p className="gt-problem">{loadError}</p>
  if (!screen) return <p className="muted">Reading the tags…</p>
  if (!screen.ready) return <p className="gt-problem">{screen.reason}</p>

  const taggedCount = screen.games.filter((g) => g.tags.length > 0).length
  const shown = filtered.slice(0, limit)
  const selectedIds = [...selected]
  const toggleFilter = (id: string) =>
    setTagFilter((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const toggleSelected = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const tagNameTaken = (name: string, except?: string) =>
    screen.tags.some((t) => t.id !== except && t.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase())

  const createTag = async (name: string, color: Colour) => {
    const clean = name.trim()
    if (!clean) return
    if (tagNameTaken(clean)) return setNotice(`There is already a tag called "${clean}".`)
    const value = await change('create', { name: clean, color })
    if (value?.status === 'done') setDraftName('')
  }

  const countOf = (tag: TagView) => plural(tag.count, 'game')

  return (
    <div className="gt">
      {screen.file === 'damaged' && (
        <div className="gt-panel callout">
          <p>
            <strong>The tag file is damaged.</strong> {screen.fileReason} Nothing is saved until you set it aside. The damaged file is kept,
            moved under <span className="mono">.rk3326-studio</span> with today's date. Nothing is deleted.
          </p>
          {!setAsideAsk ? (
            <p className="gt-actions">
              <button type="button" className="outline" onClick={() => setSetAsideAsk(true)} disabled={busy}>
                Set the damaged file aside and start again
              </button>
            </p>
          ) : (
            <ConfirmRow
              text="Move the damaged file aside and start with no tags? The tags in it will not come back unless you copy the file back by hand."
              action="Set it aside"
              busy={busy}
              onConfirm={async () => {
                setSetAsideAsk(false)
                await change('setAside')
              }}
              onCancel={() => setSetAsideAsk(false)}
            />
          )}
        </div>
      )}
      {screen.file === 'newer' && (
        <p className="gt-panel callout">{screen.fileReason} Nothing here can change it.</p>
      )}
      {screen.file === 'unsafe' && <p className="gt-panel callout">{screen.fileReason}</p>}

      <p className="muted">
        {plural(screen.tags.length, 'tag')} · {plural(taggedCount, 'game')} tagged of {screen.games.length.toLocaleString()} on the card
      </p>
      {screen.notes.map((note) => (
        <p key={note} className="muted small">
          {note}
        </p>
      ))}
      {screen.canUndo && editable && (
        <p className="gt-actions">
          <button type="button" className="outline" onClick={() => change('undo')} disabled={busy}>
            Undo the last save
          </button>
          <span className="muted small">Puts the file back as it was before the last save.</span>
        </p>
      )}
      <p role="status" aria-live="polite" className="gt-notice">
        {notice}
      </p>

      <section className="gt-section" aria-labelledby="gt-tags-head">
        <h2 id="gt-tags-head">Tags</h2>
        {editable && (
          <form
            className="gt-create"
            onSubmit={(event) => {
              event.preventDefault()
              void createTag(draftName, draftColour)
            }}
          >
            <label>
              <span className="sr-only">New tag name</span>
              <input
                type="text"
                value={draftName}
                maxLength={MAX_NAME}
                placeholder="New tag name"
                onChange={(event) => setDraftName(event.target.value)}
              />
            </label>
            <label>
              <span className="sr-only">Colour for the new tag</span>
              <select value={draftColour} onChange={(event) => setDraftColour(event.target.value as Colour)}>
                {COLOURS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" className="outline" disabled={busy || !draftName.trim()}>
              Add tag
            </button>
          </form>
        )}
        {editable && STARTERS.some((s) => !tagNameTaken(s.name)) && (
          <p className="gt-starters muted small">
            Suggestions, none added until you press one:{' '}
            {STARTERS.filter((s) => !tagNameTaken(s.name)).map((s) => (
              <button key={s.name} type="button" className="outline gt-starter" disabled={busy} onClick={() => createTag(s.name, s.color)}>
                {s.name}
              </button>
            ))}
          </p>
        )}

        {screen.tags.length === 0 ? (
          <p className="muted">No tags yet.</p>
        ) : (
          <ul className="rows gt-rows">
            {screen.tags.map((tag) => {
              const isOpen = open?.id === tag.id ? open.mode : null
              const others = screen.tags.filter((t) => t.id !== tag.id)
              const into = mergeInto && mergeInto !== tag.id && tagById.has(mergeInto) ? mergeInto : others[0]?.id ?? ''
              return (
                <li key={tag.id} className="gt-row">
                  <div className="gt-row-main">
                    <Swatch color={tag.color} />
                    <span className="row-name">{tag.name}</span>
                    <span className="muted small">{countOf(tag)}</span>
                    <span className="gt-colour-name muted small">{LABEL[tag.color]}</span>
                  </div>
                  {editable && (
                    <div className="gt-row-actions">
                      <button type="button" className="link" disabled={busy} onClick={() => { setOpen({ id: tag.id, mode: 'rename' }); setEditName(tag.name) }}>
                        Rename
                      </button>
                      <button type="button" className="link" disabled={busy} onClick={() => { setOpen({ id: tag.id, mode: 'colour' }); setEditColour(tag.color) }}>
                        Colour
                      </button>
                      {others.length > 0 && (
                        <button type="button" className="link" disabled={busy} onClick={() => { setOpen({ id: tag.id, mode: 'merge' }); setMergeInto(into) }}>
                          Merge
                        </button>
                      )}
                      <button type="button" className="link" disabled={busy} onClick={() => setOpen({ id: tag.id, mode: 'delete' })}>
                        Delete
                      </button>
                    </div>
                  )}
                  {isOpen === 'rename' && (
                    <form
                      className="gt-panel"
                      onSubmit={async (event) => {
                        event.preventDefault()
                        if (tagNameTaken(editName, tag.id)) return setNotice(`There is already a tag called "${editName.trim()}".`)
                        const value = await change('rename', { id: tag.id, name: editName.trim() })
                        if (value?.status === 'done') setOpen(null)
                      }}
                    >
                      <label>
                        <span className="sr-only">New name for {tag.name}</span>
                        <input type="text" value={editName} maxLength={MAX_NAME} onChange={(e) => setEditName(e.target.value)} />
                      </label>{' '}
                      <button type="submit" className="outline" disabled={busy || !editName.trim()}>
                        Save name
                      </button>{' '}
                      <button type="button" className="link" onClick={() => setOpen(null)}>
                        Cancel
                      </button>
                    </form>
                  )}
                  {isOpen === 'colour' && (
                    <div className="gt-panel">
                      <p className="muted small">Pick a colour. The name stays beside it.</p>
                      <p className="gt-colours">
                        {COLOURS.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            className={editColour === c.id ? 'outline gt-pick on' : 'outline gt-pick'}
                            aria-pressed={editColour === c.id}
                            onClick={() => setEditColour(c.id)}
                          >
                            <Swatch color={c.id} />
                            {c.label}
                          </button>
                        ))}
                      </p>
                      <p className="gt-actions">
                        <button type="button" className="outline" disabled={busy || editColour === tag.color} onClick={async () => {
                          const value = await change('recolour', { id: tag.id, color: editColour })
                          if (value?.status === 'done' || value?.status === 'changed') setOpen(null)
                        }}>
                          Use this colour
                        </button>
                        <button type="button" className="link" onClick={() => setOpen(null)}>
                          Cancel
                        </button>
                      </p>
                    </div>
                  )}
                  {isOpen === 'merge' && (
                    <div className="gt-panel">
                      <p>
                        Merge <strong>{tag.name}</strong> into{' '}
                        <select aria-label="Merge into" value={into} onChange={(e) => setMergeInto(e.target.value)}>
                          {others.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name}
                            </option>
                          ))}
                        </select>
                      </p>
                      <p className="muted small">
                        {plural(tag.count, 'game')} will carry {tagName.get(into) ?? 'the other tag'} instead, with no duplicates. Then {tag.name} is removed. No game file is changed.
                      </p>
                      <p className="gt-actions">
                        <button type="button" className="outline" disabled={busy || !into} onClick={async () => {
                          const value = await change('merge', { from: tag.id, into })
                          if (value?.status === 'done' || value?.status === 'changed') setOpen(null)
                        }}>
                          Merge tags
                        </button>
                        <button type="button" className="link" onClick={() => setOpen(null)}>
                          Cancel
                        </button>
                      </p>
                    </div>
                  )}
                  {isOpen === 'delete' && (
                    <ConfirmRow
                      text={`Delete the tag "${tag.name}"? It is on ${plural(tag.count, 'game')}, and it is taken off each of them. No game is deleted or moved.`}
                      action="Delete tag"
                      busy={busy}
                      onConfirm={async () => {
                        const value = await change('remove', { id: tag.id })
                        if (value?.status === 'done' || value?.status === 'changed') setOpen(null)
                      }}
                      onCancel={() => setOpen(null)}
                    />
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <RulesPanel screen={screen} editable={editable} busy={busy} run={run} change={change} />

      <section className="gt-section" aria-labelledby="gt-games-head">
        <h2 id="gt-games-head">Games</h2>
        <div className="gt-filters">
          <label>
            <span className="sr-only">Search games</span>
            <input type="search" placeholder="Search by name" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <label>
            <span className="sr-only">Console</span>
            <select value={consoleFilter} onChange={(e) => setConsoleFilter(e.target.value)}>
              <option value="">All consoles</option>
              {screen.consoles.map((c) => (
                <option key={c.folder} value={c.folder}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        {screen.tags.length > 0 && (
          <div className="gt-filters">
            <span className="muted small">Tags:</span>
            {screen.tags.map((tag) => (
              <button
                key={tag.id}
                type="button"
                className={tagFilter.has(tag.id) ? 'outline gt-chip on' : 'outline gt-chip'}
                aria-pressed={tagFilter.has(tag.id)}
                onClick={() => toggleFilter(tag.id)}
              >
                <Swatch color={tag.color} />
                {tag.name}
              </button>
            ))}
            {tagFilter.size > 0 && (
              <>
                <label>
                  <span className="sr-only">Match</span>
                  <select value={mode} onChange={(e) => setMode(e.target.value as 'any' | 'all')}>
                    <option value="any">Any of these</option>
                    <option value="all">All of these</option>
                  </select>
                </label>
                <button type="button" className="link" onClick={() => setTagFilter(new Set())}>
                  Clear tags
                </button>
              </>
            )}
          </div>
        )}
        <p className="muted small" aria-live="polite">
          Showing {filtered.length.toLocaleString()} of {screen.games.length.toLocaleString()} games.
        </p>

        {editable && (
          <div className="gt-apply">
            <p className="gt-actions">
              <span className="small">{selected.size > 0 ? `${plural(selectedIds.length, 'game')} selected.` : 'Tick games to add or remove a tag.'}</span>
              <button type="button" className="link" disabled={busy || filtered.length === 0} onClick={() => setSelected(new Set(filtered.map((g) => g.id)))}>
                Select all {filtered.length.toLocaleString()} shown
              </button>
              {selected.size > 0 && (
                <button type="button" className="link" onClick={() => setSelected(new Set())}>
                  Clear selection
                </button>
              )}
            </p>
            {selected.size > 0 && (
              <>
                <p className="gt-actions">
                  <select aria-label="Tag to add" value={addTag} onChange={(e) => setAddTag(e.target.value)}>
                    <option value="">Choose a tag to add</option>
                    {screen.tags.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="outline"
                    disabled={busy || !addTag}
                    onClick={async () => {
                      const value = await change('setGames', { gameIds: selectedIds, add: [addTag], remove: [] })
                      if (value?.status === 'done') setAddTag('')
                    }}
                  >
                    Add {tagName.get(addTag) ?? 'tag'} to {plural(selectedIds.length, 'game')}
                  </button>
                </p>
                <p className="gt-actions">
                  <select aria-label="Tag to remove" value={removeTag} onChange={(e) => setRemoveTag(e.target.value)}>
                    <option value="">Choose a tag to remove</option>
                    {screen.tags.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="outline"
                    disabled={busy || !removeTag}
                    onClick={async () => {
                      const value = await change('setGames', { gameIds: selectedIds, add: [], remove: [removeTag] })
                      if (value?.status === 'done') setRemoveTag('')
                    }}
                  >
                    Remove {tagName.get(removeTag) ?? 'tag'} from {plural(selectedIds.length, 'game')}
                  </button>
                </p>
              </>
            )}
          </div>
        )}

        <ul className="gt-games" aria-label="Games">
          {shown.map((game) => (
            <GameRow
              key={game.id}
              game={game}
              checked={selected.has(game.id)}
              names={game.tags.map((id) => tagById.get(id)).filter((t): t is TagView => !!t)}
              disabled={!editable}
              onToggle={() => toggleSelected(game.id)}
            />
          ))}
        </ul>
        {filtered.length > shown.length && (
          <p>
            <button type="button" className="outline" onClick={() => setLimit((n) => n + PAGE)}>
              Show {Math.min(PAGE, filtered.length - shown.length)} more
            </button>{' '}
            <span className="muted small">{(filtered.length - shown.length).toLocaleString()} not shown</span>
          </p>
        )}
      </section>

      {screen.missing.length > 0 && (
        <section className="gt-section" aria-labelledby="gt-missing-head">
          <h2 id="gt-missing-head">Missing games ({screen.missing.length.toLocaleString()})</h2>
          <p className="muted small">
            These tagged games are not on the card under the same name. Reconnect a tag set to a game that is there now, or drop the tags.
            No game is changed either way.
          </p>
          <ul className="rows gt-rows">
            {screen.missing.slice(0, PAGE).map((item) => (
              <MissingRow
                key={item.id}
                item={item}
                busy={busy}
                editable={editable}
                asking={dropAsk === item.id}
                onAsk={(on) => setDropAsk(on ? item.id : null)}
                onReconnect={async (gameId) => {
                  await change('reconnect', { missingId: item.id, gameId })
                }}
                onDrop={async () => {
                  const value = await change('drop', { missingId: item.id })
                  if (value?.status === 'done' || value?.status === 'changed') setDropAsk(null)
                }}
              />
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

function GameRow({ game, checked, names, disabled, onToggle }: { game: GameView; checked: boolean; names: TagView[]; disabled: boolean; onToggle: () => void }) {
  return (
    <li className="gt-game">
      <label>
        <input type="checkbox" checked={checked} disabled={disabled} onChange={onToggle} />
        <span className="gt-game-title">{game.title}</span>
      </label>
      <span className="muted small">{game.console}</span>
      {names.length > 0 && (
        <span className="gt-game-tags small">
          {names.map((tag) => (
            <span key={tag.id} className="gt-tag-name">
              <Swatch color={tag.color} />
              {tag.name}
            </span>
          ))}
        </span>
      )}
    </li>
  )
}

function MissingRow({
  item,
  busy,
  editable,
  asking,
  onAsk,
  onReconnect,
  onDrop
}: {
  item: MissingView
  busy: boolean
  editable: boolean
  asking: boolean
  onAsk: (on: boolean) => void
  onReconnect: (gameId: string) => void
  onDrop: () => void
}) {
  return (
    <li className="gt-row gt-missing">
      <div className="gt-row-main">
        <span className="row-name">{item.fileName}</span>
        <span className="muted small">{item.id}</span>
      </div>
      {item.candidates.length > 0 && (
        <p className="gt-actions">
          <span className="muted small">Likely match:</span>
          {item.candidates.map((c) => (
            <button key={c.id} type="button" className="outline" disabled={busy || !editable} onClick={() => onReconnect(c.id)}>
              Reconnect to {c.title} ({c.console})
            </button>
          ))}
        </p>
      )}
      {!asking ? (
        <p className="gt-actions">
          <button type="button" className="link" disabled={busy || !editable} onClick={() => onAsk(true)}>
            Drop these tags
          </button>
        </p>
      ) : (
        <ConfirmRow text={`Drop the tags of ${item.fileName}? The game is not on the card, so nothing else changes.`} action="Drop tags" busy={busy} onConfirm={onDrop} onCancel={() => onAsk(false)} />
      )}
    </li>
  )
}

export const tool: ToolScreen = {
  id: 'tags',
  title: 'Game tags',
  summary: 'Your own labels for games, such as Co-op, Beaten or Kids. Tags travel with the card.',
  group: 'Games',
  Screen: TagsScreen
}
