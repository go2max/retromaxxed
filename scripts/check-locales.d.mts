export const ROOT: string
export const PAGES: { id: string; name: string; nameKey?: string; prefixes: string[]; files: string[] }[]
export const MOVED_FILES: string[]
export const DOC_START: string
export const DOC_END: string
export function movedText(root: string, entry: string): string
export function readSources(dir?: string): string
export function runCheck(root?: string): { problems: string[] }
export function writeDoc(table: string[], root?: string): void
