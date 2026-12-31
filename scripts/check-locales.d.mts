export const ROOT: string
export const MOVED_FILES: string[]
export function movedText(root: string, entry: string): string
export function readSources(dir?: string): string
export function runCheck(root?: string): { problems: string[] }
