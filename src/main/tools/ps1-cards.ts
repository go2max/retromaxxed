/**
 * PlayStation 1 games and memory cards. The window sends a fix's key ("card-repair:<card>", "rename-card:<card>",
 * "cue-names:<sheet>", "empty-card:<game id>") and "yes" or "no" only, never a path. Each key is checked against a
 * fresh scan of the card, and file names come from that scan. Every change goes through src/core/changes.ts, so
 * History can undo it and the old copy is kept.
 */
import { lstat, readFile } from 'node:fs/promises'
import { applyRename, applySaves, undoChange } from '../../core/changes'
import { halfRenamedText, PSX_FOLDER, rewriteSheetNames, scanPs1, sha256Hex, type Ps1Fix, type Ps1Scan } from '../../core/ps1-cards'
import { inspectCard, makeEmptyCard, repairCard } from '../../core/ps1-card'
import { checkDrive } from '../../core/safety'
import { gamesPartitions } from '../../core/scan'
import type { MainTool, ToolContext } from '../../core/tool-types'

const KEY = /^(card-repair|rename-card|cue-names|empty-card|move-psp|put-back):(.{1,300})$/
const SAFE_NAME = /^[^\\/\0]{1,200}$/

function keyOf(fix: Ps1Fix): string {
  switch (fix.kind) {
    case 'card-repair':
      return `card-repair:${fix.card}`
    case 'rename-card':
      return `rename-card:${fix.from}`
    case 'cue-names':
      return `cue-names:${fix.cue}`
    case 'empty-card':
      return `empty-card:${fix.game}`
    case 'move-psp':
      return `move-psp:${fix.file}`
    case 'put-back':
      return `put-back:${fix.from}`
  }
}

/** The games partition, when the card has exactly one. */
function place(context: ToolContext): { label: string | null; path: string } | null {
  const parts = gamesPartitions(context.drive)
  if (parts.length !== 1 || !parts[0]!.mountPath) return null
  return { label: parts[0]!.label, path: parts[0]!.mountPath! }
}

/** Finds the fix for a key in a fresh scan. Null when the card no longer has it. */
async function fixFor(context: ToolContext, key: unknown): Promise<{ fix: Ps1Fix; scan: Ps1Scan } | null> {
  if (typeof key !== 'string' || !KEY.test(key)) return null
  const scan = await scanPs1(context.drive)
  if (!scan.ok) return null
  const fix = scan.fixes.find((f) => keyOf(f) === key)
  return fix ? { fix, scan } : null
}

export const tool: MainTool = {
  id: 'ps1-cards',
  actions: {
    /** Every PS1 game and card on the card, what is wrong, and the fixes that are certain. Reads only. */
    async scan(context: ToolContext) {
      const safety = checkDrive(context.drive)
      if (!safety.ok) return { ok: false, refusal: safety.reason }
      const scan = await scanPs1(context.drive)
      return {
        ok: scan.ok,
        refusal: scan.refusal,
        notes: scan.notes,
        games: scan.games.map((g) => ({
          id: g.id,
          title: g.title,
          fileName: g.fileName,
          card: g.card,
          cardMatch: g.cardMatch,
          verdict: g.disc ? g.disc.verdict : null,
          reasons: g.disc ? g.disc.reasons : [],
          words: g.words,
          notes: g.notes,
          needsPlaylist: g.needsPlaylist
        })),
        cards: scan.cards.map((c) => ({
          name: c.name,
          bytes: c.bytes,
          readable: c.report.readable,
          state: c.report.state,
          saves: c.report.saves.map((s) => ({ productCode: s.productCode, title: s.title, titleState: s.titleState, blocks: s.blocks.length, bytes: s.bytes })),
          problems: c.report.problems.map((p) => p.text)
        })),
        halfRenamed: (scan.halfRenamed ?? []).map((h) => ({ from: h.from, to: h.to, taken: h.taken, label: h.label })),
        fixes: scan.fixes.map((f) => ({ key: keyOf(f), label: f.label, kind: f.kind }))
      }
    },

    /** Says what a fix would do, before anything is written. Reads only. */
    async preview(context: ToolContext, args: unknown) {
      const key = typeof args === 'object' && args !== null ? (args as { key?: unknown }).key : undefined
      const found = await fixFor(context, key)
      if (!found) return { ok: false, reason: 'This fix is no longer on the card. Look at the card again.' }
      const { fix } = found
      if (fix.kind === 'card-repair') return { ok: true, key, label: fix.label, changes: fix.changes, note: 'Only the check bytes change. Every save stays the same.' }
      if (fix.kind === 'cue-names') return { ok: true, key, label: fix.label, changes: fix.names.length, note: 'Only the names on the FILE lines change.' }
      if (fix.kind === 'move-psp') return { ok: true, key, label: fix.label, changes: 1, note: 'Only the file moves. Its name and bytes do not change.' }
      if (fix.kind === 'put-back') return { ok: true, key, label: fix.label, changes: 1, note: 'Only the name changes back. The bytes stay the same.' }
      if (fix.kind === 'rename-card') return { ok: true, key, label: fix.label, changes: 2, note: 'The name changes in two steps. If the second step fails, the first is undone.' }
      return { ok: true, key, label: fix.label, changes: 1, note: 'Nothing is lost: there is no card for this game yet.' }
    },

    /** Applies one fix, after the window's yes. Each change is one History entry with Undo. */
    async apply(context: ToolContext, args: unknown) {
      const key = typeof args === 'object' && args !== null ? (args as { key?: unknown }).key : undefined
      const found = await fixFor(context, key)
      if (!found) return { status: 'refused', reason: 'This fix is no longer on the card. Look at the card again.' }
      const where = place(context)
      if (!where) return { status: 'refused', reason: 'PlayStation games can be changed only when the card has one games partition.' }
      const { fix } = found
      const base = `${where.path}/${PSX_FOLDER}`
      let stuck: string | null = null
      const outcome = await context.change(async () => {
        if (fix.kind === 'card-repair') {
          if (!SAFE_NAME.test(fix.card)) return { status: 'failed' as const, reason: 'other' as const }
          const bytes = await readFile(`${base}/${fix.card}`)
          if (!inspectCard(bytes).readable) return { status: 'failed' as const, reason: 'other' as const }
          const { bytes: out } = repairCard(bytes)
          return applySaves(context.drive, [{ label: where.label, path: `${PSX_FOLDER}/${fix.card}`, sha256: sha256Hex(out), data: out }], fix.label, (p) => context.progress(p.done, p.total), context.signal)
        }
        if (fix.kind === 'empty-card') {
          if (!SAFE_NAME.test(fix.card) || (await lstat(`${base}/${fix.card}`).catch(() => null))) return { status: 'failed' as const, reason: 'other' as const }
          const out = makeEmptyCard()
          return applySaves(context.drive, [{ label: where.label, path: `${PSX_FOLDER}/${fix.card}`, sha256: sha256Hex(out), data: out }], fix.label, (p) => context.progress(p.done, p.total), context.signal)
        }
        if (fix.kind === 'rename-card') {
          if (!SAFE_NAME.test(fix.from) || !SAFE_NAME.test(fix.to)) return { status: 'failed' as const, reason: 'other' as const }
          // applyRename won't take a move whose target differs only in capitals, so the move goes through a
          // temporary name: two records, one action. If the second fails, the first is undone at once.
          const tmp = `${fix.from}.rk3326-tmp`
          if (!SAFE_NAME.test(tmp) || (await lstat(`${base}/${tmp}`).catch(() => null))) return { status: 'failed' as const, reason: 'other' as const }
          const info = await lstat(`${base}/${fix.from}`).catch(() => null)
          if (!info || !info.isFile()) return { status: 'failed' as const, reason: 'other' as const }
          const first = await applyRename(
            context.drive,
            { label: where.label, title: `${fix.label} (step 1 of 2)`, moves: [{ from: `${PSX_FOLDER}/${fix.from}`, to: `${PSX_FOLDER}/${tmp}`, expectSize: info.size, expectMtimeMs: info.mtimeMs }], edits: [] },
            (p) => context.progress(p.done, p.total)
          )
          if (first.status !== 'done') return first
          const moved = await lstat(`${base}/${tmp}`).catch(() => null)
          if (!moved || !moved.isFile()) return { status: 'failed' as const, reason: 'other' as const }
          const second = await applyRename(
            context.drive,
            { label: where.label, title: `${fix.label} (step 2 of 2)`, moves: [{ from: `${PSX_FOLDER}/${tmp}`, to: `${PSX_FOLDER}/${fix.to}`, expectSize: moved.size, expectMtimeMs: moved.mtimeMs }], edits: [] },
            (p) => context.progress(p.done, p.total)
          )
          if (second.status !== 'done') {
            const undone = await undoChange(context.drive, first.changeId)
            // The way back failed too: the card is left under the temporary name, and the page says so.
            if (undone.status !== 'done') stuck = halfRenamedText(tmp, fix.from)
          }
          return second
        }
        if (fix.kind === 'put-back') {
          // Back to the real name, only when that name is free. The leftover must still be a valid card.
          if (!SAFE_NAME.test(fix.from) || !SAFE_NAME.test(fix.to)) return { status: 'failed' as const, reason: 'other' as const }
          const info = await lstat(`${base}/${fix.from}`).catch(() => null)
          if (!info || !info.isFile()) return { status: 'failed' as const, reason: 'other' as const }
          const bytes = await readFile(`${base}/${fix.from}`)
          if (!inspectCard(bytes).readable) return { status: 'failed' as const, reason: 'other' as const }
          if (await lstat(`${base}/${fix.to}`).catch(() => null)) return { status: 'failed' as const, reason: 'other' as const }
          return applyRename(
            context.drive,
            { label: where.label, title: fix.label, moves: [{ from: `${PSX_FOLDER}/${fix.from}`, to: `${PSX_FOLDER}/${fix.to}`, expectSize: info.size, expectMtimeMs: info.mtimeMs }], edits: [] },
            (p) => context.progress(p.done, p.total)
          )
        }
        if (fix.kind === 'move-psp') {
          if (!SAFE_NAME.test(fix.file)) return { status: 'failed' as const, reason: 'other' as const }
          const info = await lstat(`${base}/${fix.file}`).catch(() => null)
          if (!info || !info.isFile()) return { status: 'failed' as const, reason: 'other' as const }
          return applyRename(
            context.drive,
            { label: where.label, title: fix.label, moves: [{ from: `${PSX_FOLDER}/${fix.file}`, to: `psp/${fix.file}`, expectSize: info.size, expectMtimeMs: info.mtimeMs }], edits: [] },
            (p) => context.progress(p.done, p.total)
          )
        }
        // cue-names: only the FILE names change; the rest of the sheet stays byte for byte.
        const info = await lstat(`${base}/${fix.cue}`).catch(() => null)
        if (!info || !info.isFile()) return { status: 'failed' as const, reason: 'other' as const }
        const before = await readFile(`${base}/${fix.cue}`)
        const next = rewriteSheetNames(before, fix.names)
        return applyRename(
          context.drive,
          { label: where.label, title: fix.label, moves: [], edits: [{ path: `${PSX_FOLDER}/${fix.cue}`, next, expectSha: sha256Hex(before) }] },
          (p) => context.progress(p.done, p.total)
        )
      })
      await context.record({ action: 'repair', title: fix.label, items: [{ name: String(key) }], result: outcome.status === 'done' ? 'done' : 'failed', reason: fix.label })
      if (outcome.status === 'done') return { status: 'done', files: outcome.files }
      // Said as a sentence the page can show, never only "failed".
      if (stuck !== null) return { status: 'failed', reason: `${stuck} Use Put it back below.` }
      if (fix.kind === 'rename-card') return { status: 'failed', reason: 'The memory card was not renamed. Nothing was changed.' }
      if (fix.kind === 'put-back') return { status: 'failed', reason: `The memory card was not put back to ${fix.to}. Nothing was changed.` }
      return { status: 'failed', reason: outcome.status === 'failed' ? outcome.reason : 'other' }
    }
  }
}
