/**
 * Which pages are translated, read from data/locales/pages.json (the one list). A page counts as translated when it has
 * a name key and the files that hold its moved words. The Settings "Language" part says so, in the language in use.
 */
import pages from '../../data/locales/pages.json'
import { intlLocale, type LanguageId } from './i18n'

export type PageEntry = { id: string; name: string; nameKey?: string; prefixes: string[]; files: string[]; note?: string }

export const PAGES: PageEntry[] = pages as PageEntry[]

/** A page is translated when it has moved words and a name key. */
export function isTranslatedPage(page: PageEntry): boolean {
  return page.files.length > 0 && typeof page.nameKey === 'string'
}

/** The sentence for the Language part: the translated pages (by name, in the language in use), and whether others are left. */
export function progressWords(
  lang: LanguageId,
  t: (key: string, values?: Record<string, string | number>) => string
): { done: string | null; leftEnglish: boolean } {
  const names = PAGES.filter(isTranslatedPage).map((p) => t(p.nameKey!))
  const list = new Intl.ListFormat(intlLocale(lang), { style: 'long', type: 'conjunction' }).format(names)
  return {
    done: names.length > 0 ? list : null,
    leftEnglish: PAGES.some((p) => !isTranslatedPage(p))
  }
}
