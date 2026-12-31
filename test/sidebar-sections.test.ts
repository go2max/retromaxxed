import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SETTINGS_PAGE_IDS, SETTINGS_PARTS, isSettingsPage, settingsPartOf, settingsSignalWords } from '../src/core/settings-parts'
import { nextTabIndex } from '../src/renderer/src/tab-keys'

// The sidebar rules (the sections under the open card, Start, No card needed, Settings and its line).
// Read as text where a render would need the whole app; the pure parts are called directly.

const ROOT = join(__dirname, '..')
const SRC = join(ROOT, 'src', 'renderer', 'src')
const read = (path: string) => readFileSync(path, 'utf8')

/** The section ids from the TABS list in Tabs.tsx: one source for the sidebar, the bar and the Help page list. */
function sectionIds(): string[] {
  const src = read(join(SRC, 'Tabs.tsx'))
  const start = src.indexOf('const TABS')
  const block = src.slice(start, src.indexOf('\n]', start))
  return [...block.matchAll(/id: '([a-z0-9-]+)'/g)].map((m) => m[1] ?? '')
}

describe('one list of sections', () => {
  it('has the ten sections, in the same order as before', () => {
    expect(sectionIds()).toEqual(['overview', 'games', 'saves', 'handheld', 'play', 'backup', 'history', 'logs', 'tools', 'files'])
  })

  it('the sidebar list and the bar both draw that one list (SectionTabs), and the bar is left out on a wide window', () => {
    const report = read(join(SRC, 'Report.tsx'))
    expect(report).toContain("createPortal(<SectionTabs value={tab} onChange={pickSection} vertical />, sections)")
    expect(report).toContain('bar={!wide}')
    expect(read(join(SRC, 'Tabs.tsx'))).toContain('aria-orientation={vertical ?')
  })

  it('the sidebar list is a vertical tablist with the same ids and panels as the bar', () => {
    const tabs = read(join(SRC, 'Tabs.tsx'))
    expect(tabs).toContain("role=\"tablist\"")
    expect(tabs).toContain("aria-orientation={vertical ? 'vertical' : 'horizontal'}")
    expect(tabs).toContain("id={`tab-${tab.id}`}")
    expect(tabs).toContain("aria-controls={`panel-${tab.id}`}")
    expect(tabs).toContain('role="tabpanel" id={`panel-${value}`}')
    // The Tools panel is kept mounted under the other sections, so a running tool is not lost (see Tabs.tsx).
    expect(tabs).toContain('id="panel-tools"')
    expect(tabs).toContain("hidden={value !== 'tools'}")
  })
})

describe('keyboard in the section list', () => {
  it('Down and Up move in the vertical list, and wrap at the ends', () => {
    expect(nextTabIndex('ArrowDown', 0, 10, true)).toBe(1)
    expect(nextTabIndex('ArrowUp', 0, 10, true)).toBe(9)
    expect(nextTabIndex('ArrowDown', 9, 10, true)).toBe(0)
  })

  it('Left and Right move on the bar, and also in the list', () => {
    expect(nextTabIndex('ArrowRight', 2, 10, false)).toBe(3)
    expect(nextTabIndex('ArrowLeft', 0, 10, false)).toBe(9)
    expect(nextTabIndex('ArrowRight', 2, 10, true)).toBe(3)
  })

  it('Home and End go to the first and last section', () => {
    expect(nextTabIndex('Home', 5, 10, true)).toBe(0)
    expect(nextTabIndex('End', 5, 10, true)).toBe(9)
  })

  it('other keys do nothing, and an empty list moves nowhere', () => {
    expect(nextTabIndex('a', 0, 10, true)).toBeNull()
    expect(nextTabIndex('ArrowDown', 0, 0, true)).toBeNull()
  })

  it('Ctrl+1 to Ctrl+4 still focus the section by its id', () => {
    expect(read(join(SRC, 'Report.tsx'))).toContain("document.getElementById(`tab-${id}`)?.focus()")
  })
})

describe('a running tool survives a change of section and opening Settings', () => {
  it('the card pages stay mounted: they are hidden, never removed, under Settings', () => {
    const app = read(join(SRC, 'App.tsx'))
    expect(app).toContain('<div ref={pagesRef} hidden={!report || overlayOpen}>')
    // Settings is drawn beside the pages, never in place of them.
    expect(app).not.toMatch(/settingsOpen \? <[A-Za-z]+[^>]*\/?>[\s\S]{0,40}pagesRef/)
    expect(app).toContain('{settingsOpen && <SettingsPage focus={settingsFocus} onExit={goStart} />}')
    expect(app).toMatch(/const overlayOpen = [^\n]*settingsOpen/)
  })

  it('the chain of start-page screens is hidden under Settings, not unmounted', () => {
    expect(read(join(SRC, 'App.tsx'))).toContain('<div hidden={settingsOpen}>')
  })

  it('a new card never opens over Settings', () => {
    expect(read(join(SRC, 'App.tsx'))).toContain('!settingsRef.current && !busyHere')
  })
})

describe('the Settings page', () => {
  it('has the five parts, each with its heading, and the moved components in them', () => {
    expect(SETTINGS_PARTS.map((p) => p.heading)).toEqual(['How much it does', 'Colours and looks', 'Safe files', 'Updates', 'About'])
    const settings = read(join(SRC, 'Settings.tsx'))
    for (const part of SETTINGS_PARTS) expect(settings).toContain(`data-part="${part.id}"`)
    for (const name of ['HelpLevelControl', 'ThemeChoiceControl', 'SafeFilesSettings part', 'AppUpdateLine', 'SettingsPlaceNote']) {
      expect(settings).toContain(name.replace(' part', ''))
    }
    expect(settings).toContain("t('about.safe')")
    expect(settings).toContain('window.studio.openProject()')
  })

  it('every part is reachable by openPage, and the top of the page too', () => {
    for (const part of SETTINGS_PARTS) {
      expect(isSettingsPage(`settings-${part.id}`)).toBe(true)
      expect(settingsPartOf(`settings-${part.id}`)).toBe(part.id)
    }
    expect(isSettingsPage('settings')).toBe(true)
    expect(isSettingsPage('settings-nothing')).toBe(false)
  })

  it('no id is written twice in the Settings page or the moved Safe files part', () => {
    const files = [join(SRC, 'Settings.tsx'), join(SRC, 'safe-files', 'SafeFilesSettings.tsx')]
    const ids = files.flatMap((f) => [...read(f).matchAll(/ id="([^"]+)"/g)].map((m) => m[1] ?? ''))
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('Help links that open a part name a part that exists', () => {
    const dir = join(ROOT, 'data', 'help')
    const wheres = readdirSync(dir)
      .filter((n) => n.endsWith('.json'))
      .flatMap((n) => [...read(join(dir, n)).matchAll(/"where": "(settings-[a-z-]+)"/g)].map((m) => m[1] ?? ''))
    expect(wheres.length).toBeGreaterThan(0)
    for (const where of wheres) expect(SETTINGS_PAGE_IDS).toContain(where)
  })
})

describe('the line beside Settings', () => {
  it('says an update that is ready, and a Safe files problem', () => {
    expect(settingsSignalWords({ updateReady: true, safeFilesLook: false, failed: false })).toEqual(['Update ready'])
    expect(settingsSignalWords({ updateReady: false, safeFilesLook: true, failed: false })).toEqual(['Safe files needs a look'])
  })

  it('says that a version is out, which is all a Mac ever hears', () => {
    expect(settingsSignalWords({ updateReady: false, updateOut: '1.2.0', safeFilesLook: false, failed: false })).toEqual(['Version 1.2.0 is out'])
    expect(settingsSignalWords({ updateReady: true, updateOut: null, safeFilesLook: false, failed: false })).toEqual(['Update ready'])
    expect(read(join(SRC, 'Settings.tsx'))).toContain("view?.kind === 'available' ? view.version : null")
  })

  it('a Mac copy in the wrong place says so beside Settings', () => {
    expect(settingsSignalWords({ updateReady: false, macHint: 'Not in Applications yet', safeFilesLook: false, failed: false })).toEqual(['Not in Applications yet'])
  })

  it('says nothing when all is fine, and says a failed read rather than "fine"', () => {
    expect(settingsSignalWords({ updateReady: false, safeFilesLook: false, failed: false })).toEqual([])
    expect(settingsSignalWords({ updateReady: false, safeFilesLook: false, failed: true })).toEqual(["Couldn't read updates or Safe files"])
  })

  it('Safe files is read for a problem: unreadable, or a set-aside note', () => {
    expect(read(join(SRC, 'Settings.tsx'))).toContain('safe.unreadable || safe.note !== null')
  })
})

describe('the sidebar layout', () => {
  it('the sections are drawn under the open card only on a wide window (760 px or more)', () => {
    const app = read(join(SRC, 'App.tsx'))
    expect(app).toContain("'(min-width: 760px)'")
    expect(app).toContain('const showSections = wide && sideReport !== null')
  })

  it('the sidebar folds below 760 px, and the bar of sections comes back with it', () => {
    const css = read(join(SRC, 'styles.css'))
    expect(css).toContain('@media (max-width: 759px) {\n  .app {')
    expect(css).toContain('@media (max-width: 759px) {\n  .tablist')
  })

  it('the sidebar has Start, Cards, No card needed and one quiet row, in that order', () => {
    const app = read(join(SRC, 'App.tsx'))
    const at = (text: string) => app.indexOf(text)
    expect(at("aria-label={t('nav.start')}")).toBeGreaterThan(0)
    expect(at("aria-label={t('nav.cards')}")).toBeGreaterThan(at("aria-label={t('nav.start')}"))
    expect(at("aria-label={t('nav.noCard')}")).toBeGreaterThan(at("aria-label={t('nav.cards')}"))
    expect(at('className="side-foot"')).toBeGreaterThan(at("aria-label={t('nav.noCard')}"))
  })

  it('No card needed lists only the places that exist without a card', () => {
    const app = read(join(SRC, 'App.tsx'))
    const block = app.slice(app.indexOf("aria-label={t('nav.noCard')}"), app.indexOf('className="side-foot"'))
    expect([...block.matchAll(/\{t\('(nav\.[A-Za-z]+)'\)\}\n\s+<\/button>/g)].map((m) => m[1]!)).toEqual(['nav.setUp', 'nav.myCards', 'nav.kept'])
    expect(app).toContain('<KeptBackups onExit=')
    expect(read(join(SRC, 'App.tsx'))).toContain("goPlace('#my-cards-title')")
    expect(read(join(SRC, 'setup', 'SetUp.tsx'))).toContain('id="new-cards-entry"')
    expect(read(join(SRC, 'my-cards', 'MyCards.tsx'))).toContain('id="my-cards-title"')
  })
})

describe('the open card while Settings, Help or Start is open', () => {
  it('the card is not the current page then: aria-current only when its page is on screen', () => {
    const app = read(join(SRC, 'App.tsx'))
    expect(app).toContain("aria-current={!sideQuiet && report?.driveId === card.id ? 'true' : undefined}")
    expect(app).toContain("className={sideQuiet ? 'side-sections quiet' : 'side-sections'}")
  })

  it('its sections stay listed, and a section click shows the card again', () => {
    const app = read(join(SRC, 'App.tsx'))
    expect(app).toContain("{t('nav.sample')}\n                </button>")
    expect(app).toContain("aria-current={!sideQuiet && report?.isSample ? 'true' : undefined} onClick={backToCard}")
    expect(app).toContain('const backTo')
    expect(app).toContain('if (report) setBackTo(report)')
    expect(app).toContain('onSectionPick={backToCard}')
    expect(read(join(SRC, 'Report.tsx'))).toMatch(/const pickSection = \(id: TabId\) => \{[^}]*onSectionPick\?\.\(\)[\s\S]*?else changeTab\(id\)/)
  })

  it('the explanation line under Settings is gone', () => {
    expect(read(join(SRC, 'Settings.tsx'))).not.toContain('Start takes you back')
  })
})

describe('one heading per Settings part', () => {
  it('the controls keep their names, but their captions are read only', () => {
    expect(read(join(SRC, 'help-level', 'HelpLevelControl.tsx'))).toContain("className=\"sr-only\">{t('settings.howMuchLabel')}")
    expect(read(join(SRC, 'ThemeChoice.tsx'))).toContain("className=\"sr-only\">{t('settings.colours')}")
    expect(read(join(SRC, 'ThemeChoice.tsx'))).toContain('aria-labelledby={labelId}')
  })
})

describe('the open tool', () => {
  it('its run function is stable, so the start-up status read is not started again on every render (Escape waits for running reads)', () => {
    const tools = read(join(SRC, 'tools', 'index.tsx'))
    expect(tools).toContain('const runTool = useCallback(')
    expect(tools).toContain('[toolId, driveId]')
    expect(tools).toContain('run={runTool}')
  })
})
