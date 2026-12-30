import { NOT_THIS_CARD } from '../../core/card-messages'
import { SaveRepairs } from './SaveRepairs'
import { CardFileListNotice, useFileListStatus } from './CardFileListNotice'
import { KeepChoiceLine } from './KeepSavesAsk'
import { CardQuestionBlock, useCardQuestion } from './CardQuestion'
import { MoreChoices } from './help-level/MoreChoices'
import { HandheldCopies } from './HandheldCopies'
import { useEffect, useMemo, useState } from 'react'
import type { SaveKind } from '../../core/save-list'
import type { PartOutcome, RestoreItem, RestoreOutcome, RestoreRefusal } from '../../core/save-restore'
import type { GoneRow, SaveRow } from '../../core/saves-view'
import { newerCopy, type Fill, type SaveTime } from '../../core/save-fill'
import { useHelpLevel } from './help-level/useHelpLevel'
import { formatSize } from './format'
import { ShareButtons, ShareSection, useShare, type ShareState } from './SaveShare'
import { LibraryPage } from './LibraryPage'
import type { PreviewState, SaveVersion, SavesState } from './useSaves'

const WHEN = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const DAY = new Intl.DateTimeFormat(undefined, { dateStyle: 'long' })

const KIND_WORDS: Record<SaveKind, string> = {
  'in-game': 'In-game save',
  'save-state': 'Save state',
  'memory-card': 'Memory card',
  'psp-save': 'PSP save',
  other: 'Other save'
}

const FILE_WORDS: Record<RestoreItem['files'][number]['action'], string> = {
  add: 'Added',
  replace: 'Replaced',
  remove: 'Removed',
  same: 'Unchanged'
}

const FAILURES: Record<string, string> = {
  'changed-since-preview': 'The card changed after this preview, so nothing was put back. Make a new preview.',
  'other-card': NOT_THIS_CARD,
  'read-only': 'This card is write-protected, so nothing was put back. Check for a small lock switch on the card adapter.',
  'card-removed': 'The card was unplugged, so nothing was put back. Plug it back in and try again.',
  'no-room': "The card doesn't have enough free room, so nothing was put back.",
  other: 'Something went wrong. Nothing was put back.'
}

function dateOf(iso: string | null): string {
  return iso === null ? 'an unknown date' : WHEN.format(new Date(iso))
}

function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`
}

/**
 * One quiet line (#383), only when the handheld's own report says in-game saves are written on closing and the person
 * has not said "Not for this card" for this card. "Turn it on" opens the Handheld page with the setting ready to save,
 * so the existing save (with its preview and history) writes it. Nothing is changed here.
 */
function AutosaveLine({ driveId, onTurnOn }: { driveId: string; onTurnOn: () => void }) {
  const [show, setShow] = useState(false)
  useEffect(() => {
    let alive = true
    setShow(false)
    void window.studio
      .autosaveOffer(driveId)
      .then((answer) => {
        if (alive) setShow(answer?.show === true)
      })
      .catch(() => {
        if (alive) setShow(false)
      })
    return () => {
      alive = false
    }
  }, [driveId])
  if (!show) return null
  return (
    <section className="save-timing" aria-label="Saves on the card">
      <p>
        Some games save your progress to the card only when you close them. If the handheld stops suddenly, that progress can be lost.
      </p>
      <p className="muted small">Write in-game saves to the card as you play? You can turn it off again in the handheld app's settings.</p>
      <p className="inline-actions">
        <button className="outline" onClick={onTurnOn}>
          Turn it on
        </button>
        <button
          className="link"
          onClick={() => {
            setShow(false)
            void window.studio.autosaveDismiss(driveId).catch(() => setShow(true))
          }}
        >
          Not for this card
        </button>
      </p>
      <MoreChoices title="Technical details">
        <p className="muted small">
          This is RetroArch's autosave setting. Off, or every 60, 300 or 600 seconds. A short interval writes to the card more often. It is not a replacement for saving in the game.
        </p>
      </MoreChoices>
    </section>
  )
}

export function SavesTab({
  driveId,
  saves,
  onOpenHistory,
  onTurnOnAutosave
}: {
  driveId: string
  saves: SavesState
  onOpenHistory: () => void
  onTurnOnAutosave: () => void
}) {
  const share = useShare(driveId, saves)
  const [library, setLibrary] = useState(false)
  const { question } = useCardQuestion(driveId)
  const fileList = useFileListStatus(driveId)
  const { view } = saves
  if (view.status === 'loading') return <p className="muted">Reading the saves on this card…</p>
  if (view.status === 'error') {
    return <p className="callout">Couldn't read the saves on this card. Your card wasn't changed. Plug it back in and try again.</p>
  }
  const data = view.view
  return (
    <div className="saves">
      {fileList && <CardFileListNotice status={fileList} driveId={driveId} />}
      <CardQuestionBlock driveId={driveId} onAnswered={() => void saves.reload()} />
      {data.sharedSize && <p className="muted shared-size-line">This computer can't tell cards of the same size apart when they have no ID. Kept saves are shared between them.</p>}
      {saves.preview && <PreviewBox state={saves.preview} saves={saves} unconfirmed={question?.state === 'ask'} />}
      {saves.result && <ResultNote result={saves.result.outcome} onOpenHistory={onOpenHistory} />}
      <AutosaveLine driveId={driveId} onTurnOn={onTurnOnAutosave} />
      <KeepChoiceLine driveId={driveId} />
      <SaveRepairs driveId={driveId} />

      {(data.gone.length > 0 || data.empty.length > 0) && <Attention gone={data.gone} empty={data.empty} saves={saves} />}

      <ShareSection share={share} />

      {library ? (
        <LibraryPage driveId={driveId} share={share} onClose={() => setLibrary(false)} />
      ) : (
        <p>
          <button className="outline" onClick={() => setLibrary(true)}>
            Browse the shared saves library…
          </button>
        </p>
      )}

      <HandheldCopies driveId={driveId} onOpenHistory={onOpenHistory} />

      <SaveList key={driveId} saves={saves} rows={data.saves} share={share} />

      {data.notOnCard.length > 0 && <NotOnCard rows={data.notOnCard} saves={saves} />}

      <section className="section saves-keep" aria-labelledby="saves-keep-title">
        <h2 id="saves-keep-title">Copies on this computer</h2>
        <label className="switch-row">
          <input
            type="checkbox"
            checked={saves.keepOn === true}
            disabled={saves.keepOn === null}
            onChange={(event) => saves.setKeepOn(event.target.checked)}
          />
          <span>Keep a copy of saves on this computer when I plug in a card</span>
        </label>
        <p className="muted">
          {data.known > 0 ? (
            <>
              {plural(data.known, 'save', 'saves')} are copied here, using {formatSize(data.vaultBytes)}. Nothing is sent anywhere, and
              nothing is ever deleted from these copies.
            </>
          ) : (
            <>No saves are copied here yet. Nothing is sent anywhere.</>
          )}
        </p>
        {data.comparedWith !== null ? (
          <p className="muted">
            The comparison is with {data.cardName} as it was on {dateOf(data.comparedWith)}.
          </p>
        ) : (
          <p className="muted">This card hasn't been read into the copies yet.</p>
        )}
        {data.unidentified && (
        <p className="callout">Couldn't tell which card this is, so no copies are kept for it. Nothing on the card was changed.</p>
      )}
      {data.recovered && <p className="callout">{data.recovered}</p>}
        {saves.keepOn === false && (
          <p>
            <button className="outline" disabled={saves.keeping} onClick={() => void saves.keepNow()}>
              {saves.keeping ? 'Keeping copies…' : 'Keep copies now'}
            </button>
          </p>
        )}
        {data.notes.map((note) => (
          <p className="muted note" key={note}>
            {note}
          </p>
        ))}
      </section>
      <p className="sr-only" aria-live="polite">
        {saves.announcement}
      </p>
    </div>
  )
}

/** "3 saves that were here on 12 December are gone." Plain words, and the date is the last time the card showed them. */
function goneSentence(count: number, latest: string | null): string {
  const noun = count === 1 ? '1 save' : `${count.toLocaleString()} saves`
  const verb = count === 1 ? 'is' : 'are'
  if (latest === null) return `${noun} ${verb} gone.`
  const was = count === 1 ? 'was' : 'were'
  return `${noun} that ${was} here on ${DAY.format(new Date(latest))} ${verb} gone.`
}

/** Saves that are gone or empty, with a button for each, and one for all the gone ones. */
function Attention({ gone, empty, saves }: { gone: GoneRow[]; empty: GoneRow[]; saves: SavesState }) {
  const latestGone = gone.reduce<string | null>((latest, row) => (row.lastSeen && (!latest || row.lastSeen > latest) ? row.lastSeen : latest), null)
  const restorable = gone.filter((row) => row.newestGoodId !== null)
  const busy = saves.applying || saves.preview?.status === 'loading'
  return (
    <section className="section saves-attention" aria-labelledby="saves-attention-title">
      <h2 id="saves-attention-title">Saves to check</h2>
      {gone.length > 0 && (
        <p className="callout">{goneSentence(gone.length, latestGone)}</p>
      )}
      {empty.length > 0 && (
        <p className="callout">
          {empty.length === 1 ? '1 save is' : `${empty.length.toLocaleString()} saves are`} empty on the card now.
        </p>
      )}
      {gone.length > 0 && (
        <>
          <p className="muted">Used another card of the same size? These may be from that one.</p>
          <p className="actions">
            <button className="outline" disabled={busy} onClick={() => void saves.dismiss('all')}>
              I removed these on purpose
            </button>
          </p>
        </>
      )}
      {restorable.length > 0 && (
        <p>
          <button
            className="primary"
            disabled={busy}
            onClick={() =>
              saves.previewRestore(
                `${plural(restorable.length, 'missing save', 'missing saves')}`,
                restorable.map((row) => ({ key: row.id, versionId: row.newestGoodId! }))
              )
            }
          >
            Put them back
          </button>
        </p>
      )}
      <ul className="rows">
        {[...gone, ...empty].map((row) => (
          <li key={`${row.emptyNow ? 'e' : 'g'}-${row.id}`} className="save-row">
            <div>
              <span className="row-name">{row.title}</span>
              <span className="muted block">
                {row.consoleName} · {KIND_WORDS[row.kind]} · {row.emptyNow ? 'empty on the card' : `gone since ${dateOf(row.lastSeen)}`}
              </span>
            </div>
            <span className="row-side">
              {row.newestGoodId === null ? (
                <span className="muted">No good copy here</span>
              ) : (
                <button
                  className="outline"
                  disabled={busy}
                  onClick={() => saves.previewRestore(row.title, [{ key: row.id, versionId: row.newestGoodId! }])}
                >
                  Put back
                </button>
              )}
              {!row.emptyNow && (
                <button className="link" disabled={busy} onClick={() => void saves.dismiss([row.id])}>
                  I removed this on purpose
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Searchable list of saves, grouped by console. A save opens to show its versions. */
function SaveList({ saves, rows, share }: { saves: SavesState; rows: SaveRow[]; share: ShareState }) {
  const [query, setQuery] = useState('')
  /** The copy the person chose, per save. Kept until the card changes (this list is keyed by card) or the save is gone. */
  const [picks, setPicks] = useState<Record<string, CopyPick>>({})
  const needle = query.trim().toLowerCase()
  const shown = useMemo(
    () =>
      rows.filter((row) => {
        if (needle === '') return true
        return `${row.title} ${row.consoleName} ${KIND_WORDS[row.kind]}`.toLowerCase().includes(needle)
      }),
    [rows, needle]
  )
  const groups = useMemo(() => {
    const byConsole = new Map<string, SaveRow[]>()
    for (const row of shown) byConsole.set(row.consoleName, [...(byConsole.get(row.consoleName) ?? []), row])
    return [...byConsole.entries()]
  }, [shown])

  return (
    <section className="section" aria-labelledby="saves-list-title">
      <h2 id="saves-list-title">Saves on this card</h2>
      {rows.length === 0 ? (
        <p className="muted">
          No saves were found on this card. Some emulators keep saves in a place this computer can't look, so an empty list isn't
          always a problem.
        </p>
      ) : (
        <>
          <div className="search-row">
            <input
              type="search"
              className="search"
              value={query}
              placeholder="Search by game or console"
              aria-label="Search saves"
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          {shown.length === 0 && <p className="muted">No saves match “{query.trim()}”.</p>}
          {groups.map(([console, list]) => (
            <div className="console-group" key={console}>
              <h3>
                {console} <span className="muted">{plural(list.length, 'save', 'saves')}</span>
              </h3>
              <ul className="rows">
                {list.map((row) => (
                  <SaveRowItem
                    key={row.id}
                    row={row}
                    saves={saves}
                    share={share}
                    pick={picks[row.id] ?? null}
                    onPick={(value) => setPicks((prev) => ({ ...prev, [row.id]: value }))}
                  />
                ))}
              </ul>
            </div>
          ))}
        </>
      )}
    </section>
  )
}

function SaveRowItem({
  row,
  saves,
  share,
  pick,
  onPick
}: {
  row: SaveRow
  saves: SavesState
  share: ShareState
  pick: CopyPick | null
  onPick: (value: CopyPick) => void
}) {
  const open = saves.openKey === row.id
  const versions = saves.versions[row.id]
  const note =
    row.state === 'empty'
      ? 'Empty on the card'
      : row.state === 'unreadable'
        ? "Couldn't be read"
        : row.state === 'too-big'
          ? 'Too big to keep here. Use the Backup tab.'
          : null
  return (
    <li className="save-row">
      <div>
        <button className="row-button" aria-expanded={open} onClick={() => saves.openSave(open ? null : row.id)}>
          {row.title}
        </button>
        <span className="muted block">
          {KIND_WORDS[row.kind]}
          {row.modified ? ` · ${dateOf(row.modified)}` : ''}
          {note ? ` · ${note}` : ''}
        </span>
      </div>
      <span className="row-side">
        <span className="figure">{formatSize(row.bytes)}</span>
      </span>
      {open && (
        <div className="versions">
          <KeepCount row={row} saves={saves} />
          <ShareButtons share={share} rowId={row.id} title={row.title} />
          {versions === 'loading' && <p className="muted">Reading versions…</p>}
          {versions === 'error' && <p className="muted">Couldn't read the versions of this save.</p>}
          {Array.isArray(versions) && versions.length === 0 && <p className="muted">No copies of this save are kept on this computer yet.</p>}
          {row.newestGoodId !== null && <NewerCopy row={row} saves={saves} pick={pick} onPick={onPick} />}
          {Array.isArray(versions) && versions.length > 0 && (
            <ul className="rows">
              {versions.map((version) => (
                <VersionRowItem key={version.id} version={version} title={row.title} isNewest={version.id === row.newestGoodId} saves={saves} rowKey={row.id} />
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  )
}

const KEEP_CHOICE_WORDS: { value: string; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: '5', label: '5' },
  { value: '10', label: '10' },
  { value: '20', label: '20' },
  { value: '50', label: '50' }
]

/** Which copy the person keeps: the one on the card, or the newest good copy kept on this computer. */
type CopyPick = 'card' | 'kept'
const CARD_COPY = 'the copy on the card'
const KEPT_COPY = 'the copy kept on this computer'

/**
 * The card's copy and the newest kept copy, side by side. The rules (save-fill) decide whether the newer one can be named.
 * The card's dates come from the handheld's clock, so they are never called newer by themselves: then both copies are shown
 * with their dates, and the person picks. Nothing changes until Put back is confirmed through the normal preview.
 */
function NewerCopy({ row, saves, pick, onPick }: { row: SaveRow; saves: SavesState; pick: CopyPick | null; onPick: (value: CopyPick) => void }) {
  const { level } = useHelpLevel()
  // Both ways: the same copy is filled in. "Let me decide" lists both copies with that one marked, and its reason.
  const technical = level === 'technical'
  const [changing, setChanging] = useState(false)
  const card: SaveTime = { fileName: CARD_COPY, savedAt: row.modified === null ? null : Date.parse(row.modified), clock: 'handheld' }
  const kept: SaveTime = { fileName: KEPT_COPY, savedAt: row.newestGoodSeen === null ? null : Date.parse(row.newestGoodSeen), clock: 'computer' }
  const fill: Fill<string> = newerCopy(card, kept, Date.now(), null)
  const filledPick: CopyPick | null = fill.kind === 'filled' ? (fill.value === CARD_COPY ? 'card' : 'kept') : null
  const shown = pick ?? filledPick
  const label = (value: CopyPick) => (value === 'card' ? `The copy on the card, from ${dateOf(row.modified)}` : `The copy kept here, from ${dateOf(row.newestGoodSeen)}`)

  if (!changing && shown !== null && !technical) {
    return (
      <div className="newer-copy filled-in">
        <p>
          <span>Keep</span>: <strong>{label(shown)}</strong>
        </p>
        <p className="muted small">{pick !== null ? 'You chose this.' : fill.kind === 'filled' ? fill.reason : ''}</p>
        <button className="link" onClick={() => setChanging(true)}>
          Change
        </button>
      </div>
    )
  }

  return (
    <div className="newer-copy">
      <p className="small">Which copy should stay?</p>
      <ul className="rows">
        <li>
          <span className="row-name">The copy on the card</span>
          <span className="muted small block">{dateOf(row.modified)} (the handheld’s date)</span>
        </li>
        <li>
          <span className="row-name">The copy kept on this computer</span>
          <span className="muted small block">{dateOf(row.newestGoodSeen)}</span>
        </li>
      </ul>
      <p className="muted small">{fill.reason}</p>
      <p className="actions">
        <button
          className="outline"
          aria-pressed={shown === 'card'}
          onClick={() => {
            setChanging(false)
            onPick('card')
          }}
        >
          Keep the copy on the card
        </button>{' '}
        <button
          className="outline"
          aria-pressed={shown === 'kept'}
          disabled={saves.applying || saves.preview?.status === 'loading' || row.newestGoodId === null}
          onClick={() => {
            setChanging(false)
            onPick('kept')
            saves.previewRestore(`${row.title} from ${dateOf(row.newestGoodSeen)}`, [{ key: row.id, versionId: row.newestGoodId! }])
          }}
        >
          Put back the copy kept here
        </button>
      </p>
      <p className="muted small">Nothing changes until you confirm the preview.</p>
    </div>
  )
}

/** How many versions of this save to keep. Lowering it shows what would go and asks first. */
function KeepCount({ row, saves }: { row: SaveRow; saves: SavesState }) {
  const plan = saves.keepPlan?.key === row.id ? saves.keepPlan.preview : null
  const id = `keep-${row.id.replace(/[^a-zA-Z0-9]/g, '').slice(-40)}`
  return (
    <div className="keep-count">
      <label htmlFor={id}>Versions to keep</label>{' '}
      <select id={id} value={row.keepLast === null ? 'all' : String(row.keepLast)} onChange={(event) => void saves.chooseKeepCount(row.id, event.target.value === 'all' ? 'all' : Number(event.target.value))}>
        {KEEP_CHOICE_WORDS.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </select>
      <p className="muted">
        The newest version, the newest good copy, kept versions, shared versions and any copy the card holds are never removed.
      </p>
      {plan && (
        <div className="keep-plan" role="alert">
          <p>
            {plan.count === 0
              ? 'Nothing would be removed.'
              : `${plan.count} older ${plan.count === 1 ? 'version' : 'versions'} would be removed, freeing ${formatSize(plan.bytes)} on this computer.`}
          </p>
          {plan.blocked && <p className="muted">{plan.blocked}</p>}
          <div className="row-side">
            <button onClick={() => void saves.confirmKeepPlan()}>Remove them</button>{' '}
            <button className="outline" onClick={saves.cancelKeepPlan}>
              Keep them
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function VersionRowItem({
  version,
  title,
  isNewest,
  saves,
  rowKey
}: {
  version: SaveVersion
  title: string
  isNewest: boolean
  saves: SavesState
  rowKey: string
}) {
  return (
    <li>
      <div>
        <span className="row-name">{dateOf(version.seen)}</span>
        <span className="muted block">
          {formatSize(version.bytes)}
          {version.source === 'wifi' && (
            <>
              {' · '}
              <span className="nowrap">over Wi-Fi</span>
              {version.match === 'likely' ? ' · most likely the same game, so it is not put back here' : ''}
              {version.smaller ? ' · much smaller' : ''}
            </>
          )}
          {version.kept ? ' · kept, never removed' : ''}
          {version.source === 'wifi'
            ? ''
            : version.shared
            ? ' · From a shared file. Only put back when you choose it.'
            : version.empty
              ? ' · empty, so never put back as the good copy'
              : isNewest
                ? ' · newest good copy'
                : ''}
        </span>
      </div>
      <span className="row-side">
        {version.source !== 'wifi' && (
          <>
            <button className="outline" aria-pressed={version.kept} onClick={() => void saves.setVersionKept(rowKey, version.id, !version.kept)}>
              {version.kept ? 'Kept' : 'Keep'}
            </button>{' '}
          </>
        )}
        {!version.empty && version.match !== 'likely' && (
          <button
            className="outline"
            disabled={saves.applying || saves.preview?.status === 'loading'}
            onClick={() => saves.previewRestore(`${title} from ${dateOf(version.seen)}`, [{ key: rowKey, versionId: version.id }])}
          >
            Put this one back
          </button>
        )}
      </span>
    </li>
  )
}

/** What putting back would do, shown before anything is written. */
function PreviewBox({ state, saves, unconfirmed = false }: { state: PreviewState; saves: SavesState; unconfirmed?: boolean }) {
  if (state.status === 'loading') {
    return (
      <section className="section callout saves-preview" role="status">
        <p>Working out what would change…</p>
      </section>
    )
  }
  if (state.status === 'error') {
    return (
      <section className="section callout saves-preview" role="status">
        <p>{state.message}</p>
        <p>
          <button className="link" onClick={saves.cancelPreview}>
            Close
          </button>
        </p>
      </section>
    )
  }
  const { preview } = state
  if (preview.tooLarge) {
    return (
      <section className="section callout saves-preview" role="status">
        <p>These saves together are too big to put back at once, so nothing was planned. Choose fewer saves at a time.</p>
        <p>
          <button className="link" onClick={saves.cancelPreview}>
            Close
          </button>
        </p>
      </section>
    )
  }
  const replaced = preview.items.reduce((sum, item) => sum + item.replacedBytes, 0)
  const count = preview.items.length
  return (
    <section className="section saves-preview" aria-labelledby="saves-preview-title">
      <h2 id="saves-preview-title">Preview: {state.label}</h2>
      {count === 0 ? (
        <p className="muted">Nothing would change. The card already has these saves.</p>
      ) : (
        <>
          <p>
            This will put back {plural(count, 'save', 'saves')}. {replaced > 0 ? `${formatSize(replaced)} of the card's current saves will be replaced. ` : ''}
            Those current saves are kept: a copy goes on this computer and another onto the card before anything is written.
          </p>
          {unconfirmed && (
            <p className="callout">
              It isn't yet known that the old copies are from this card. Put them back only if this is the card they came from.
            </p>
          )}
          <ul className="rows">
            {preview.items.map((item) => (
              <PreviewItem key={item.key} item={item} />
            ))}
          </ul>
        </>
      )}
      {preview.refused.length > 0 && <Refused refused={preview.refused} saves={saves} />}
      <p className="actions">
        {count > 0 && (
          <button className="primary" disabled={saves.applying} onClick={saves.apply}>
            {saves.applying
              ? `Putting back…${saves.progress ? ` ${saves.progress.done.toLocaleString()} of ${saves.progress.total.toLocaleString()}` : ''}`
              : `Put back ${plural(count, 'save', 'saves')}`}
          </button>
        )}
        <button className="outline" disabled={saves.applying} onClick={saves.cancelPreview}>
          Cancel
        </button>
      </p>
    </section>
  )
}

function PreviewItem({ item }: { item: RestoreItem }) {
  const changed = item.files.filter((f) => f.action !== 'same')
  return (
    <li>
      <div>
        <span className="row-name">{item.title}</span>
        <span className="muted block">
          Copy from {dateOf(item.seen)} · {item.consoleName}
        </span>
        {changed.length === 0 ? (
          <span className="muted block">Already the same as the card.</span>
        ) : (
          <ul className="file-lines">
            {changed.map((file) => (
              <li key={file.path} className="muted">
                <span>{FILE_WORDS[file.action]}: </span>
                <code>{file.path}</code>
                <span> ({formatSize(file.bytes)})</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  )
}

function Refused({ refused, saves }: { refused: RestoreRefusal[]; saves: SavesState }) {
  return (
    <div className="callout saves-refused">
      <p>{refused.length === 1 ? '1 save was left out:' : `${refused.length} saves were left out:`}</p>
      <ul className="rows">
        {refused.map((row) => (
          <li key={`${row.key}-${row.reason}`}>
            <div>
              <span className="row-name">{row.title}</span>
              <span className="muted block">{row.reason}</span>
            </div>
            {row.nextGoodVersionId && (
              <span className="row-side">
                <button className="outline" onClick={() => saves.previewRestore(`${row.title}`, [{ key: row.key, versionId: row.nextGoodVersionId! }])}>
                  Use the next good version
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The result of a put-back. A put-back can cover several games partitions, and each part is one change, so one may finish when another doesn't. */
function ResultNote({ result, onOpenHistory }: { result: RestoreOutcome; onOpenHistory: () => void }) {
  const history = (
    <button className="link" onClick={onOpenHistory}>
      Open History
    </button>
  )
  if (result.failure !== null || result.parts.length === 0) {
    return (
      <p className="callout" role="status">
        {FAILURES[result.failure ?? 'other'] ?? FAILURES.other}
      </p>
    )
  }
  const finished = result.parts.filter((p) => p.outcome.status === 'done')
  const unfinished = result.parts.filter((p) => p.outcome.status !== 'done')
  if (unfinished.length === 0) {
    return (
      <p className="result" role="status">
        Saves put back. You can undo this in History. {history}
      </p>
    )
  }
  if (finished.length === 0) {
    return (
      <p className="callout" role="status">
        {unfinished.some((p) => p.outcome.status === 'interrupted')
          ? 'Putting saves back stopped part way. Files that were finished are whole. Undo in History puts the rest back.'
          : FAILURES[unfinishedReason(unfinished)] ?? FAILURES.other}{' '}
        {history}
      </p>
    )
  }
  return (
    <p className="callout" role="status">
      Part of this finished. {partWords(finished)} put back, but {partWords(unfinished)} {unfinished.length === 1 ? 'was' : 'were'} not.
      Undo in History the part that finished, or put back the rest again. {history}
    </p>
  )
}

function partWords(parts: PartOutcome[]): string {
  const saves = parts.reduce((sum, p) => sum + p.saves, 0)
  const where = parts.map((p) => p.shown).join(', ')
  return `${saves.toLocaleString()} ${saves === 1 ? 'save' : 'saves'} on ${where}`
}

function unfinishedReason(parts: PartOutcome[]): string {
  const first = parts[0]!.outcome
  return first.status === 'failed' ? first.reason : 'other'
}

/** Saves the person removed on purpose. Their copies are still here, so they can be put back. */
function NotOnCard({ rows, saves }: { rows: GoneRow[]; saves: SavesState }) {
  const busy = saves.applying || saves.preview?.status === 'loading'
  return (
    <section className="section" aria-labelledby="saves-not-on-card-title">
      <h2 id="saves-not-on-card-title">Not on the card any more</h2>
      <p className="muted">You said these were removed on purpose. Their copies are still kept here, so you can put one back.</p>
      <ul className="rows">
        {rows.map((row) => (
          <li key={row.id} className="save-row">
            <div>
              <span className="row-name">{row.title}</span>
              <span className="muted block">
                {row.consoleName} · {KIND_WORDS[row.kind]} · last seen {dateOf(row.lastSeen)}
              </span>
            </div>
            <span className="row-side">
              {row.newestGoodId === null ? (
                <span className="muted">No good copy here</span>
              ) : (
                <button
                  className="outline"
                  disabled={busy}
                  onClick={() => saves.previewRestore(row.title, [{ key: row.id, versionId: row.newestGoodId! }])}
                >
                  Put back
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
