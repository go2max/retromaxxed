export function formatSize(bytes: number | null): string {
  if (bytes === null) return 'Unknown size'
  if (bytes < 1000) return `${bytes} B`
  const units = ['kB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = -1
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000
    unit++
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}

/** "1 file" or "3 files". */
export function fileCount(count: number): string {
  return count === 1 ? '1 file' : `${count.toLocaleString()} files`
}
