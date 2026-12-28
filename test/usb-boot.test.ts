import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  BLOCK_BEGIN,
  BLOCK_END,
  REQUEST_FILE,
  addCableBlock,
  removeCableBlock,
} from '../src/core/usb-boot'

// Real boot.ini texts. Sources and licences are in test/fixtures/usb-boot/README.md.
function fixture(name: string): string {
  const path = fileURLToPath(new URL(`./fixtures/usb-boot/${name}`, import.meta.url))
  return readFileSync(path, 'latin1')
}

const DARKOSRE = fixture('darkosre-boot.ini')
const FAUL696 = fixture('r36s-clone-faul696-boot.ini')
const FIXTURES = { darkosre: DARKOSRE, faul696: FAUL696 }

function expectAdded(input: string) {
  const r = addCableBlock(input)
  if (!r.ok) throw new Error(`expected add to work: ${r.reason}`)
  return r.text
}

describe('usb boot.ini block: add then remove gives back the same bytes', () => {
  for (const [name, text] of Object.entries(FIXTURES)) {
    it(`round trip for ${name}`, () => {
      const added = expectAdded(text)
      expect(added).not.toBe(text)
      const removed = removeCableBlock(added)
      expect(removed.ok).toBe(true)
      expect(removed.text).toBe(text)
      expect(Buffer.from(removed.text, 'latin1').equals(Buffer.from(text, 'latin1'))).toBe(true)
    })
  }

  it('puts the block after the header line and before the first setenv', () => {
    const added = expectAdded(DARKOSRE)
    const lines = added.split('\n')
    expect(lines[0]).toBe('odroidgoa-uboot-config')
    expect(lines[1]).toBe(BLOCK_BEGIN)
    expect(lines).toContain(BLOCK_END)
    expect(lines.indexOf(BLOCK_END)).toBeLessThan(lines.findIndex((l) => l.startsWith('setenv bootargs')))
  })

  it('the block asks for the request file on the start-up partition and runs ums only then', () => {
    const added = expectAdded(DARKOSRE)
    const block = added.slice(added.indexOf(BLOCK_BEGIN), added.indexOf(BLOCK_END) + BLOCK_END.length)
    expect(block).toContain(`if fatsize mmc 1:1 ${REQUEST_FILE}; then`)
    expect(block).toContain('ums 0 mmc 1')
    expect(block.indexOf('if fatsize')).toBeLessThan(block.indexOf('ums 0 mmc 1'))
    expect(block.indexOf('ums 0 mmc 1')).toBeLessThan(block.lastIndexOf('fi'))
  })

  it('CRLF file: block uses CRLF and removal gives back the same bytes', () => {
    const crlf = DARKOSRE.replace(/\n/g, '\r\n')
    const added = expectAdded(crlf)
    expect(added.split('\n').every((l, i, all) => i === all.length - 1 || l.endsWith('\r'))).toBe(true)
    const removed = removeCableBlock(added)
    expect(removed.ok).toBe(true)
    expect(removed.text).toBe(crlf)
  })

  it('file with no final line break: round trip keeps it without one', () => {
    const noEnd = DARKOSRE.replace(/\n+$/, '')
    expect(noEnd.endsWith('\n')).toBe(false)
    const added = expectAdded(noEnd)
    const removed = removeCableBlock(added)
    expect(removed.ok).toBe(true)
    expect(removed.text).toBe(noEnd)
    expect(removed.text.endsWith('\n')).toBe(false)
  })
})

describe('usb boot.ini block: adding twice and removing when absent', () => {
  it('adding twice is refused and the text is returned unchanged', () => {
    const added = expectAdded(DARKOSRE)
    const again = addCableBlock(added)
    expect(again.ok).toBe(false)
    expect(again.text).toBe(added)
  })

  it('removing when there is no block is refused and unchanged', () => {
    const r = removeCableBlock(DARKOSRE)
    expect(r.ok).toBe(false)
    expect(r.text).toBe(DARKOSRE)
  })

  it('a block whose lines were edited is not removed', () => {
    const added = expectAdded(DARKOSRE)
    const edited = added.replace('ums 0 mmc 1', 'ums 0 mmc 0')
    const r = removeCableBlock(edited)
    expect(r.ok).toBe(false)
    expect(r.text).toBe(edited)
  })

  it('a begin marker with no end marker is refused', () => {
    const added = expectAdded(DARKOSRE)
    const broken = added.replace(`${BLOCK_END}\n`, '')
    const r = removeCableBlock(broken)
    expect(r.ok).toBe(false)
    expect(r.text).toBe(broken)
  })
})

describe('usb boot.ini block: unknown files are refused and unchanged', () => {
  it('an empty file', () => {
    const r = addCableBlock('')
    expect(r.ok).toBe(false)
    expect(r.text).toBe('')
  })

  it('a text file with other content', () => {
    const text = 'hello\nworld\n'
    const r = addCableBlock(text)
    expect(r.ok).toBe(false)
    expect(r.text).toBe(text)
  })

  it('the right header but no kernel load line', () => {
    const text = 'odroidgoa-uboot-config\n\nsetenv bootargs "quiet"\nbooti\n'
    const r = addCableBlock(text)
    expect(r.ok).toBe(false)
    expect(r.text).toBe(text)
  })

  it('a different header with the known load lines', () => {
    const text = DARKOSRE.replace('odroidgoa-uboot-config', 'some-other-config')
    const r = addCableBlock(text)
    expect(r.ok).toBe(false)
    expect(r.text).toBe(text)
  })

  it('a file with one line and no line break', () => {
    const r = addCableBlock('odroidgoa-uboot-config')
    expect(r.ok).toBe(false)
    expect(r.text).toBe('odroidgoa-uboot-config')
  })

  it('a file with mixed line endings', () => {
    const text = DARKOSRE.replace('\n', '\r\n')
    const r = addCableBlock(text)
    expect(r.ok).toBe(false)
    expect(r.text).toBe(text)
  })

  it('a file with stray carriage returns', () => {
    const text = DARKOSRE.replace('setenv', 'set\renv')
    const r = addCableBlock(text)
    expect(r.ok).toBe(false)
    expect(r.text).toBe(text)
  })

  it('removing from an unknown file with no block is refused', () => {
    const text = 'hello\n'
    const r = removeCableBlock(text)
    expect(r.ok).toBe(false)
    expect(r.text).toBe(text)
  })
})
