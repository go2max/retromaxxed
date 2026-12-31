import { useCallback, useEffect, useRef, useState, type ComponentType, type MutableRefObject } from 'react'
import { matchesText } from '../../../core/search'
import type { ToolResult } from '../../../core/tool-types'
import { LEAVE_TEXT } from './edit-details/fields'
import { holdCard } from './card-hold'
import { HelpWithPage, ToolProblemHelp } from '../help/HelpWord'
import { PROBLEM_TEXT } from '../../../core/help-problems'
import './tools.css'

/** A game handed from another screen to a tool that takes games (Collections). Id and names only. */
export interface HandedGame {
  id: string
  title: string
  console: string
}

export interface ToolScreenProps {
  driveId: string
  /** Games chosen on another screen, when the tool was opened for them. Only tools that take games use it. */
  picked?: HandedGame[]
  /** Runs one of the tool's actions in the main process. */
  run: (action: string, args?: unknown) => Promise<ToolResult>
  cancel: () => void
  /** Progress of the running action, or null. `files` is there when the tool counts files too. */
  progress: { done: number; total: number; files?: { done: number; total: number } } | null
  /** Opens another tool by its id, such as the help bundle. */
  openTool?: (id: string) => void
  /** Tells the Tools tab whether this tool holds choices that leaving would drop. Stable across renders. */
  onUnsaved?: (unsaved: boolean) => void
  /** How the tool was asked to start: "choose" opens its file dialog, "dropped" plans the files dropped on the Games tab. */
  start?: ToolStart
  /** Changes with each request from another screen, so each request starts the tool once. */
  startId?: object
}

/** A start asked for by another screen. Only "Add games" uses one. */
export type ToolStart = 'choose' | 'dropped'

export interface ToolScreen {
  id: string
  title: string
  /** One plain sentence. */
  summary: string
  group: 'Tidy up' | 'Games' | 'Pictures and sound' | 'Check and repair' | 'Handheld'
  /** When this returns false, the tool is not listed at all. Omitted: always listed. */
  shown?: () => boolean
  Screen: ComponentType<ToolScreenProps>
}

/** Every folder in ./ with a tool.tsx is one tool. Adding a folder adds the tool; nothing here needs changing. */
const modules = import.meta.glob<{ tool: ToolScreen }>('./*/tool.tsx', { eager: true })
const GROUPS: ToolScreen['group'][] = ['Check and repair', 'Tidy up', 'Games', 'Pictures and sound', 'Handheld']
const tools = Object.values(modules)
  .map(({ tool }) => tool)
  .filter((tool) => tool.shown?.() ?? true)
  .sort((a, b) => a.title.localeCompare(b.title))

/** A plain sentence for a result that isn't ok. A card's own "don't write" sentence (from the main process) comes first. */
export function problemText(result: Exclude<ToolResult, { ok: true }>): string {
  return result.message ?? PROBLEM_TEXT[result.reason]
}

/** Asks the Tools page of a card (its id is the detail) to go back to the list of tools. */
export const TOOLS_LIST = 'studio:tools-list'

/** The Tools tab: a list by group, and one tool open at a time. Lives in Report, so an open tool survives switching tabs. */
export function ToolsTab({
  driveId,
  unsaved,
  startTool = null,
  request = null,
  onRan
}: {
  driveId: string
  unsaved: MutableRefObject<boolean>
  /** A tool to open at once, asked for by the Help tab. */
  startTool?: string | null
  /** The same from another screen, as a new object each time. Only a known tool opens. */
  request?: { id: string; picked?: HandedGame[]; start?: ToolStart } | null
  /** Called after every tool action that ran: it may have changed what is on the card. */
  onRan?: () => void
}) {
  const [openId, setOpenId] = useState<string | null>(startTool)
  // Tells the card page that a tool is open, so only the tool shows its own "Help with this page" (see Report.tsx).
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('studio:tool-open', { detail: openId !== null }))
  }, [openId])
  useEffect(() => {
    if (startTool !== null) setOpenId(startTool)
  }, [startTool])
  useEffect(() => {
    if (request && tools.some((tool) => tool.id === request.id)) setOpenId(request.id)
  }, [request])
  const setUnsaved = useCallback((value: boolean) => void (unsaved.current = value), [unsaved])
  // Back and Escape ask first when the open tool holds choices that leaving would drop.
  const leaveTool = () => {
    if (unsaved.current && !window.confirm(LEAVE_TEXT)) return
    setOpenId(null)
  }
  const [progress, setProgress] = useState<ToolScreenProps['progress']>(null)
  /** A run refused because another job holds a card: the sentence and the card in the way. */
  const [blocked, setBlocked] = useState<{ message: string; cardId: string } | null>(null)
  const [text, setText] = useState('')
  // The "Open" button of the tool that is shown, so focus can go back to it when the tool closes.
  const openers = useRef<Record<string, HTMLButtonElement | null>>({})
  const lastOpened = useRef<string | null>(null)
  const toolRef = useRef<HTMLElement | null>(null)
  // How many requests the open tool is waiting for. Escape must not leave a tool that is still working.
  const running = useRef(0)
  useEffect(() => {
    if (openId === null && lastOpened.current !== null) {
      openers.current[lastOpened.current]?.focus()
      lastOpened.current = null
    } else if (openId !== null) {
      // A new tool starts at its heading, so a screen reader reads its title.
      toolRef.current?.querySelector('h2')?.focus()
    }
  }, [openId])
  // Escape leaves an open tool, wherever focus is. A control inside the tool that already used Escape calls preventDefault.
  useEffect(() => {
    if (openId === null) return
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && running.current === 0) leaveTool()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openId])
  // "Tools" in the sidebar, pressed again: back to the list, by the same rules as Escape.
  useEffect(() => {
    if (openId === null) return
    const onList = (event: Event) => {
      if ((event as CustomEvent<string>).detail === driveId && running.current === 0) leaveTool()
    }
    window.addEventListener(TOOLS_LIST, onList)
    return () => window.removeEventListener(TOOLS_LIST, onList)
  }, [openId, driveId])
  // While a tool is open, its card stays on screen (see card-hold.ts): a card that drops out of one poll keeps its result.
  useEffect(() => (openId === null ? undefined : holdCard(driveId)), [openId, driveId])
  // One stable function per open tool. A screen puts it in an effect (the status read on open), so a new one on every
  // render would start that read again and again, and Escape would wait for it (running > 0).
  const toolId = openId
  // Kept in a ref, so runTool stays the same function.
  const onRanRef = useRef(onRan)
  onRanRef.current = onRan
  const runTool = useCallback(
    async (action: string, args?: unknown): Promise<ToolResult> => {
      if (toolId === null) return { ok: false, reason: 'failed' }
      setProgress(null)
      setBlocked(null)
      running.current++
      const stop = window.studio.onToolProgress((id, value, forDrive) => id === toolId && forDrive === driveId && setProgress(value))
      try {
        const result = await window.studio.runTool(driveId, toolId, action, args)
        // Refused because another job holds a card: say which card, and offer to open it.
        if (result.ok) onRanRef.current?.()
        setBlocked(!result.ok && result.reason === 'busy' && result.cardId ? { message: result.message ?? '', cardId: result.cardId } : null)
        return result
      } catch {
        return { ok: false, reason: 'failed' }
      } finally {
        running.current--
        stop()
        setProgress(null)
      }
    },
    [toolId, driveId]
  )
  const open = tools.find((tool) => tool.id === openId)
  const shown = tools.filter((tool) => matchesText([tool.title, tool.summary], text))

  if (open) {
    return (
      <section ref={toolRef}>
        <div className="tool-head">
          <p>
            <button type="button" className="link" onClick={leaveTool}>
              Back to tools
            </button>
          </p>
          <h2 tabIndex={-1} className="tool-title">{open.title}</h2>
          {blocked && (
            <p className="callout">
              {blocked.message}{' '}
              <button type="button" className="outline" onClick={() => window.dispatchEvent(new CustomEvent('studio:open-card', { detail: blocked.cardId }))}>
                Open that card
              </button>
            </p>
          )}
          <p className="muted">{open.summary}</p>
        </div>
        <div className="tool-help">
          <HelpWithPage page={open.id} />
          <ToolProblemHelp />
        </div>
        <open.Screen driveId={driveId} picked={request && request.id === open.id ? request.picked : undefined} start={request && request.id === open.id ? request.start : undefined} startId={request && request.id === open.id ? request : undefined} run={runTool} cancel={() => void window.studio.cancelTool(driveId, open.id)} progress={progress} openTool={setOpenId} onUnsaved={setUnsaved} />
      </section>
    )
  }
  if (tools.length === 0) return <p className="muted">No tools yet.</p>
  return (
    <>
      <div className="search-row tools-search">
        <input
          type="search"
          className="search"
          placeholder="Search tools"
          aria-label="Search tools"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && text !== '') {
              event.preventDefault()
              setText('')
            }
          }}
        />
        {text !== '' && (
          <button type="button" className="link" onClick={() => setText('')}>
            Clear
          </button>
        )}
      </div>
      {shown.length === 0 && (
        <div className="empty">
          <p>No tools match “{text.trim()}”.</p>
          <button type="button" className="link" onClick={() => setText('')}>
            Clear search
          </button>
        </div>
      )}
      {GROUPS.filter((group) => shown.some((tool) => tool.group === group)).map((group) => (
        <section key={group}>
          <h2>{group}</h2>
          <ul className="rows">
            {shown
              .filter((tool) => tool.group === group)
              .map((tool) => (
                <li key={tool.id}>
                  <div>
                    <span className="row-name">{tool.title}</span>
                    <span className="muted small block">{tool.summary}</span>
                  </div>
                  <button
                    type="button"
                    className="link"
                    ref={(el) => {
                      openers.current[tool.id] = el
                    }}
                    onClick={() => {
                      lastOpened.current = tool.id
                      setOpenId(tool.id)
                    }}
                    aria-label={`Open ${tool.title}`}
                  >
                    Open
                  </button>
                </li>
              ))}
          </ul>
        </section>
      ))}
    </>
  )
}
