// A copy of node:fs/promises where every call waits RK3326_TEST_SLOW_MS (default 3) first, and counts each call.
// Counts are written to RK3326_TEST_CALL_LOG every half second, so a test can read them while the app runs.
import * as real from 'node:fs/promises'
import { writeFileSync } from 'node:fs'

const delay = Number(process.env.RK3326_TEST_SLOW_MS ?? 3)
const logFile = process.env.RK3326_TEST_CALL_LOG
export const counts = {}

const profile = process.env.RK3326_TEST_PROFILE === '1' ? {} : null
function callers() {
  // Keeps the line numbers of frames in the app's bundle, so a profile can be matched to an ipcMain handler.
  const lines = (new Error().stack ?? '').split('\n').filter((l) => l.includes('/out/main/index.js:'))
  return lines.slice(0, 12).map((l) => l.match(/index\.js:(\d+)/)?.[1]).join(',')
}
function wrap(name, fn) {
  return async (...args) => {
    counts[name] = (counts[name] ?? 0) + 1
    if (profile) { const k = name + ' @ ' + callers(); profile[k] = (profile[k] ?? 0) + 1; counts.__profile = profile }
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
    return fn(...args)
  }
}
if (logFile) {
  const timer = setInterval(() => {
    try {
      writeFileSync(logFile, JSON.stringify({ at: Date.now(), total: Object.entries(counts).filter(([k]) => k !== "__profile").reduce((a, [, b]) => a + b, 0), counts }))
    } catch {}
  }, 500)
  timer.unref()
}

export const constants = real.constants
export const access = wrap('access', real.access)
export const appendFile = wrap('appendFile', real.appendFile)
export const chmod = wrap('chmod', real.chmod)
export const copyFile = wrap('copyFile', real.copyFile)
export const link = wrap('link', real.link)
export const lstat = wrap('lstat', real.lstat)
export const mkdir = wrap('mkdir', real.mkdir)
export const mkdtemp = wrap('mkdtemp', real.mkdtemp)
export const open = wrap('open', real.open)
export const readFile = wrap('readFile', real.readFile)
export const readdir = wrap('readdir', real.readdir)
export const realpath = wrap('realpath', real.realpath)
export const rename = wrap('rename', real.rename)
export const rm = wrap('rm', real.rm)
export const rmdir = wrap('rmdir', real.rmdir)
export const stat = wrap('stat', real.stat)
export const statfs = wrap('statfs', real.statfs)
export const truncate = wrap('truncate', real.truncate)
export const unlink = wrap('unlink', real.unlink)
export const utimes = wrap('utimes', real.utimes)
export const writeFile = wrap('writeFile', real.writeFile)
export default { ...real }
