import { describe, expect, it } from 'vitest'
import {
  COPY_PROTECTION_REFUSAL,
  MAX_PATCH_BYTES,
  MAX_PATCH_PIECES,
  applyPatchPieces,
  checkRecipeForSave,
  compareReads,
  readRecipe,
  recipeFileText,
  sha256Hex,
  type FixRecipe,
  type RecipeContext
} from '../src/core/fix-recipe'

/* Made-up game bytes only. */

const CTX: RecipeContext = {
  console: 'gba',
  emulatorChoices: [
    { emulator: 'mGBA', core: null },
    { emulator: 'gpSP', core: 'gpsp' }
  ],
  systems: ['Game Boy Advance']
}

const GAME = Buffer.from('ABCDEFGHIJ', 'latin1')
const FILE = { size: GAME.length, sha256: sha256Hex(GAME) }

function base(change: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: 'rk3326-fix-recipe',
    version: 1,
    console: 'gba',
    title: 'Made Up Game',
    system: 'Game Boy Advance',
    file: FILE,
    brokeAt: 'stage 2',
    why: 'patch',
    emulatorVersion: 'mGBA 0.10',
    change,
    confirmed: true,
    ...extra
  }
}

function patchChange(pieces: { offset: number; hex: string }[], afterGame = applyAll(pieces)): Record<string, unknown> {
  return { type: 'patch', afterSha256: sha256Hex(afterGame), pieces }
}

function applyAll(pieces: { offset: number; hex: string }[]): Buffer {
  const out = Buffer.from(GAME)
  for (const p of pieces) Buffer.from(p.hex, 'hex').copy(out, p.offset)
  return out
}

function text(obj: unknown): string {
  return JSON.stringify(obj)
}

function refusal(obj: Record<string, unknown>): string {
  const r = readRecipe(text(obj), CTX)
  if (r.ok) throw new Error('expected a refusal')
  return r.reason
}

describe('reading a recipe: the good case', () => {
  it('accepts an emulator change from the app list', () => {
    const r = readRecipe(text(base({ type: 'emulator', emulator: 'gpSP', core: 'gpsp' }, { why: 'wrong-emulator' })), CTX)
    expect(r.ok).toBe(true)
  })

  it('accepts a patch that changes bytes at the very start and the very end of the file', () => {
    const pieces = [
      { offset: 0, hex: '5a' },
      { offset: GAME.length - 2, hex: '0102' }
    ]
    const r = readRecipe(text(base(patchChange(pieces))), CTX)
    expect(r.ok).toBe(true)
  })

  it('accepts exactly 4096 changed bytes and 256 pieces', () => {
    const pieces4096 = [{ offset: 0, hex: '00'.repeat(MAX_PATCH_BYTES) }]
    const big = Buffer.alloc(MAX_PATCH_BYTES + 10, 0x41)
    const file = { size: big.length, sha256: sha256Hex(big) }
    const ok = readRecipe(text({ ...base(patchChange(pieces4096, Buffer.concat([Buffer.alloc(MAX_PATCH_BYTES), big.subarray(MAX_PATCH_BYTES)]))), file }), CTX)
    expect(ok.ok).toBe(true)

    const many = Array.from({ length: MAX_PATCH_PIECES }, (_, i) => ({ offset: i * 2, hex: '01' }))
    const wide = Buffer.alloc(MAX_PATCH_PIECES * 2, 0)
    const manyFile = { size: wide.length, sha256: sha256Hex(wide) }
    expect(readRecipe(text(base(patchChange(many, wide), { file: manyFile })), CTX).ok).toBe(true)
  })
})

describe('reading a recipe: refusals', () => {
  it('refuses a file that is not JSON', () => {
    expect(readRecipe('not json', CTX)).toEqual({ ok: false, reason: 'This file is not a fix recipe.' })
  })

  it('refuses a wrong format name', () => {
    expect(refusal(base({ type: 'emulator', emulator: 'mGBA', core: null }, { format: 'other' }))).toMatch(/not a fix recipe/)
  })

  it('refuses a newer version with a plain reason', () => {
    expect(refusal(base({ type: 'emulator', emulator: 'mGBA', core: null }, { version: 2 }))).toMatch(/newer version/)
  })

  it('refuses an unknown top-level part', () => {
    expect(refusal(base({ type: 'emulator', emulator: 'mGBA', core: null }, { command: 'rm -rf' }))).toMatch(/part the app does not know/)
  })

  it('refuses a recipe for another console', () => {
    expect(refusal(base({ type: 'emulator', emulator: 'mGBA', core: null }, { console: 'snes' }))).toMatch(/different console/)
  })

  it('refuses an emulator not on the app list, and a wrong core', () => {
    expect(refusal(base({ type: 'emulator', emulator: 'Evil', core: null }))).toMatch(/not one the app knows/)
    expect(refusal(base({ type: 'emulator', emulator: 'gpSP', core: 'other' }))).toMatch(/not one the app knows/)
  })

  it('refuses an emulator part with a command or path in it', () => {
    expect(refusal(base({ type: 'emulator', emulator: 'mGBA', core: null, command: 'x' }))).toMatch(/extra part/)
  })

  it('refuses every setting, since none is on the known list', () => {
    expect(refusal(base({ type: 'setting', key: 'video_scale', value: '2' }, { why: 'setting' }))).toMatch(/not one the app knows/)
  })

  it('refuses an unknown change type', () => {
    expect(refusal(base({ type: 'run', command: 'x' }))).toMatch(/does not know how/)
  })

  it('refuses a free-text field with a link, a path or a separator', () => {
    expect(refusal(base({ type: 'emulator', emulator: 'mGBA', core: null }, { title: 'see https://example.com' }))).toMatch(/title/)
    expect(refusal(base({ type: 'emulator', emulator: 'mGBA', core: null }, { brokeAt: 'see www.example.com' }))).toMatch(/where it broke/)
    expect(refusal(base({ type: 'emulator', emulator: 'mGBA', core: null }, { emulatorVersion: 'http://x' }))).toMatch(/emulator version/)
    expect(refusal(base({ type: 'emulator', emulator: 'mGBA', core: null }, { title: 'bad\u202eorder' }))).toMatch(/title/)
  })

  it('refuses a wrong type for a number and a checksum', () => {
    expect(refusal(base({ type: 'emulator', emulator: 'mGBA', core: null }, { file: { size: '10', sha256: FILE.sha256 } }))).toMatch(/size/)
    expect(refusal(base({ type: 'emulator', emulator: 'mGBA', core: null }, { file: { size: 10, sha256: 'ABC' } }))).toMatch(/checksum/)
  })

  it('refuses a system not on the app list, and accepts "other"', () => {
    expect(refusal(base({ type: 'emulator', emulator: 'mGBA', core: null }, { system: 'Made Up Box' }))).toMatch(/system is not one/)
    expect(readRecipe(text(base({ type: 'emulator', emulator: 'mGBA', core: null }, { system: 'other' })), CTX).ok).toBe(true)
  })

  it('refuses a reason not on the list', () => {
    expect(refusal(base({ type: 'emulator', emulator: 'mGBA', core: null }, { why: 'magic' }))).toMatch(/not one from the list/)
  })

  it('refuses the copy-protection reason with the clean-cartridge answer', () => {
    expect(refusal(base({ type: 'emulator', emulator: 'mGBA', core: null }, { why: 'copy-protection' }))).toBe(COPY_PROTECTION_REFUSAL)
    expect(COPY_PROTECTION_REFUSAL).toMatch(/clean copy of your own cartridge/)
  })

  it('refuses a file bigger than the recipe limit', () => {
    expect(readRecipe('x'.repeat(64 * 1024 + 1), CTX)).toEqual({ ok: false, reason: 'This file is too large to be a fix.' })
  })
})

describe('patch checks', () => {
  it('refuses 4097 changed bytes', () => {
    const pieces = [{ offset: 0, hex: '00'.repeat(MAX_PATCH_BYTES + 1) }]
    const big = Buffer.alloc(MAX_PATCH_BYTES + 1)
    const r = readRecipe(text(base(patchChange(pieces, big), { file: { size: big.length, sha256: sha256Hex(big) } })), CTX)
    expect(r).toEqual({ ok: false, reason: `The patch changes more than ${MAX_PATCH_BYTES} bytes, so it is refused.` })
  })

  it('refuses 257 pieces', () => {
    const pieces = Array.from({ length: MAX_PATCH_PIECES + 1 }, (_, i) => ({ offset: i, hex: '01' }))
    const big = Buffer.alloc(300)
    expect(refusal(base(patchChange(pieces, big), { file: { size: 300, sha256: sha256Hex(big) } }))).toMatch(/more than 256 pieces/)
  })

  it('refuses a piece that goes past the end of the file', () => {
    expect(refusal(base(patchChange([{ offset: GAME.length - 1, hex: '0102' }], GAME)))).toMatch(/past the end/)
  })

  it('refuses overlapping pieces', () => {
    expect(refusal(base(patchChange([{ offset: 2, hex: '0102' }, { offset: 3, hex: '03' }], GAME)))).toMatch(/overlap/)
  })

  it('refuses an empty patch and a bad hex value', () => {
    expect(refusal(base({ type: 'patch', afterSha256: FILE.sha256, pieces: [] }))).toMatch(/changes nothing/)
    expect(refusal(base({ type: 'patch', afterSha256: FILE.sha256, pieces: [{ offset: 0, hex: 'zz' }] }))).toMatch(/hex/)
  })

  it('refuses a patch with no valid result checksum', () => {
    expect(refusal(base({ type: 'patch', afterSha256: 'nope', pieces: [{ offset: 0, hex: '01' }] }))).toMatch(/result checksum/)
  })

  it('applies a good patch and checks the result checksum', () => {
    const pieces = [{ offset: 1, hex: '5858' }]
    const change = { afterSha256: sha256Hex(applyAll(pieces)), pieces }
    const r = applyPatchPieces(GAME, FILE, change)
    expect(r.ok && r.value.toString('latin1')).toBe('AXXDEFGHIJ')
  })

  it('refuses a patch whose result checksum is wrong, and returns no bytes', () => {
    const change = { afterSha256: 'a'.repeat(64), pieces: [{ offset: 1, hex: '5858' }] }
    expect(applyPatchPieces(GAME, FILE, change)).toEqual({ ok: false, reason: 'The patched copy does not have the checksum this fix expects, so it was not saved.' })
  })

  it('refuses a game file whose checksum or size differs from the recipe', () => {
    const other = Buffer.from('ABCDEFGHIX', 'latin1')
    const change = { afterSha256: sha256Hex(applyAll([{ offset: 1, hex: '58' }])), pieces: [{ offset: 1, hex: '58' }] }
    expect(applyPatchPieces(other, FILE, change).ok).toBe(false)
    expect(applyPatchPieces(Buffer.from('ABC'), FILE, change).ok).toBe(false)
  })
})

describe('saving and reading back', () => {
  const recipe: FixRecipe = {
    format: 'rk3326-fix-recipe',
    version: 1,
    console: 'gba',
    title: 'Made Up Game',
    system: 'Game Boy Advance',
    file: FILE,
    brokeAt: 'stage 2',
    why: 'patch',
    emulatorVersion: 'mGBA 0.10',
    change: { type: 'patch', afterSha256: sha256Hex(applyAll([{ offset: 1, hex: '58' }])), pieces: [{ offset: 1, hex: '58' }] },
    confirmed: true
  }

  it('writes the same recipe that reads back, with no file name or path in it', () => {
    const out = checkRecipeForSave(recipe, CTX)
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.value).toBe(recipeFileText(recipe))
    expect(out.value).not.toMatch(/[\\/]|\.gba|serial|\d{4}-\d{2}-\d{2}/)
    expect(readRecipe(out.value, CTX).ok).toBe(true)
  })

  it('refuses to save a copy-protection recipe', () => {
    expect(checkRecipeForSave({ ...recipe, why: 'copy-protection' }, CTX)).toEqual({ ok: false, reason: COPY_PROTECTION_REFUSAL })
  })

  it('refuses to save a fix that did not get past the spot', () => {
    expect(checkRecipeForSave({ ...recipe, confirmed: false }, CTX).ok).toBe(false)
  })
})

describe('comparing two reads', () => {
  it('says a file that reads differently the second time differs', () => {
    expect(compareReads({ size: 10, sha256: 'a' }, { size: 10, sha256: 'a' })).toBe('same')
    expect(compareReads({ size: 10, sha256: 'a' }, { size: 10, sha256: 'b' })).toBe('differs')
    expect(compareReads({ size: 10, sha256: 'a' }, { size: 11, sha256: 'a' })).toBe('differs')
  })
})
