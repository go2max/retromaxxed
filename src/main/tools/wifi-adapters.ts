/** The Wi-Fi adapter check. It reads only its own bundled data file: no card, no computer paths. */
import type { MainTool } from '../../core/tool-types'
import { lookupAdapters } from '../../core/wifi-adapters'

export const tool: MainTool = {
  id: 'wifi-adapters',
  actions: {
    async lookup(_context, args) {
      // The window sends only { query: string }. Anything else counts as nothing typed.
      const query = typeof args === 'object' && args !== null && 'query' in args ? (args as { query: unknown }).query : undefined
      return lookupAdapters(query)
    }
  }
}
