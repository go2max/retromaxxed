export const LANGUAGE_CODES: string[]
export const ALLOWED_NAMES: string[]
export function parseLocaleText(text: string): { ok: true; data: Record<string, unknown> } | { ok: false; problem: string }
export function placeholdersOf(text: string): string[]
export function keyIsUsed(key: string, source: string): boolean
export function checkLocales(input: {
  texts: Record<string, string | undefined>
  englishOnlyText: string
  sourceText: string
  movedFiles?: Record<string, string>
  ratio?: number
  slack?: number
}): { problems: string[] }
export function pageReport(pages: { id: string; name: string; nameKey?: string; prefixes: string[]; files: string[] }[], texts: Record<string, string | undefined>): string[]
