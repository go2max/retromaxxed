/**
 * The Wi-Fi network file: writes tools/wifikeyfile.txt on the card, so the handheld joins the network at its next start.
 * The window sends the name and password once, to write. Nothing here logs them, returns them, or keeps them.
 */
import type { MainTool, ToolAction } from '../../core/tool-types'
import { currentNetwork, type ComputerNetwork } from '../../core/computer-wifi'
import { checkWifiInput, WIFI_FILE, WIFI_TITLE, wifiFileState, wifiWriteProblem, writeWifiFile, type WifiFileState } from '../../core/wifi-file'

const MAX_INPUT = 200

/** Reads name and password from the window. Anything that is not text is refused, and nothing is echoed back. */
function inputFrom(args: unknown): { ssid: string; pass: string } | null {
  if (typeof args !== 'object' || args === null) return null
  const { ssid, pass } = args as { ssid?: unknown; pass?: unknown }
  if (typeof ssid !== 'string' || typeof pass !== 'string') return null
  if (ssid.length > MAX_INPUT || pass.length > MAX_INPUT) return null
  return { ssid, pass }
}

const status: ToolAction = async (context): Promise<WifiFileState> => wifiFileState(context.drive)

/** The name of the network this computer is on. Only the name. */
const network: ToolAction = async (): Promise<ComputerNetwork> => currentNetwork(process.platform)

/** Says what is wrong with the input and the card, before anything is written. Never repeats the password. */
const check: ToolAction = async (context, args) => {
  const input = inputFrom(args)
  if (input === null) return { problems: ['Type the network name and the password.'] }
  const problems = checkWifiInput(input)
  if (problems.length === 0) {
    const cardProblem = await wifiWriteProblem(context.drive)
    if (cardProblem) problems.push(cardProblem)
  }
  return { problems, file: WIFI_FILE }
}

const write: ToolAction = async (context, args) => {
  const input = inputFrom(args)
  if (input === null) return { status: 'refused', problems: ['Type the network name and the password.'] }
  const problems = checkWifiInput(input)
  if (problems.length > 0) return { status: 'refused', problems }
  const cardProblem = await wifiWriteProblem(context.drive)
  if (cardProblem) return { status: 'refused', problems: [cardProblem] }

  const outcome = await context.change(() => writeWifiFile(context.drive, input))
  const items = [{ name: WIFI_FILE, to: `tools/${WIFI_FILE}` }]
  if (outcome.status === 'done') {
    await context.record({ action: 'add', title: WIFI_TITLE, items, result: 'done' })
    return { status: 'done', file: WIFI_FILE }
  }
  // Failures are said in plain words only: the reason is a code from the change system, never the input.
  await context.record({ action: 'add', title: WIFI_TITLE, items, result: 'failed', reason: 'The file could not be written.' })
  return { status: 'failed', problems: ["The file couldn't be written. Nothing was kept. Check the card is still in, then try again."] }
}

export const tool: MainTool = {
  id: 'wifi-file',
  actions: { status, network, check, write }
}
