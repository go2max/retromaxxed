/** Types for scripts/site-home.mjs, used by test/site-home.test.ts. */
export const SITE_URL: string
export const HOME_DESCRIPTION: string
export const SEARCH_TITLES: Record<string, string>
export const HOME_STYLE: string
export function fileOf(slug: string): string
export function feedbackUrl(slug: string): string
export function headTags(title: string, description: string, address: string): string
export function homeHtml(): string
export const VISITS_ID: string
export const FAVICON: string
export function visitTags(): string
export function privacyHtml(): string
export function notFoundHtml(): string
