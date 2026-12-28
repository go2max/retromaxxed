import { app } from 'electron'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { findBootPartition, scanBoot } from '../../core/scan'
import { cardKey, isStockChoice, readChoices, stockReasons, withChoice, type StockChoice } from '../../core/stock-card'
import type { MainTool } from '../../core/tool-types'

/*
 * The stock-card banner on the Overview tab. Not a Tools tab entry: the window reads it with runTool.
 * It only reads the card (the start-up files) and writes one small file on this computer. It never changes the card.
 * The window sends a choice only. The card is looked up here, and the key comes from its sizes, never from the window.
 */

function choicesPath(): string {
  return join(app.getPath('userData'), 'stock-card-choices.json')
}

async function loadChoices(): Promise<Record<string, StockChoice>> {
  try {
    return readChoices(await readFile(choicesPath(), 'utf8'))
  } catch {
    // No file yet, or it can't be read: no choices. The banner then asks again, which is the safe side.
    return {}
  }
}

async function saveChoices(store: Record<string, StockChoice>): Promise<void> {
  // Written to a new file first, then renamed, so a failure never leaves half a file behind.
  const target = choicesPath()
  await writeFile(`${target}.tmp`, JSON.stringify(store, null, 2), 'utf8')
  await rename(`${target}.tmp`, target)
}

export const tool: MainTool = {
  id: 'stock-card',
  actions: {
    async status(context) {
      const key = cardKey(context.drive)
      if (!key) return { show: false, reasons: [], choice: null }

      // Start-up files are read once here. If they can't be read, the signatures that need them can't match.
      const boot = await findBootPartition(context.drive)
      let dtbs = null
      if (boot?.mountPath) {
        dtbs = await scanBoot(boot.mountPath).then(
          (r) => r.dtbs,
          () => null
        )
      }
      const reasons = stockReasons(context.drive, dtbs)
      const choice = (await loadChoices())[key] ?? null
      const hidden = choice === 'not-mine' || choice === 'dismissed'
      return { show: reasons.length > 0 && !hidden, reasons, choice }
    },

    async set(context, args) {
      const choice = (args as { choice?: unknown } | null)?.choice
      if (!isStockChoice(choice)) throw new Error('Unknown choice')
      const key = cardKey(context.drive)
      if (!key) throw new Error('Card not known')
      await saveChoices(withChoice(await loadChoices(), key, choice))
      return { choice }
    }
  }
}
