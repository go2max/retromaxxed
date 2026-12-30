/**
 * The packaged app's self-check, used by the package workflow. Start the app with RK3326_SELF_CHECK=1 and it runs the
 * checks below instead of showing its window for use. It writes a report to rk3326-self-check.json in the temp folder,
 * prints the same report, and quits: exit code 0 when every check passes, 1 when one fails.
 *
 * It never opens a drive. The sample card is a new folder in the temp folder. The helper is started with no job,
 * which it refuses before it reads anything, in a new empty folder that must still be empty afterwards.
 */
import { app, BrowserWindow } from 'electron'
import { spawn } from 'node:child_process'
import { access, constants, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { defaultSevenZipPath } from '../core/os-image'
import { isSafePath } from '../core/flash/job'
import { privilegedLaunch } from '../core/flash/platform'
import { makeSampleCard } from '../core/sample'
import { scanCard } from '../core/scan'

export const REPORT_FILE = 'rk3326-self-check.json'

interface Check {
  name: string
  ok: boolean
  detail: string
}

/** Called once the app is ready. Returns true when the self-check took over, so the normal window is not opened. */
export function runSelfCheckIfRequested(): boolean {
  if (process.env['RK3326_SELF_CHECK'] !== '1') return false
  void runSelfCheck().then((code) => app.exit(code))
  return true
}

async function runSelfCheck(): Promise<number> {
  const checks: Check[] = []
  const check = async (name: string, run: () => Promise<string>) => {
    try {
      checks.push({ name, ok: true, detail: await run() })
    } catch (error) {
      checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) })
    }
  }

  // The window stays open until the app exits. Closing it would make the app quit on its own (see index.ts), before
  // the report is written.
  await check('window loads', async () => {
    const window = new BrowserWindow({
      show: false,
      width: 1080,
      height: 760,
      webPreferences: {
        preload: join(import.meta.dirname, '../preload/index.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })
    await window.loadFile(join(import.meta.dirname, '../renderer/index.html'))
    for (let i = 0; i < 100; i++) {
      const drawn = (await window.webContents.executeJavaScript('document.getElementById("root")?.childElementCount ?? 0')) as number
      if (drawn > 0) return 'the first screen is drawn'
      await delay(150)
    }
    throw new Error('the first screen was not drawn within 15 seconds')
  })

  await check('sample card opens', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'rk3326-self-check-'))
    try {
      const report = await scanCard(await makeSampleCard(folder), true)
      if (report.partitions.length === 0) throw new Error('no partitions were found on the sample card')
      return `${report.partitions.length} partitions found on the sample card`
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })

  await check('7-Zip runs', async () => {
    const path = defaultSevenZipPath()
    if (process.platform !== 'win32') await access(path, constants.X_OK)
    const result = await runFile(path, [], {}, tmpdir())
    const line = /7-Zip[^\r\n]*/.exec(result.stdout + result.stderr)?.[0]
    if (!line) throw new Error(`no version line was printed (exit code ${result.code})`)
    return line.trim()
  })

  await check('helper starts in Node mode and refuses with no job', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'rk3326-self-check-helper-'))
    try {
      const result = await runFile(process.execPath, [join(import.meta.dirname, 'helper.js')], { ELECTRON_RUN_AS_NODE: '1' }, folder)
      if (result.code !== 2) throw new Error(`exit code ${result.code}, expected 2`)
      if ((await readdir(folder)).length !== 0) throw new Error('the helper wrote files')
      return 'exit code 2, nothing written'
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })

  await check('writer paths are accepted', async () => {
    const job = join(tmpdir(), 'rk3326-self-check', 'job.json')
    const helper = join(import.meta.dirname, 'helper.js')
    if (!isSafePath(process.execPath, process.platform)) throw new Error(`the program path is refused: ${process.execPath}`)
    if (!privilegedLaunch(process.platform, { execPath: process.execPath, helperPath: helper, jobPath: job })) {
      throw new Error('the administrator launch is refused for these paths')
    }
    return `program folder ${dirname(process.execPath)}`
  })

  const ok = checks.every((c) => c.ok)
  const report = { ok, platform: process.platform, arch: process.arch, version: app.getVersion(), execPath: process.execPath, checks }
  const text = JSON.stringify(report, null, 2)
  await writeFile(join(tmpdir(), REPORT_FILE), text + '\n').catch((error) => console.error('self-check: the report file could not be written', error))
  process.stdout.write(text + '\n')
  return ok ? 0 : 1
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function runFile(file: string, args: string[], env: Record<string, string>, cwd: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, env: { ...process.env, ...env }, windowsHide: true })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('timed out after 20 seconds'))
    }, 20_000)
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
  })
}
