import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cardScreenSize } from '../src/core/card-screen'
import { cstring, encodeDtb, type DtbItem } from '../src/core/sample'

const word = (n: number) => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}
const prop = (name: string, value: Buffer): DtbItem => ({ prop: name, value })

/** A start-up file with a screen whose timings give the given size. Without a size there are no timings. */
function dtb(width?: number, height?: number): Buffer {
  const items: DtbItem[] = [prop('model', cstring('Test Handheld')), prop('compatible', cstring('rockchip,rk3326'))]
  if (width !== undefined && height !== undefined) {
    items.push({
      node: 'dsi@ff450000',
      items: [{ node: 'panel@0', items: [{ node: 'display-timings/60Hz', items: [prop('hactive', word(width)), prop('vactive', word(height))] }] }]
    })
  }
  return encodeDtb({ node: '', items })
}

let folder: string
beforeEach(() => {
  folder = mkdtempSync(`${tmpdir()}/card-screen-`)
})
afterEach(() => {
  rmSync(folder, { recursive: true, force: true })
})

function boot(ini: string, files: Record<string, Buffer>): string {
  writeFileSync(`${folder}/boot.ini`, ini)
  for (const [name, bytes] of Object.entries(files)) writeFileSync(`${folder}/${name}`, bytes)
  return folder
}

describe("the card's screen size", () => {
  it('reads the size from the start-up file that boot.ini uses', async () => {
    const path = boot('load mmc 1:1 ${dtb_loadaddr} rk3326-r36s.dtb\n', { 'rk3326-r36s.dtb': dtb(640, 480) })
    expect(await cardScreenSize(path)).toEqual({ width: 640, height: 480 })
  })

  it("can't tell: the file in use has no size", async () => {
    const path = boot('load mmc 1:1 ${dtb_loadaddr} rk3326-r36s.dtb\n', { 'rk3326-r36s.dtb': dtb() })
    expect(await cardScreenSize(path)).toBeNull()
  })

  it("damaged: a file in use that isn't a start-up file gives no size", async () => {
    const path = boot('load mmc 1:1 ${dtb_loadaddr} rk3326-r36s.dtb\n', { 'rk3326-r36s.dtb': Buffer.from('not a device tree at all') })
    expect(await cardScreenSize(path)).toBeNull()
  })

  it('ignores a spare file that boot.ini does not use', async () => {
    const path = boot('load mmc 1:1 ${dtb_loadaddr} rk3326-r36s.dtb\n', {
      'rk3326-r36s.dtb': dtb(),
      'spare.dtb': dtb(1280, 720)
    })
    expect(await cardScreenSize(path)).toBeNull()
  })

  it("can't tell when the boot folder can't be read", async () => {
    expect(await cardScreenSize(`${folder}/missing`)).toBeNull()
  })
})
