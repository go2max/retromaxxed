import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Every IPC channel in the main process is listed here, once, with its card status. A channel that writes to a card
 * must reach the write gate (src/main/write-gate.ts) inside its own handler, or be whole-image writing that stays allowed.
 * A new channel that is in none of the lists fails this test, so nobody can add a card writer without deciding about it.
 * Channels in NOT_CARD either read the card or write only to this computer (its backup folder, its settings, the
 * computer's clipboard or folders). The file-level review of each one is in the work log for issue 359.
 */
const GATED: Record<string, string> = {
  'indie:install': 'indie-library.ts',
  'saves:apply': 'saves.ts',
  'saves:copies-apply': 'saves.ts',
  'backuprestore:apply': 'saves.ts',
  'bootrestore:apply': 'saves.ts',
  'problems:fix': 'handheld.ts',
  'repairs:undo': 'handheld.ts',
  'menustats:save': 'handheld.ts',
  'lastplayed:clean': 'handheld.ts',
  'handheld:install': 'handheld.ts',
  'handheld:remove-helper': 'handheld.ts',
  'handheld:save': 'handheld.ts',
  'handheld:consoles-save': 'handheld.ts',
  'handheld:cores-save': 'handheld.ts',
  'handheld:layouts-save': 'handheld.ts',
  'handheld:border-save': 'handheld.ts',
  'handheld:border-recheck': 'handheld.ts',
  'handheld:pick-picture': 'handheld.ts',
  'handheld:remove-picture': 'handheld.ts',
  'plays:sync': 'handheld.ts',
  'recipe:try-patch': 'fix-recipe-ipc.ts',
  'move:model-apply': 'move.ts',
  'move:backup-apply': 'move.ts',
  'move:bring-start': 'move.ts',
  'cards:cleanup-now': 'index.ts',
  'changes:apply': 'index.ts',
  'changes:free': 'index.ts',
  'changes:undo': 'index.ts',
  'art:picture-apply': 'index.ts',
  'cheats:save': 'index.ts',
  'tools:run': 'tools.ts',
  'changes:undoGroup': 'index.ts',
  'newcards:event': 'new-cards.ts',
  'newcards:pair-event': 'new-cards.ts',
}

const ALLOWED_WHOLE_IMAGE: Record<string, string> = {
  'format:run': 'Writes a whole new image: replaces the damaged list. Allowed; the app asks for a full backup first (not built yet).',
  'move:write': 'Writes a whole new image to a card: allowed on a damaged card for the same reason.',
  'move:practice-run': 'Practice run on the made-up practice card only.',
}

const NOT_CARD = new Set<string>([
  // The language of the words is saved in the app's data folder, never on a card (#86).
  'language:initial',
  'language:set',
  // Downloads go into the app's own folder on the computer, never onto a card.
  'download:look',
  'download:newer',
  'download:pause',
  'download:remove-kept',
  'download:plan',
  'download:start',
  'download:status',
  'download:stop',
  'links:removable-settings',
  // Reads what each card is doing for the sidebar, and forgets the "Done" the person has seen. Never writes the card.
  'jobs:status',
  'jobs:seen',
  // Writes only this computer's stored result (never the card): "I repaired this card" after a new check and a new backup.
  'cards:repaired',
  // Read only (batch-7): scan, room and screen size readings, and a computer-side state update.
  'cards:scan-quick',
  'backup:room',
  'art:screen-size',
  'move:fill-system',
  'saves:share-check',
  // Reads the old copies' question. The answer writes only this computer's own folder for the card (never the card).
  'saves:card-question',
  'saves:card-answer',
  // Read only: asks the file-list check (direct read or stored result). Writes nothing.
  'cards:file-list',
  'art:check',
  'art:crop-picture',
  'art:crop-preset',
  'art:drop-picture',
  // Reads the drop's paths and keeps them in the main process. Writes nothing to a card: the copy is gated in the tool.
  'games:drop',
  'art:image',
  'art:open-reference',
  'art:pick-picture',
  'art:picture-preview',
  'art:reference',
  'art:shot-picture',
  'backup-place:cancel-choice',
  'backup-place:choose',
  'backup-place:confirm',
  'backup-place:look-again',
  'backup-place:remove-old',
  'backup-place:status',
  'backup-place:stop',
  'backup-place:use-previous',
  'backup:check',
  'backup:check-stop',
  'backup:checks',
  // "Backups on this computer": reads the list, checks one backup (its result is kept on this computer) and opens a folder. Never writes a card.
  'kept:check',
  'kept:list',
  'kept:open',
  'backup:create',
  'backup:list',
  'backup:open-folder',
  'backup:plan',
  'backuprestore:plan',
  'bootrestore:plan',
  'cards:cleanup-choice',
  'cards:cleanup-choice-set',
  'cards:cleanup-look',
  'cards:copy-report',
  // Reads the saved steps of "Set up my new cards" and their page. The write channel is in GATED.
  'newcards:status',
  'newcards:view',
  // Two cards at once: the look, the start (it only sets up, writes nothing) and the view. The events are in GATED: a start asks writeBlocked.
  'newcards:pair-look',
  'newcards:pair-start',
  'newcards:pair-view',
  'cards:eject',
  'cards:kinds',
  'cards:list',
  'cards:sample',
  'cards:scan',
  'cards:set-kind',
  'changes:after-eject',
  'changes:check',
  'changes:freePreview',
  'changes:list',
  'changes:plan',
  'cheats:check',
  'cheats:folders',
  'cheats:list',
  'cheats:read',
  'crash:banner',
  'crash:dismiss',
  'crash:forced',
  'crash:report',
  'duplicates:compare',
  'duplicates:stop',
  'format:view',
  'handheld:autosave-dismiss',
  'handheld:autosave-offer',
  'handheld:clock-ask-get',
  'handheld:clock-ask-set',
  'handheld:consoles-read',
  'handheld:cores-read',
  'handheld:layouts-read',
  'handheld:border-read',
  'handheld:border-context',
  'handheld:border-pick',
  'handheld:kid-count',
  'handheld:picture',
  'handheld:read',
  'handheld:tool-name',
  'handheld:wifi',
  // The facts file the handheld wrote for the project: read only, shown with a Copy button. Nothing is sent.
  'handheld:facts',
  'help-level:get',
  'help-level:set',
  // This computer's country, read only: the region the duplicates page suggests. Nothing is sent or written.
  'region:computer',
  // Browser links, the copy's choice, and the safe files settings: the app's own folder on this computer only.
  'help:outside', 'move:copy-consoles', 'move:copy-choice',
  'safe-files:status', 'safe-files:consent', 'safe-files:save-key', 'safe-files:remove-key', 'safe-files:open-key-page',
  'lastplayed:plan',
  'library:check',
  'library:forget',
  'library:load',
  'library:mine',
  'library:read',
  'library:record',
  'library:report',
  'library:take',
  // Indie games (#302): the list, the tester switch, the install preview, the tester form and the source link. Read or open a link only.
  'indie:games', 'indie:setting-get', 'indie:setting-set', 'indie:install-check', 'indie:tell-text', 'indie:tell', 'indie:source',
  'links:device-context',
  'links:handheld-app',
  'links:project',
  'links:report-device',
  'links:support',
  'logs:copy',
  'logs:open',
  'logs:read',
  'menustats:read',
  'move:acknowledge-unchecked',
  'move:allow-writing',
  'move:backup',
  'move:backup-plan',
  'move:backups',
  'move:begin',
  'move:bring-plan',
  'move:cancel-job',
  'move:cards',
  'move:choose-system',
  'move:computer-check',
  'move:copy-choose',
  'move:copy-plan',
  'move:copy-skip',
  'move:copy-start',
  'move:eject-new',
  'move:games-cards',
  'move:games-choice',
  'move:go',
  'move:hash-check',
  'move:job-pause',
  'move:model-plan',
  'move:models',
  'move:open-link',
  'move:open-rufus',
  'move:pick-image',
  'move:practice-image',
  'move:ready',
  'move:rufus-card',
  'move:start-over',
  'move:started',
  'move:systems',
  'move:view',
  'move:write-cancel',
  'my-cards:run',
  'plays:answer',
  'plays:lastPlayed',
  'plays:question',
  'plays:questions-switch',
  'plays:read',
  'plays:suggest',
  'problems:cancel',
  'problems:check',
  'recipe:answer',
  'recipe:look',
  'recipe:open',
  'recipe:options',
  'recipe:preview-save',
  'recipe:save',
  'recipe:try-emulator',
  'repairs:copy',
  'repairs:open',
  'repairs:read',
  'saves:about-get',
  'saves:about-set',
  'saves:copies-plan',
  'saves:copies-view',
  'saves:csv-plan',
  'saves:csv-write',
  'saves:dismiss',
  'saves:keep',
  'saves:keep-choice-get',
  'saves:keep-choice-set',
  'saves:keep-told',
  'saves:keep-version',
  'saves:plan',
  'saves:retention-apply',
  'saves:retention-plan',
  'saves:setting-get',
  'saves:setting-set',
  'saves:share-add',
  'saves:share-note',
  'saves:share-open',
  'saves:share-plan',
  'saves:share-write',
  'saves:versions',
  'saves:view',
  'settings-place:note',
  'theme:get',
  'theme:initial',
  'theme:set',
  'tools:cancel',
  'update:check',
  'update:get',
  'update:install-on-close',
  'update:mac-chip',
  'update:mac-chip-restart',
  'update:mac-move',
  'update:mac-not-now',
  'update:open-page',
  'update:restart',
  'update:set-enabled',
  'update:skip',
])

const MAIN = join(__dirname, '..', 'src', 'main')

function mainFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return mainFiles(path)
    return path.endsWith('.ts') ? [path] : []
  })
}

/** Every channel registered in the main process, with the text of its handler (up to the next registration). */
function channels(): { name: string; body: string; file: string }[] {
  const out: { name: string; body: string; file: string }[] = []
  for (const file of mainFiles(MAIN)) {
    const text = readFileSync(file, 'utf8')
    const hits = [...text.matchAll(/ipcMain\.(?:handle|on)\(\s*'([^']+)'/g)]
    hits.forEach((hit, i) => {
      const end = i + 1 < hits.length ? hits[i + 1]!.index : text.length
      out.push({ name: hit[1]!, body: text.slice(hit.index, end), file })
    })
  }
  return out
}

const GATE_CALL = /writeBlocked\(|gateCardWrite\(|runCardChange\(/

describe('card-writing IPC channels all reach the write gate', () => {
  const found = channels()
  const names = new Set(found.map((c) => c.name))

  it('lists every channel in the main process in exactly one group', () => {
    const unknown = [...names].filter((n) => !(n in GATED) && !(n in ALLOWED_WHOLE_IMAGE) && !NOT_CARD.has(n))
    expect(unknown).toEqual([])
  })

  it('has no stale entries: each listed channel exists in the source', () => {
    const listed = [...Object.keys(GATED), ...Object.keys(ALLOWED_WHOLE_IMAGE), ...NOT_CARD]
    expect(listed.filter((n) => !names.has(n))).toEqual([])
  })

  it('a blocked gated channel says card-file-list (or the sentence), never a bare null or a silent failure', () => {
    const bare = Object.keys(GATED).filter((name) => {
      if (name === 'tools:run') return false // tools: the sentence comes from CardBlockedError (tools.ts)
      const hit = found.find((c) => c.name === name)
      if (!hit) return true
      const blocked = [...hit.body.matchAll(/writeBlocked\([^\n]*\)\)\)?\s*return\s+([^\n]+)/g)].map((m) => m[1] ?? '')
      if (blocked.length === 0) return true
      return blocked.some((ret) => !/card-file-list|blockedRestore\(|BLOCKED_ACTION_TEXT|BLOCK_SENTENCE/.test(ret) || /^null\b/.test(ret.trim()))
    })
    expect(bare).toEqual([])
  })

  it('gives every card-writing channel a gate call inside its own handler', () => {
    const failing = Object.keys(GATED).filter((name) => {
      const hit = found.find((c) => c.name === name)
      if (!hit) return true
      if (name === 'tools:run') return !readFileSync(hit.file, 'utf8').includes('runCardChange(')
      return !GATE_CALL.test(hit.body)
    })
    expect(failing).toEqual([])
  })
})
