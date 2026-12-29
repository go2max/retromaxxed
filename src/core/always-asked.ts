/**
 * Actions the app never answers in advance: no suggestion is shown or filled in, in either way ("Do it for me" or
 * "Let me decide"). The person types or ticks them every time. Rules are in docs/maintainers/filling-in.md ("Always asked").
 */
export const ALWAYS_ASKED_KINDS = ['erase', 'delete', 'replace', 'add-software', 'send', 'password'] as const
export type AlwaysAskedKind = (typeof ALWAYS_ASKED_KINDS)[number]

/**
 * The runtime side: a fill function passes its suggestion through here for the kind of action it is for. For an
 * always-asked kind the suggestion is always dropped, so it can never reach a field.
 */
export function suggestionFor<T>(kind: AlwaysAskedKind | 'other', suggestion: T | null): T | null {
  if ((ALWAYS_ASKED_KINDS as readonly string[]).includes(kind)) return null
  return suggestion
}
