/**
 * "Set up my handheld": the one start that leads through the steps that already exist, in order. It only strings them
 * together. No rule lives here: each step keeps its own checks in its own place. Electron-free, so the tests can load it.
 *
 * Which card is erased is never chosen for the person: the start always lists every card and waits for a pick,
 * even when there is only one.
 */

export const SET_UP_STEPS = [
  { id: 'backup', title: 'Back up your card first' },
  { id: 'room', title: 'Check there is room' },
  { id: 'system', title: 'Choose a system' },
  { id: 'card', title: 'Tell the old card from the new one' },
  { id: 'games', title: 'Name the games card' },
  { id: 'model', title: 'Choose the handheld model' }
] as const

export type SetUpStart = { kind: 'no-cards' } | { kind: 'pick'; driveIds: string[] }

/** What the start shows for the cards plugged in now. It never picks one for the person. */
export function setUpStart(driveIds: readonly string[]): SetUpStart {
  const unique = [...new Set(driveIds.filter((id) => typeof id === 'string' && id.trim() !== ''))]
  return unique.length === 0 ? { kind: 'no-cards' } : { kind: 'pick', driveIds: unique }
}
