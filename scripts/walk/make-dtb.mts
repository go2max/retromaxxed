// Makes one made-up device-tree file (not a real board's) for the hardware-compare press.
// Usage: node --experimental-strip-types scripts/walk/make-dtb.mts <out file> <model name> <compatible name>
import { writeFileSync } from 'node:fs'
import { makeDtb, SAMPLE_PANEL_INIT } from '../../src/core/sample.ts'
const [out, model, compat] = process.argv.slice(2)
writeFileSync(out, makeDtb(model, [compat, 'rockchip,rk3326'], { panelInit: SAMPLE_PANEL_INIT }))
