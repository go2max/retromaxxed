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

// Sample boot.ini texts written for these tests. See test/fixtures/usb-boot/README.md.
function fixture(name: string): string {
  const path = fileURLToPath(new URL(`./fixtures/usb-boot/${name}`, import.meta.url))
  return readFileSync(path, 'latin1')
}

const SAMPLE_A = fixture('sample-a-boot.ini')
const SAMPLE_B = fixture('sample-b-boot.ini')
const FIXTURES = { sampleA: SAMPLE_A, sampleB: SAMPLE_B }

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
    const added = expectAdded(SAMPLE_A)
    const lines = added.split('\n')
    expect(lines[0]).toBe('odroidgoa-uboot-config')
    expect(lines[1]).toBe(BLOCK_BEGIN)
    expect(lines).toContain(BLOCK_END)
    expect(lines.indexOf(BLOCK_END)).toBeLessThan(lines.findIndex((l) => l.startsWith('setenv bootargs')))
  })

  it('the block reads the one-byte request file and runs ums only inside the conditions', () => {
    const added = expectAdded(SAMPLE_A)
    const block = added.slice(added.indexOf(BLOCK_BEGIN), added.indexOf(BLOCK_END) + BLOCK_END.length)
    expect(block).toContain(`if fatload mmc 1:1 0x02000000 ${REQUEST_FILE} 1; then`)
    expect(block.indexOf('if fatload')).toBeLessThan(block.indexOf('ums 0 mmc 1'))
  })

  it('CRLF file: block uses CRLF and removal gives back the same bytes', () => {
    const crlf = SAMPLE_A.replace(/\n/g, '\r\n')
    const added = expectAdded(crlf)
    expect(added.split('\n').every((l, i, all) => i === all.length - 1 || l.endsWith('\r'))).toBe(true)
    const removed = removeCableBlock(added)
    expect(removed.ok).toBe(true)
    expect(removed.text).toBe(crlf)
  })

  it('file with no final line break: round trip keeps it without one', () => {
    const noEnd = SAMPLE_A.replace(/\n+$/, '')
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
    const added = expectAdded(SAMPLE_A)
    const again = addCableBlock(added)
    expect(again.ok).toBe(false)
    expect(again.text).toBe(added)
  })

  it('removing when there is no block is refused and unchanged', () => {
    const r = removeCableBlock(SAMPLE_A)
    expect(r.ok).toBe(false)
    expect(r.text).toBe(SAMPLE_A)
  })

  it('a block whose lines were edited is not removed', () => {
    const added = expectAdded(SAMPLE_A)
    const edited = added.replace('ums 0 mmc 1', 'ums 0 mmc 0')
    const r = removeCableBlock(edited)
    expect(r.ok).toBe(false)
    expect(r.text).toBe(edited)
  })

  it('a begin marker with no end marker is refused', () => {
    const added = expectAdded(SAMPLE_A)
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
    const text = SAMPLE_A.replace('odroidgoa-uboot-config', 'some-other-config')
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
    const text = SAMPLE_A.replace('\n', '\r\n')
    const r = addCableBlock(text)
    expect(r.ok).toBe(false)
    expect(r.text).toBe(text)
  })

  it('a file with stray carriage returns', () => {
    const text = SAMPLE_A.replace('setenv', 'set\renv')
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

describe('usb boot.ini block: order and safety of the request', () => {
  const added = expectAdded(SAMPLE_A)
  const block = added.slice(added.indexOf(BLOCK_BEGIN), added.indexOf(BLOCK_END) + BLOCK_END.length)
  const lines = block.split('\n')

  it('the request is read and checked before anything else', () => {
    expect(lines[3]).toBe(`if fatload mmc 1:1 0x02000000 ${REQUEST_FILE} 1; then`)
    expect(lines[4]).toBe('if itest.b *0x02000000 == 0x31; then')
  })

  it('the request is written back to 0 before ums runs', () => {
    const write = lines.indexOf('mw.b 0x02000000 0x30 1')
    const fatwrite = lines.findIndex((l) => l.startsWith('if fatwrite mmc 1:1 0x02000000'))
    const ums = lines.indexOf('ums 0 mmc 1')
    expect(write).toBeGreaterThan(-1)
    expect(write).toBeLessThan(fatwrite)
    expect(fatwrite).toBeLessThan(ums)
  })

  it('ums sits inside the write-succeeded condition', () => {
    const fatwrite = lines.findIndex((l) => l.startsWith('if fatwrite'))
    const ums = lines.indexOf('ums 0 mmc 1')
    expect(lines[fatwrite + 1]).toBe('ums 0 mmc 1')
    expect(lines[ums + 1]).toBe('fi')
  })

  it('the block uses no shell or U-Boot variables', () => {
    expect(block).not.toMatch(/\$\{?[A-Za-z_]/)
    expect(block).not.toMatch(/\$\{/)
  })

  it('the block ends with three fi lines for three ifs', () => {
    const ifs = lines.filter((l) => l.startsWith('if ')).length
    const fis = lines.filter((l) => l === 'fi').length
    expect(ifs).toBe(3)
    expect(fis).toBe(3)
  })
})
