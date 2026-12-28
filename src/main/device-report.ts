/** Opens the report form for the window. The window sends field texts only: the address is built here, from a fixed base. */
import { FORM_FIELDS, formUrl, MAX_FIELD_TEXT, MAX_FORM_URL, type FormField } from '../core/device-report'

export type OpenDeviceFormResult = { status: 'opened' } | { status: 'refused' } | { status: 'failed' }

/**
 * Checks what the window sent, builds the link and hands it to `opener`. Unknown keys, non-text values, texts over
 * the limit, or a link over the limit are refused. Nothing else is opened.
 */
export async function openDeviceForm(input: unknown, opener: (url: string) => Promise<void>): Promise<OpenDeviceFormResult> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { status: 'refused' }
  const fields: Partial<Record<FormField, string>> = {}
  for (const [key, value] of Object.entries(input)) {
    if (!(FORM_FIELDS as readonly string[]).includes(key)) return { status: 'refused' }
    if (typeof value !== 'string' || value.length > MAX_FIELD_TEXT) return { status: 'refused' }
    fields[key as FormField] = value
  }
  const url = formUrl(fields)
  if (url.length > MAX_FORM_URL) return { status: 'refused' }
  try {
    await opener(url)
    return { status: 'opened' }
  } catch {
    return { status: 'failed' }
  }
}
