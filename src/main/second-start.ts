/**
 * What the first copy of the app does when a second start asks it to come forward. Pure: the window's state is passed
 * in, and the caller does the work. A window that is hidden, minimised, or gone (macOS keeps the app running after its
 * window is closed) must come back, otherwise the second start quits with nothing shown.
 */
export interface WindowState {
  destroyed: boolean
  minimized: boolean
  visible: boolean
}

export type SecondStartStep = 'create-window' | 'restore' | 'show' | 'focus' | 'steal-focus'

/** The steps, in order. An empty list means nothing to do (the app isn't ready yet, so the window is made later). */
export function secondStartSteps(windows: WindowState[], platform: NodeJS.Platform, ready: boolean): SecondStartStep[] {
  if (!ready) return []
  const live = windows.filter((w) => !w.destroyed)
  if (live.length === 0) return ['create-window']
  const w = live[0]!
  const steps: SecondStartStep[] = []
  if (w.minimized) steps.push('restore')
  if (!w.visible) steps.push('show')
  steps.push('focus')
  if (platform === 'darwin') steps.push('steal-focus')
  return steps
}
