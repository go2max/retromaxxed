// Walk of the screen picture and the live view (issue #358), in the running app, through the window only.
// Prints one line per step: "pass <step>" or "FAIL <step>: <what was seen>". Exits 1 if any step fails.
//
// What is real here: the app (built from this worktree), its window, its pairing and card code, the SSH link, and the
// reader's request loop and permission check (scripts/walk/fake-handheld.py loads handheld/screen-reader.py).
// What is stood in for: the handheld's sshd is a local sshd on a private loopback address (192.168.77.1, which the
// app requires) on a random port, with the port given in the card's ssh answer, as a real handheld would report it.
// The app always logs in as user "ark", so the script creates that user if it is missing and removes it at the end.
// The handheld's "Let the computer see this screen" is run from its own screen file (handheld/screens/48-let-computer-see.sh)
// under dash. The file dialogs are answered through app.evaluate (the only thing faked besides the sample card).
//
// Needs: a display (xvfb-run -a node scripts/walk/live-view.mjs), root (sshd, the ark user, the loopback alias),
// /usr/sbin/sshd, ssh-keygen, busybox (for the loopback alias), dash, python3.
import { _electron as electron } from 'playwright-core'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const WT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const S = '/tmp/claude-0/s/511726110536/scratchpad/'
const Z = join(S, 'z', `lv${Date.now() % 1000000}`)
const UD = join(Z, 'ud')
const HOME = join(Z, 'home')
const XDG = join(Z, 'xdg')
const TMP = join(Z, 'tmp')
const SSHD_DIR = join(Z, 'sshd')
// The handheld's side runs as user ark, which cannot read under /tmp/claude-0: its files live in one folder under /run/sshd.
const RUN = `/run/sshd/lv${Date.now() % 1000000}`
const FS = join(RUN, 'fs')
const PERM = join(FS, 'dev', 'shm', 'rk3326-studio-screen-allow')
const SCREEN_SH = join(WT, 'handheld', 'screens', '48-let-computer-see.sh')
const FAKE = join(RUN, 'fake-handheld.py')
const READER_RUN = join(RUN, 'screen-reader.py')
const ADDRESS = '192.168.77.1'
const OUT = join(S, 'work', 'i358-live')

const results = []
let madeArk = false
const step = (name, ok, detail = '') => {
  results.push(ok)
  console.log(ok ? `pass ${name}` : `FAIL ${name}: ${detail}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', ...opts })

// ---- The handheld's side: its permission screen, run from its own file under dash. ----
function handheld(fn) {
  const r = run('/bin/dash', ['-c', 'screen_entry(){ :; }; FS="$1"; SCREEN_ALLOW_FILE="$2"; . "$3"; "$4"', 'x', FS, PERM, SCREEN_SH, fn])
  if (r.status !== 0) throw new Error(`handheld ${fn} failed: ${r.stderr}`)
}

// ---- Set-up: keys, the ark user, the loopback address, sshd, the saved pairing, the handheld's answer. ----
function setUp() {
  for (const d of [Z, HOME, XDG, TMP, SSHD_DIR, OUT]) mkdirSync(d, { recursive: true })
  mkdirSync(join(FS, 'dev', 'shm'), { recursive: true })
  mkdirSync(RUN, { recursive: true })
  chmodSync('/run/sshd', 0o755)
  chmodSync(RUN, 0o755)
  chmodSync(join(FS, 'dev', 'shm'), 0o777)
  // Copies of the reader and the fake: the real reader file, as it is in this worktree.
  writeFileSync(READER_RUN, readFileSync(join(WT, 'handheld', 'screen-reader.py')))
  writeFileSync(FAKE, readFileSync(join(WT, 'scripts', 'walk', 'fake-handheld.py')))
  chmodSync(READER_RUN, 0o644)
  chmodSync(FAKE, 0o644)
  madeArk = run('id', ['ark']).status !== 0
  if (madeArk) {
    // An empty password field: sshd refuses a locked account even for keys. Password logins are off below.
    const r = run('useradd', ['-M', '-s', '/bin/sh', '-p', '', 'ark'])
    if (r.status !== 0) throw new Error(`could not create user ark: ${r.stderr}`)
  }
  run('busybox', ['ip', 'addr', 'add', `${ADDRESS}/32`, 'dev', 'lo']) // already there is fine
  const hostKey = join(SSHD_DIR, 'host_ed25519')
  const clientKey = join(SSHD_DIR, 'client_ed25519')
  for (const f of [hostKey, clientKey]) run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', f])
  const port = 20000 + Math.floor(Math.random() * 20000)
  const forced = join(RUN, 'forced.sh')
  writeFileSync(forced, `#!/bin/sh\nexec python3 -I "${FAKE}" "${READER_RUN}" "${PERM}"\n`)
  chmodSync(forced, 0o755)
  writeFileSync(join(RUN, 'authorized_keys'), readFileSync(`${clientKey}.pub`))
  chmodSync(join(RUN, 'authorized_keys'), 0o644)
  const conf = join(SSHD_DIR, 'sshd_config')
  writeFileSync(conf, [
    `Port ${port}`, `ListenAddress ${ADDRESS}`, `HostKey ${hostKey}`, `PidFile ${join(SSHD_DIR, 'sshd.pid')}`,
    `AuthorizedKeysFile ${join(RUN, 'authorized_keys')}`, 'StrictModes no', 'PubkeyAuthentication yes',
    'PasswordAuthentication no', 'KbdInteractiveAuthentication no', 'UsePAM no', 'AllowUsers ark',
    `ForceCommand /bin/sh ${forced}`, 'LogLevel ERROR', ''
  ].join('\n'))
  // The app's saved pairing: the handheld's key in known_hosts, and this computer's key, in the app's own folder.
  // The app's data folder: XDG_CONFIG_HOME/RetroMaxxed on this system (it does not take --user-data-dir here).
  const sshAccess = join(XDG, 'RetroMaxxed', 'ssh-access')
  mkdirSync(sshAccess, { recursive: true })
  const hostPub = readFileSync(`${hostKey}.pub`, 'utf8').trim().split(/\s+/)[1]
  writeFileSync(join(sshAccess, 'known_hosts'), `[${ADDRESS}]:${port} ssh-ed25519 ${hostPub}\n`)
  writeFileSync(join(sshAccess, 'id_ed25519'), readFileSync(clientKey), { mode: 0o600 })
  return { port, conf }
}

function startSshd(conf) {
  const child = spawn('/usr/sbin/sshd', ['-D', '-e', '-f', conf], { stdio: 'ignore', detached: true })
  child.unref()
  return child
}

function killHandheld() {
  run('pkill', ['-9', '-f', 'fake-handheld.py'])
  run('pkill', ['-9', '-f', `sshd.*${SSHD_DIR}`])
}

function fakeCount() {
  const r = run('pgrep', ['-f', 'fake-handheld.py'])
  return r.stdout.trim() === '' ? 0 : r.stdout.trim().split('\n').length
}

// The sample card's folder is created by the app under TMPDIR. The handheld's answer goes where the app reads it.
function writeAnswer(port) {
  const sample = readdirSync(TMP).find((n) => n.startsWith('rk3326-studio-sample-'))
  if (!sample) throw new Error('the sample card folder was not found')
  const answer = `format=1\nstate=on\naddress=${ADDRESS}\nport=${port}\nfingerprint=SHA256:${'A'.repeat(43)}\nday=2027-01-05\n`
  const targets = [join(TMP, sample, 'rk3326-studio')]
  for (const top of readdirSync(join(TMP, sample))) {
    const p = join(TMP, sample, top)
    if (statSync(p).isDirectory()) targets.push(join(p, 'rk3326-studio'))
  }
  for (const t of targets) {
    if (!existsSync(join(t, '..'))) continue
    mkdirSync(t, { recursive: true })
    writeFileSync(join(t, 'ssh-answer.txt'), answer)
  }
  return targets
}

async function main() {
  const built = run('npx', ['electron-vite', 'build'], { cwd: WT })
  if (built.status !== 0) throw new Error(`build failed: ${built.stderr}`)
  let { port, conf } = setUp()
  let sshd = startSshd(conf)
  await sleep(800)

  const app = await electron.launch({
    args: ['--no-sandbox', `--user-data-dir=${UD}`, '.'],
    cwd: WT,
    env: { ...process.env, HOME, XDG_CONFIG_HOME: XDG, TMPDIR: TMP }
  })
  console.log('app data folder:', await app.evaluate(({ app: a }) => a.getPath('userData')))
  const page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  await page.setViewportSize({ width: 1080, height: 900 })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  let savePath = join(OUT, 'saved-picture.png')
  await app.evaluate(({ dialog }) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: globalThis.__savePath })
  })
  const savePathFor = async (p) => app.evaluate((_e, path) => { globalThis.__savePath = path }, p)

  try {
    await page.waitForTimeout(1500)
    const doIt = page.getByRole('button', { name: /Do it for me/ })
    if ((await doIt.count()) > 0) await doIt.first().click()
    await page.getByRole('button', { name: 'Try a sample card' }).click()
    await page.getByRole('tab', { name: 'Overview' }).waitFor()
    await page.waitForTimeout(600)
    const targets = writeAnswer(port)
    await page.getByRole('tab', { name: 'Tools', exact: true }).click()
    await page.getByRole('button', { name: /Saves and games over Wi-Fi/ }).first().click()
    await page.getByRole('button', { name: 'Screen picture', exact: true }).click()
    await page.getByRole('heading', { name: 'Picture of the handheld’s screen' }).waitFor()
    step('open the screen picture part', true)

    const live = page.getByRole('region', { name: 'Live view' })
    // 1. Without permission: the window says what to press, and the way back is written there.
    await page.getByRole('button', { name: 'Take a picture of the handheld’s screen' }).click()
    const refusal = page.getByRole('alert')
    await refusal.waitFor()
    const refusalText = await refusal.innerText()
    step('no permission: says what to press on the handheld', /Let the computer see this screen/.test(refusalText) && /start again here/.test(refusalText), refusalText)
    step('no permission: no picture is drawn', (await page.locator('img.wifi-screen-picture').count()) === 0)

    // 2. With permission (pressed on the handheld): one picture.
    handheld('screen_allow_start')
    await page.getByRole('button', { name: 'Take a picture of the handheld’s screen' }).click()
    await page.getByRole('img', { name: 'Picture of the handheld’s screen' }).waitFor()
    step('permission given: one picture arrives', true)

    // 3. Live view for 10 seconds: rate shown, picture changes.
    await live.getByRole('button', { name: 'Start', exact: true }).click()
    const first = await live.getByRole('img', { name: 'Live picture of the handheld’s screen' }).getAttribute('src')
    await sleep(4000)
    const later = await live.getByRole('img', { name: 'Live picture of the handheld’s screen' }).getAttribute('src')
    await sleep(6000)
    const status = await live.getByRole('status').filter({ hasText: 'pictures a second' }).innerText()
    step('live view: picture changes', first !== later)
    step('live view: rate shown and at most 5 a second', /About ([0-9.]+) pictures a second/.test(status) && Number(/About ([0-9.]+) pictures/.exec(status)[1]) <= 5.1, status)
    step('live view: games may run slower is written on the page', /Games may run slower/.test(status) || (await live.getByText('Games may run slower while this is on').count()) > 0)

    // 4. Save the picture shown.
    await savePathFor(savePath)
    await live.getByRole('button', { name: 'Save the picture shown' }).click()
    await sleep(800)
    const bytes = existsSync(savePath) ? readFileSync(savePath) : Buffer.alloc(0)
    step('save the picture shown writes a PNG', bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', `no PNG at ${savePath}`)

    // 5. Stop, then start again.
    await live.getByRole('button', { name: 'Stop', exact: true }).click()
    await live.getByRole('button', { name: 'Start', exact: true }).waitFor()
    step('stop: the view is off and says so', (await live.getByText('Live view stopped').count()) > 0)
    await live.getByRole('button', { name: 'Start', exact: true }).click()
    await live.getByRole('img', { name: 'Live picture of the handheld’s screen' }).waitFor()
    step('start again: pictures come again', true)

    // 6. Permission taken back on the handheld in the middle.
    handheld('screen_allow_stop')
    await live.getByRole('button', { name: 'Start', exact: true }).waitFor({ timeout: 6000 })
    const back = await page.getByRole('alert').innerText()
    step('permission taken back: view stops with what to press', /Let the computer see this screen/.test(back), back)

    // 7. The connection cut in the middle (the sshd and the reader are killed).
    handheld('screen_allow_start')
    await live.getByRole('button', { name: 'Start', exact: true }).click()
    await live.getByRole('img', { name: 'Live picture of the handheld’s screen' }).waitFor()
    killHandheld()
    await live.getByRole('button', { name: 'Start', exact: true }).waitFor({ timeout: 8000 })
    const cut = await page.getByRole('alert').innerText()
    step('connection cut: view stops and says the link dropped', /dropped/.test(cut), cut)
    sshd = startSshd(conf)
    await sleep(800)

    // 8. Leaving the page stops it; coming back shows it off.
    handheld('screen_allow_start')
    await live.getByRole('button', { name: 'Start', exact: true }).click()
    await live.getByRole('img', { name: 'Live picture of the handheld’s screen' }).waitFor()
    await page.getByRole('tab', { name: 'Games', exact: true }).click()
    let gone = false
    for (let i = 0; i < 30 && !gone; i += 1) {
      gone = fakeCount() === 0
      if (!gone) await sleep(100)
    }
    step('leaving the page: the handheld link is closed', gone, `${fakeCount()} link(s) still running`)
    await page.getByRole('tab', { name: 'Tools', exact: true }).click()
    await page.getByRole('button', { name: 'Screen picture', exact: true }).click().catch(() => {})
    await live.getByRole('button', { name: 'Start', exact: true }).waitFor()
    step('coming back: live view is off', true)

    // 9. Quit while it runs: no process is left behind.
    await live.getByRole('button', { name: 'Start', exact: true }).click()
    await live.getByRole('img', { name: 'Live picture of the handheld’s screen' }).waitFor()
    await page.screenshot({ path: join(OUT, 'live-view.png') })
    await app.close()
    let none = false
    for (let i = 0; i < 40 && !none; i += 1) {
      none = fakeCount() === 0
      if (!none) await sleep(100)
    }
    step('quit while running: no link process is left', none, `${fakeCount()} still running`)
    step('no error on the page', errors.length === 0, errors.join(' | '))
  } catch (error) {
    step('walk finished without an exception', false, String(error && error.message ? error.message : error))
    await app.close().catch(() => {})
  } finally {
    run('pkill', ['-f', `sshd.*${SSHD_DIR}`])
    if (sshd) sshd.kill()
    run('pkill', ['-9', '-f', 'fake-handheld.py'])
    run('busybox', ['ip', 'addr', 'del', `${ADDRESS}/32`, 'dev', 'lo'])
  }
}

try {
  await main()
} finally {
  // The ark user is removed only when this walk made it.
  if (madeArk) run('userdel', ['ark'])
  rmSync(RUN, { recursive: true, force: true })
  const failed = results.filter((ok) => !ok).length
  console.log(failed === 0 ? `all ${results.length} steps passed` : `${failed} of ${results.length} steps failed`)
  process.exitCode = failed === 0 ? 0 : 1
}
