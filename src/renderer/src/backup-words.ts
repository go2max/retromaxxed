/** The words shown when a backup did not finish. Plain text, so the wording can be tested without the screen. */
import type { BackupOutcome } from '../../core/types'

export type BackupFailureReason = Extract<BackupOutcome, { status: 'failed' }>['reason']

export const BACKUP_FAILURES: Record<BackupFailureReason, string> = {
  'card-removed': 'The card was unplugged, so no backup was saved. Plug it back in and try again.',
  'disk-full': 'This computer ran out of space, so no backup was saved.',
  'unsafe-folder': 'The backup folder is on the card itself, so nothing was saved. A backup needs to be on your computer.',
  'only-damaged-settings':
    'The only thing on this card to back up was a damaged settings backup, which was left out. Nothing was saved. Make a new settings backup on the handheld.',
  'place-missing':
    "The backup folder isn't there, so nothing was saved and nothing was put in another folder. Plug the disk in or let the synced folder come back, then look again, or use the old place for now.",
  'place-unusable': "The backup folder can't be used right now, so nothing was saved. Check where backups are kept above.",
  other: "Something went wrong and no backup was saved. Your card wasn't changed."
}
