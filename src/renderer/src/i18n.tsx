import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import { DEFAULT_LANGUAGE, type LanguageId } from '../../core/i18n'
import { setActiveLanguage, t as translate, activeLanguage } from '../../core/locales'

type LanguageValue = {
  /** The language in use. English until the person chooses one in Settings. */
  lang: LanguageId
  /** The words for a key, in the language in use. */
  t: typeof translate
  /** Saves the choice and switches to it. Rejects, and changes nothing, when the save fails. */
  choose: (next: LanguageId) => Promise<void>
}

const Context = createContext<LanguageValue | null>(null)

/** The preload read the saved choice and every language's words before the page was drawn. */
export function LanguageProvider({ children }: { children: ReactNode }) {
  const initial = window.studio.language.initial
  const [lang, setLang] = useState<LanguageId>(() => {
    const start = initial.language ?? DEFAULT_LANGUAGE
    setActiveLanguage(start, initial.bundles)
    document.documentElement.lang = start
    return start
  })

  const choose = useCallback(
    async (next: LanguageId) => {
      const saved = await window.studio.language.set(next)
      setActiveLanguage(saved, initial.bundles)
      document.documentElement.lang = saved
      setLang(saved)
    },
    [initial.bundles]
  )

  const value = useMemo<LanguageValue>(() => ({ lang, t: translate, choose }), [lang, choose])
  return <Context.Provider value={value}>{children}</Context.Provider>
}

/** The words in the language in use. A component that uses it again draws when the language changes. */
export function useLanguage(): LanguageValue {
  const value = useContext(Context)
  if (value === null) {
    // Outside the provider (a test, or a stray render): English, from the shipped files.
    return { lang: activeLanguage(), t: translate, choose: async () => undefined }
  }
  return value
}

/** The language the computer is set to, when it is one we have and it is not English (for the suggestion). */
export function suggestedLanguage(): LanguageId | null {
  return window.studio.language.initial.suggestion
}
