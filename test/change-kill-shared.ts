/*
 * Shared by change-kill.test.ts and change-kill-harness.ts. Plain data only, no side effects.
 * Each kind of change touches the files listed in TOUCHED[kind]. FIXTURE holds the card's files before every round.
 */
export const EDIT = { path: 'gba/notes.txt', old: 'old notes\n', new: 'new notes, a little longer than before\n' }
export const ADD = { path: 'gba/added.txt', text: 'added note, a new file\n' }
export const UNPACK = { path: 'gba/unpacked.bin', text: 'unpacked bytes, a new file' }

export const FIXTURE: Record<string, string> = {
  'gba/Alpha (USA).zip': 'alpha rom',
  'gba/Alpha (USA).srm': 'alpha save',
  'gba/Beta (USA).zip': 'beta rom',
  'gba/Gamma (Europe).gba': 'gamma rom',
  [EDIT.path]: EDIT.old
}

export const KINDS = ['archive', 'files', 'edit', 'add', 'unpack'] as const
export type ChangeKind = (typeof KINDS)[number]

/** Files each kind may move, rewrite or create. */
export const TOUCHED: Record<ChangeKind, string[]> = {
  archive: ['gba/Alpha (USA).zip', 'gba/Alpha (USA).srm'],
  files: ['gba/Beta (USA).zip', 'gba/Gamma (Europe).gba'],
  edit: [EDIT.path],
  add: [ADD.path],
  unpack: [UNPACK.path]
}

/** The bytes a file holds after the change, for the kinds that write new content. */
export const NEW_BYTES: Partial<Record<ChangeKind, Record<string, string>>> = {
  edit: { [EDIT.path]: EDIT.new },
  add: { [ADD.path]: ADD.text },
  unpack: { [UNPACK.path]: UNPACK.text }
}
