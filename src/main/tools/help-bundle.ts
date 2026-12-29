import { randomBytes } from 'node:crypto'
import { app } from 'electron'
import { arch, release, type } from 'node:os'
import { bundleZip, gatherBundle, osText, parseSaveRequest, type BundleFile } from '../../core/help-bundle'
import { writeExportFile, isOnCard } from '../../core/library-export'
import { lastCheckOutput } from '../../core/card-repair'
import { checkDrive } from '../../core/safety'
import { crashNotesForBundle } from '../crash-guard'
import type { MainTool, ToolAction } from '../../core/tool-types'

/*
 * The window may only name ids of files this process made. The files' text is kept here, from the last preview,
 * so the zip holds exactly the text the person read, and nothing the window sent.
 */
interface Pending {
  token: string
  files: Map<string, BundleFile>
}
/** The last bundle preview per card. The token is checked against the same card's preview. */
const pending = new Map<string, Pending>()

/** Reads the card and lists the files the bundle would hold, with their exact text. Writes nothing. */
const preview: ToolAction = async (context) => {
  if (!checkDrive(context.drive).ok) return { status: 'failed' }
  const gathered = await gatherBundle(context.drive, {
    appVersion: app.getVersion(),
    computer: osText(type(), `${release()} ${arch()}`),
    now: new Date(),
    checkOutput: await lastCheckOutput(context.drive, context.vault),
    crashNotes: await crashNotesForBundle()
  })
  if (context.signal.aborted) return { status: 'cancelled' }
  const token = randomBytes(16).toString('hex')
  pending.set(context.drive.id, { token, files: new Map(gathered.files.map((f) => [f.id, f])) })
  return {
    status: 'ok',
    token,
    files: gathered.files.map((f) => ({ id: f.id, label: f.label, text: f.text })),
    notes: gathered.notes
  }
}

/** Saves the ticked files as one zip, chosen by the person. Nothing on the card changes. */
const save: ToolAction = async (context, args) => {
  const request = parseSaveRequest(args)
  const held = pending.get(context.drive.id)
  if (!request || !held || request.token !== held.token) return { status: 'failed', reason: 'stale' }
  if (!checkDrive(context.drive).ok) return { status: 'failed', reason: 'other' }
  const chosen: BundleFile[] = []
  for (const id of request.include) {
    const file = held.files.get(id)
    if (!file) return { status: 'failed', reason: 'invalid' }
    chosen.push(file)
  }
  if (chosen.length === 0) return { status: 'nothing' }

  const target = await context.askSave('help-bundle.zip', ['zip'])
  if (!target) return { status: 'cancelled' }
  if (isOnCard(target, context.drive)) return { status: 'failed', reason: 'on-card' }
  if (context.signal.aborted) return { status: 'cancelled' }
  const bytes = await bundleZip(chosen, new Date())
  try {
    await writeExportFile(target, bytes)
  } catch {
    return { status: 'failed', reason: 'write' }
  }
  return { status: 'saved', files: chosen.length }
}

export const tool: MainTool = {
  id: 'help-bundle',
  actions: { preview, save }
}
