/**
 * Which section an arrow, Home or End key moves to, or null when the key does nothing here.
 * Kept apart from Tabs.tsx so a test can check it without drawing anything.
 */
export function nextTabIndex(key: string, index: number, length: number, vertical: boolean): number | null {
  if (length <= 0) return null
  const back = vertical ? 'ArrowUp' : 'ArrowLeft'
  const forward = vertical ? 'ArrowDown' : 'ArrowRight'
  switch (key) {
    case forward:
      return (index + 1) % length
    case back:
      return (index - 1 + length) % length
    // Left and Right also move in the sidebar list, as many people expect them to.
    case 'ArrowRight':
      return (index + 1) % length
    case 'ArrowLeft':
      return (index - 1 + length) % length
    case 'Home':
      return 0
    case 'End':
      return length - 1
    default:
      return null
  }
}
