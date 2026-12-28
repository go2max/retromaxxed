/** The black screen helper (issue #71). Read only: it looks at the card and says what it finds. See src/core/black-screen.ts. */
import { checkBlackScreen, RECENT_CHANGES, SYMPTOMS, type RecentChange, type Symptom } from '../../core/black-screen'
import { checkDrive } from '../../core/safety'
import type { MainTool } from '../../core/tool-types'

function choice<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : null
}

export const tool: MainTool = {
  id: 'black-screen',
  actions: {
    /**
     * args: { symptom, recent }, both chosen from fixed lists. Returns the diagnosis only: no computer paths.
     * Refusals come back as { refused } with a plain sentence, so the window never sees an error object.
     */
    async check(context, args) {
      const input = (args ?? {}) as Record<string, unknown>
      const symptom = choice<Symptom>(input.symptom, SYMPTOMS)
      const recent = choice<RecentChange>(input.recent, RECENT_CHANGES)
      if (!symptom || !recent) return { refused: 'Choose what you see and what changed, then check again.' }

      const safe = checkDrive(context.drive)
      if (!safe.ok) return { refused: safe.reason }

      const { diagnosis } = await checkBlackScreen(context.drive, context.vault, { symptom, recent })
      return { diagnosis }
    }
  }
}
