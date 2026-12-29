import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { CheatCode, CheatListRef } from '../../core/types'
import { blankHelp, blankPositions, fillBlanks } from './cheatBlanks'
import { filterCodes, groupLists, hasCode, LIST_CODE_LIMIT, MAX_DRAFT_CODES } from './cheatDraft'
import { plural } from './ListParts'
import type { CheatsNotice, CheatsView, ListLoad } from './useCheats'

const FAILURES: Record<'card-full' | 'card-removed' | 'invalid' | 'card-file-list' | 'other', string> = {
  'card-file-list': "Nothing was saved. This card's file list is damaged. Back up this card first.",
  'card-full': 'The card is full, so nothing was saved. Free up some space and try again.',
  'card-removed': "The card was unplugged or can't be written to. Plug it back in and try again. Nothing was saved.",
  invalid: "Some of these codes can't be saved in this form. Nothing was saved.",
  other: 'Something went wrong. Nothing was saved.'
}

/** The name shown for a code. Codes without a description still have one on screen. */
function nameOf(code: CheatCode): string {
  return code.description.trim() || 'No description'
}

/** Runs while mounted. Used so a check that finishes after the row or form has gone does not update anything. */
function useAlive() {
  const alive = useRef(false)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  return alive
}

/**
 * The add and edit form. Codes with blanks are filled first, then checked. The code the person typed stays in the
 * field when a check fails, so nothing has to be typed again.
 */
function CodeForm({
  consoleFolder,
  initial,
  submitLabel,
  resetOnAdd,
  onSubmit,
  onCancel,
  onTyping
}: {
  consoleFolder: string
  initial?: CheatCode
  submitLabel: string
  resetOnAdd: boolean
  /** Reports whether anything is typed, so going back can ask before dropping it. */
  onTyping?: (typing: boolean) => void
  /** Returns a plain sentence when the code can't be added, or null when it was. */
  onSubmit: (item: { description: string; code: string }) => string | null
  onCancel?: () => void
}) {
  const id = useId()
  const alive = useAlive()
  const [description, setDescription] = useState(initial?.description ?? '')
  const [code, setCode] = useState(initial?.code ?? '')
  const [fill, setFill] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [example, setExample] = useState('')
  const [busy, setBusy] = useState(false)
  const blanks = blankPositions(consoleFolder, code)

  useEffect(() => {
    onTyping?.(description !== '' || code !== '')
  }, [description, code, onTyping])

  useEffect(() => {
    let current = true
    void window.studio.checkCheat(consoleFolder, '').then((result) => {
      if (current && !result.ok) setExample(result.problem)
    })
    return () => {
      current = false
    }
  }, [consoleFolder])

  const submit = async () => {
    if (busy) return
    let typed = code
    if (blanks.length > 0) {
      const filled = fillBlanks(consoleFolder, code, fill)
      if (!filled.ok) {
        setProblem(filled.problem)
        return
      }
      typed = filled.code
    }
    setBusy(true)
    const checked = await window.studio.checkCheat(consoleFolder, typed)
    if (!alive.current) return
    setBusy(false)
    if (!checked.ok) {
      setProblem(checked.problem)
      return
    }
    const message = onSubmit({ description: description.trim(), code: checked.code })
    setProblem(message)
    if (message === null && resetOnAdd) {
      setDescription('')
      setCode('')
      setFill('')
    }
  }

  const problemId = `${id}-problem`
  // A refused fill is shown once, under the field, as a warning. Other problems are shown beside the code.
  const fillProblem = blanks.length > 0 && problem === blankHelp(blanks.length)
  return (
    <form
      className="cheat-form"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <div className="field">
        <label htmlFor={`${id}-description`}>What it does</label>
        <input
          id={`${id}-description`}
          type="text"
          maxLength={300}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor={`${id}-code`}>Code</label>
        <textarea
          id={`${id}-code`}
          rows={2}
          spellCheck={false}
          value={code}
          aria-invalid={problem !== null}
          aria-describedby={`${id}-example ${problemId}`}
          onChange={(event) => {
            setCode(event.target.value)
            setProblem(null)
          }}
        />
        <p className="muted small" id={`${id}-example`}>
          {example}
        </p>
      </div>
      {blanks.length > 0 && (
        <div className="field blank-field">
          <p className="warn-text small">Needs a value</p>
          <label htmlFor={`${id}-fill`}>Missing characters</label>
          <input
            id={`${id}-fill`}
            type="text"
            inputMode="text"
            autoComplete="off"
            spellCheck={false}
            maxLength={blanks.length}
            className="fill"
            value={fill}
            onChange={(event) => {
              setFill(event.target.value)
              setProblem(null)
            }}
          />
          <p className={fillProblem ? 'cheat-problem' : 'muted small'}>{blankHelp(blanks.length)}</p>
        </div>
      )}
      <p className="cheat-problem" id={problemId} aria-live="polite">
        {fillProblem ? null : problem}
      </p>
      <div className="inline-actions">
        <button type="submit" className="outline" disabled={busy}>
          {submitLabel}
        </button>
        {onCancel && (
          <button type="button" className="link" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  )
}

/** One code on the card: a checkbox, the description, the code, and Edit and Remove. Locked files show it read-only. */
function CodeRow({
  code,
  locked,
  onToggle,
  onEdit,
  onRemove
}: {
  code: CheatCode
  locked: boolean
  onToggle: (enabled: boolean) => void
  onEdit: () => void
  onRemove: () => void
}) {
  const name = nameOf(code)
  const body = (
    <div className="cheat-main">
      <span className="row-name">{name}</span>
      <code className="cheat-code">{code.code}</code>
    </div>
  )
  if (locked) {
    return (
      <li className="cheat-row">
        {body}
        <span className="muted small figure">{code.enabled ? 'On' : 'Off'}</span>
      </li>
    )
  }
  return (
    <li className="cheat-row">
      <label className="cheat-on">
        <input type="checkbox" checked={code.enabled} aria-label={`Turn on ${name}`} onChange={(event) => onToggle(event.target.checked)} />
        <span>On</span>
      </label>
      {body}
      <span className="cheat-actions">
        <button type="button" className="link" aria-label={`Edit ${name}`} onClick={onEdit}>
          Edit
        </button>
        <button type="button" className="link" aria-label={`Remove ${name}`} onClick={onRemove}>
          Remove
        </button>
      </span>
    </li>
  )
}

/** One code from a public list. Codes with blanks are filled in before they can be added. */
function ListCode({
  consoleFolder,
  code,
  added,
  onAdd
}: {
  consoleFolder: string
  code: CheatCode
  added: boolean
  onAdd: (item: { description: string; code: string }) => string | null
}) {
  const id = useId()
  const alive = useAlive()
  const blanks = blankPositions(consoleFolder, code.code)
  const [fill, setFill] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const filled = blanks.length > 0 ? fillBlanks(consoleFolder, code.code, fill) : null
  const canAdd = !busy && !added && (filled === null || filled.ok)

  const add = async () => {
    if (!canAdd) return
    let typed = code.code
    if (filled && filled.ok) typed = filled.code
    setBusy(true)
    const checked = await window.studio.checkCheat(consoleFolder, typed)
    if (!alive.current) return
    setBusy(false)
    if (!checked.ok) {
      setProblem(checked.problem)
      return
    }
    setProblem(onAdd({ description: code.description, code: checked.code }))
  }

  return (
    <li className="cheat-list-code">
      <div className="cheat-main">
        <span className="row-name">{nameOf(code)}</span>
        <code className="cheat-code">{code.code}</code>
        {blanks.length > 0 && (
          <div className="blank-field">
            <p className="warn-text small">Needs a value</p>
            <label htmlFor={`${id}-fill`}>Missing characters</label>
            <input
              id={`${id}-fill`}
              type="text"
              autoComplete="off"
              spellCheck={false}
              maxLength={blanks.length}
              className="fill"
              value={fill}
              disabled={added}
              onChange={(event) => {
                setFill(event.target.value)
                setProblem(null)
              }}
            />
            <p className={problem === blankHelp(blanks.length) ? 'warn-text small' : 'muted small'}>{blankHelp(blanks.length)}</p>
          </div>
        )}
        {problem && problem !== blankHelp(blanks.length) && <p className="warn-text small">{problem}</p>}
      </div>
      {added ? (
        <span className="muted small figure">Added</span>
      ) : (
        <button type="button" className="outline" disabled={!canAdd} onClick={() => void add()} aria-label={`Add ${nameOf(code)}`}>
          Add
        </button>
      )}
    </li>
  )
}

/** One public list: a button that loads it the first time, then its codes with search and Add. */
function PublicList({
  consoleFolder,
  list,
  index,
  load,
  draft,
  onLoad,
  onAdd
}: {
  consoleFolder: string
  list: CheatListRef
  index: number
  load: ListLoad | undefined
  draft: CheatCode[]
  onLoad: () => void
  onAdd: (item: { description: string; code: string }) => string | null
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [showAll, setShowAll] = useState(false)

  const toggle = () => {
    if (!open && load === undefined) onLoad()
    setOpen(!open)
  }

  let body: ReactNode = null
  if (open && load?.status === 'loading') body = <p className="muted">Loading codes…</p>
  if (open && load?.status === 'error') {
    body = (
      <div className="cheat-retry">
        <p className="callout">Couldn't load this list. Check your internet connection and try again.</p>
        <button type="button" className="outline" onClick={onLoad}>
          Try again
        </button>
      </div>
    )
  }
  if (open && load?.status === 'ready') {
    const { codes, unsupported } = load.result
    const matches = filterCodes(codes, query)
    const shown = showAll ? matches : matches.slice(0, LIST_CODE_LIMIT)
    body = (
      <>
        {unsupported > 0 && (
          <p className="muted small">
            {`${unsupported.toLocaleString()} ${plural(unsupported, 'code in this list uses', 'codes in this list use')} a type this app can't add.`}
          </p>
        )}
        {codes.length === 0 ? (
          <p className="muted">This list has no codes this app can read.</p>
        ) : (
          <>
            <input
              type="search"
              className="search"
              placeholder="Search codes"
              aria-label={`Search codes in ${list.name}`}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                setShowAll(false)
              }}
            />
            {matches.length === 0 ? (
              <p className="muted">No codes match.</p>
            ) : (
              <ul className="rows cheat-list-codes">
                {shown.map((code, i) => (
                  <ListCode
                    key={`${i}-${code.code}`}
                    consoleFolder={consoleFolder}
                    code={code}
                    added={hasCode(draft, code.code)}
                    onAdd={onAdd}
                  />
                ))}
              </ul>
            )}
            {!showAll && matches.length > LIST_CODE_LIMIT && (
              <p className="show-all">
                <button type="button" className="link" onClick={() => setShowAll(true)}>
                  Show all {matches.length.toLocaleString()}
                </button>
              </p>
            )}
          </>
        )}
      </>
    )
  }

  return (
    <li className="cheat-public">
      <div className="cheat-list-head">
        <div className="cheat-list-name">
          <span className="row-name">{list.name}</span>
          {!list.exact && <span className="muted small block">May be for another region or version, so it might not work.</span>}
        </div>
        <button type="button" className="outline" aria-expanded={open} aria-controls={id} onClick={toggle}>
          {open ? 'Hide codes' : 'Show codes'}
        </button>
      </div>
      <div id={id} hidden={!open} className="cheat-list-body">
        {body}
      </div>
    </li>
  )
}

export function CheatsScreen({
  cheats,
  onBack,
  onOpenBackup
}: {
  cheats: CheatsView
  onBack: () => void
  onOpenBackup: () => void
}) {
  const { target, load, draft, locked } = cheats
  const headingRef = useRef<HTMLHeadingElement>(null)
  const [leaving, setLeaving] = useState(false)
  const [editing, setEditing] = useState<number | null>(null)
  const [addTyping, setAddTyping] = useState(false)
  const targetId = target?.gameId

  useEffect(() => {
    headingRef.current?.focus()
  }, [targetId])

  if (!target) return null

  /** Adds a code to the draft. Returns a plain sentence when it can't be added. */
  const addCode = (item: { description: string; code: string }): string | null => {
    if (hasCode(draft, item.code)) return 'This code is already in your list.'
    if (draft.length >= MAX_DRAFT_CODES) return `A cheat file can hold up to ${MAX_DRAFT_CODES.toLocaleString()} codes.`
    cheats.add({ description: item.description, code: item.code, enabled: true })
    return null
  }

  const back = () => {
    if (cheats.dirty || addTyping) setLeaving(true)
    else onBack()
  }

  const lists = load?.status === 'ready' ? load.cheats.lists : []
  const notice = cheats.notice

  return (
    <section className="cheats" aria-labelledby="cheats-title">
      <p>
        <button type="button" className="link" onClick={back} disabled={cheats.saving}>
          Back to games
        </button>
      </p>
      {leaving && (
        <p className="callout cheat-leave">
          Leave without saving? Your unsaved codes and typing will be dropped.{' '}
          <button type="button" className="outline" onClick={onBack}>
            Leave
          </button>{' '}
          <button type="button" className="outline" onClick={() => setLeaving(false)}>
            Stay
          </button>
        </p>
      )}

      <div className="cheats-title">
        <h2 id="cheats-title" ref={headingRef} tabIndex={-1}>
          Cheats for {target.title}
        </h2>
        <p className="muted">{target.consoleName}</p>
      </div>

      {load === null || load.status === 'loading' ? (
        <p className="muted">Reading the cheat file…</p>
      ) : load.status === 'missing' ? (
        <p className="callout problem" role="alert">This game's cheats can't be found on the card. Go back to games and try again.</p>
      ) : load.status === 'error' ? (
        <div className="cheat-retry">
          <p className="callout problem" role="alert">Couldn't read this game's cheats. Nothing on the card was changed.</p>
          <button type="button" className="outline" onClick={() => cheats.open(target)}>
            Try again
          </button>
        </div>
      ) : (
        <>
          <section className="section" aria-labelledby="your-codes">
            <h3 id="your-codes">Your codes</h3>
            <p className="muted small">{load.cheats.file}</p>
            {load.cheats.unreadable ? (
              <p className="callout problem" role="alert">Couldn't read this game's cheat file. Nothing on the card was changed.</p>
            ) : (
              locked && <p className="callout">This cheat file wasn't made by this app, so it won't be changed.</p>
            )}
            {load.cheats.unreadable ? null : draft.length === 0 ? (
              <p className="muted">
                {locked
                  ? 'This file has no codes.'
                  : load.cheats.version === null
                    ? 'This game has no cheat file yet. Add a code below and one is made for it.'
                    : 'No codes yet. Add one below, or find codes made for this game.'}
              </p>
            ) : (
              <ul className="rows">
                {draft.map((code, index) =>
                  editing === index && !locked ? (
                    <li key={index} className="cheat-edit">
                      <CodeForm
                        consoleFolder={target.consoleFolder}
                        initial={code}
                        submitLabel="Update"
                        resetOnAdd={false}
                        onCancel={() => setEditing(null)}
                        onSubmit={(item) => {
                          if (draft.some((c, i) => i !== index && c.code === item.code)) return 'This code is already in your list.'
                          cheats.replace(index, { description: item.description, code: item.code, enabled: code.enabled })
                          setEditing(null)
                          return null
                        }}
                      />
                    </li>
                  ) : (
                    <CodeRow
                      key={index}
                      code={code}
                      locked={locked}
                      onToggle={(enabled) => cheats.setEnabled(index, enabled)}
                      onEdit={() => setEditing(index)}
                      onRemove={() => {
                        cheats.remove(index)
                        setEditing(null)
                      }}
                    />
                  )
                )}
              </ul>
            )}
          </section>

          {!locked && (
            <section className="section" aria-labelledby="add-code">
              <h3 id="add-code">Add a code</h3>
              <CodeForm
                consoleFolder={target.consoleFolder}
                submitLabel="Add"
                resetOnAdd
                onSubmit={addCode}
                onTyping={setAddTyping}
              />
            </section>
          )}

          {!locked && (
            <section className="section" aria-labelledby="find-codes">
              <h3 id="find-codes">Find codes</h3>
              {lists.length === 0 ? (
                <p className="muted">No public codes found for this game. You can still type your own.</p>
              ) : (
                <>
                  <p className="muted">Loads code lists from the Libretro collection on GitHub, which can see which game is requested.</p>
                  {groupLists(lists).map((group) => (
                    <div key={group.label} className="cheat-group">
                      <h4>{group.label}</h4>
                      <ul className="cheat-public-list">
                        {group.lists.map(({ ref, index }) => (
                          <PublicList
                            key={index}
                            consoleFolder={target.consoleFolder}
                            list={ref}
                            index={index}
                            load={cheats.lists[index]}
                            draft={draft}
                            onLoad={() => cheats.loadList(index)}
                            onAdd={addCode}
                          />
                        ))}
                      </ul>
                    </div>
                  ))}
                </>
              )}
            </section>
          )}

          {!locked && (
            <section className="section cheat-save" aria-labelledby="save-cheats">
              <h3 id="save-cheats">Save to card</h3>
              {!cheats.savedOnce && (
                <div className="callout cheat-note">
                  <p>Cheats can damage saves. Back up first.</p>
                  <p>
                    <button type="button" className="link" onClick={onOpenBackup}>
                      Go to Backup
                    </button>
                  </p>
                </div>
              )}
              <div className="inline-actions">
                <button type="button" className="primary" disabled={!cheats.dirty || cheats.saving} onClick={cheats.save}>
                  {cheats.saving ? 'Saving…' : 'Save to card'}
                </button>
                {cheats.dirty && !cheats.saving && <span className="muted">Not saved yet</span>}
              </div>
              <div aria-live="polite" className="cheat-result">
                {notice && <NoticeView notice={notice} file={load.cheats.file} onReload={cheats.reload} />}
              </div>
            </section>
          )}
          {locked && (
            <div aria-live="polite" className="cheat-result">
              {notice && <NoticeView notice={notice} file={load.cheats.file} onReload={cheats.reload} />}
            </div>
          )}
        </>
      )}
    </section>
  )
}

function NoticeView({ notice, file, onReload }: { notice: CheatsNotice; file: string; onReload: () => void }) {
  switch (notice.kind) {
    case 'saved':
      return (
        <div className="cheat-saved">
          <p>Saved to {notice.file}.</p>
          <p>
            To use them: start the game, open RetroArch's menu, then choose Cheats, Load Cheat File, and pick this file. RetroArch may
            open a different folder first.
          </p>
          <p className="muted small">We haven't tested this on every handheld.</p>
        </div>
      )
    case 'cleared':
      return (
        <div className="cheat-saved">
          <p>All codes removed.</p>
          <p className="muted">Saved to {notice.file}.</p>
        </div>
      )
    case 'changed':
      return (
        <div className="callout">
          <p>This file changed since you opened it. Nothing was saved.</p>
          <p>
            <button type="button" className="outline" onClick={onReload}>
              Load it again
            </button>
          </p>
        </div>
      )
    case 'locked':
      return <p className="callout">This cheat file wasn't made by this app, so it won't be changed.</p>
    case 'reloaded':
      return <p className="muted">Loaded {file} again. Check your codes, then save again.</p>
    case 'failed':
      return <p className="callout">{FAILURES[notice.reason]}</p>
  }
}
