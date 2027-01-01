/** Types for scripts/build-guide.mjs, used by test/guide-links.test.ts. */

export interface GuidePage {
  name: string
  source: string
  slug?: string
  title?: string
}

export interface Problem {
  file: string
  line: number
  message: string
}

export interface ParsedLink {
  label: string
  href: string
  line: number
}

export interface ParsedHeading {
  level: number
  text: string
  id: string
  line: number
}

export interface ParsedPage {
  blocks: unknown[]
  headings: ParsedHeading[]
  links: ParsedLink[]
  problems: { line: number; message: string }[]
  title: string
  lines: string[]
}

export interface SearchEntry {
  slug: string
  title: string
  headings: string[]
  text: string
}

export interface SearchHit {
  slug: string
  title: string
  score: number
}

export const GUIDE_DIR: string
export const CHECKED_TEXT: string
export const NOT_TESTED_TEXT: string
export const ALLOWED_EXTERNAL: string[]

export function headingId(text: string): string
export function inline(text: string): string
export function plain(text: string): string
export function parsePage(source: string): ParsedPage
export function collectProblems(pages: GuidePage[]): Problem[]
export function searchPages(entries: SearchEntry[], query: string): SearchHit[]
export function pageHtml(page: GuidePage & { slug: string }, pages: { slug: string; title: string }[]): string
export function describe(parsed: ParsedPage): string
export function searchScript(): string
export interface SiteOptions {
  showCommunity?: boolean
}
export const COMMUNITY_GUIDE: string
export function communityShown(listFile?: string): boolean
export function helpMarkdown(helpDir?: string, options?: SiteOptions): string
export function buildSite(outDir: string, guideDir?: string, options?: SiteOptions): number
