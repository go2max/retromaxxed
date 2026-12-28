export interface Commit {
  sha: string
  parents: string[]
  subject: string
  body: string
  files: string[]
}

export const ALLOWED_TYPES: string[]

export function parseSubject(subject: string): {
  type: string
  scope: string
  breaking: boolean
  text: string
  pr: string | null
} | null

export function checkTitle(title: string | undefined): { ok: boolean; message: string }

export function parseLog(text: string): Commit[]

export function classify(commit: Commit): 'card' | 'breaking' | 'device' | 'features' | 'fixes' | 'other'

export function buildNotes(options: {
  tag: string
  commits: Commit[]
  repoUrl: string
  compareUrl?: string
}): string
