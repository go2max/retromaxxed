import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildApp, buildHelper } from '../src/core/handheld'

// The before unit (before EmulationStation) must have a time limit that covers its longest run, added up from the
// script itself. The waits for a games card that is not in yet are part of that run.
const linux = process.platform === 'linux'
const d = linux ? describe : describe.skip

function bootScript(): string {
  const bundle = buildHelper()
  const start = bundle.indexOf("PAYLOAD_BOOT=$(cat <<'RK3326_STUDIO_EOF_PAYLOAD_BOOT'\n")
  const end = bundle.indexOf('\nRK3326_STUDIO_EOF_PAYLOAD_BOOT\n', start)
  return bundle.slice(start + "PAYLOAD_BOOT=$(cat <<'RK3326_STUDIO_EOF_PAYLOAD_BOOT'\n".length, end).replace('@@ROMS_ROOT@@', '/roms') + '\n'
}

function unitText(name: string): string {
  const app = buildApp()
  const start = app.indexOf(`${name}() {`)
  return app.slice(start, app.indexOf('\n}\n', start))
}

function fnBody(script: string, name: string): string {
  const start = script.indexOf(`\n${name}() {`)
  if (start < 0) throw new Error(`no function ${name}`)
  return script.slice(start, script.indexOf('\n}\n', start) + 2)
}

d('the before unit fits its time limit', () => {
  it('has a limit of 90 s, and the limit covers the longest run added up from the script', () => {
    const script = bootScript()
    const limit = Number(/TimeoutStartSec=(\d+)/.exec(unitText('unit_before'))![1])
    expect(limit).toBe(90)

    // Every function the before stage can reach (each counted once). The undo of service and SSH entries (undo_entry and
    // what it calls) is left out: the before stage only restores theme, screensaver and RetroArch groups, which never
    // reach those branches (the undo mode of the script runs them).
    const defined = new Set([...script.matchAll(/\n([a-z_0-9]+)\(\) \{/g)].map((m) => m[1]))
    const reached = new Set<string>(['before_stage'])
    const queue = ['before_stage']
    const notOnStartPath = new Set(['undo_entry', 'ssh_after_undo', 'ssh_own_stop'])
    while (queue.length) {
      const body = fnBody(script, queue.pop()!)
      for (const word of body.match(/\b[a-z_0-9]+\b/g) ?? []) {
        if (defined.has(word) && !reached.has(word) && !notOnStartPath.has(word)) {
          reached.add(word)
          queue.push(word)
        }
      }
    }
    const bodies = [...reached].map((name) => fnBody(script, name))
    const sumOf = (re: RegExp) => bodies.reduce((t, b) => t + [...b.matchAll(re)].reduce((s, m) => s + Number(m[1]), 0), 0)
    const literalTimeouts = sumOf(/timeout (\d+) /g)
    const literalSleeps = sumOf(/sleep (\d+(?:\.\d+)?)/g)
    // Each games-card look is a mount check (its own time limit) and each call site may run one.
    const cardLookCalls = bodies.reduce((t, b) => t + [...b.matchAll(/other_games_root/g)].length, 0)
    const cardLookLimit = Number(/^MOUNT_CHECK_SECONDS=(\d+)/m.exec(script)?.[1] ?? 1)
    const variableLimits = Number(/^DUP_TIME_LIMIT=(\d+)/m.exec(script)![1]) + Number(/^LAST_PLAYED_TIME_LIMIT=(\d+)/m.exec(script)![1])
    // The two waits (duplicates and clear, each its own wait in this run) and their last look.
    const waitBudget = Number(/^CARD_WAIT_SECONDS=(\d+)/m.exec(script)![1])
    const waits = 2 * (waitBudget + cardLookLimit + 0.5)
    const total = literalTimeouts + literalSleeps + cardLookCalls * cardLookLimit + variableLimits + waits
    expect(total).toBeLessThanOrEqual(limit)
  })
})

d('a games card that hangs (fake mount check) does not hold up the start', () => {
  let base: string
  let fs: string
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'rk3326-unit-budget-'))
    fs = join(base, 'fs')
    mkdirSync(join(fs, 'roms/rk3326-studio'), { recursive: true })
    mkdirSync(join(fs, 'roms2/nes'), { recursive: true })
    mkdirSync(join(fs, 'etc'), { recursive: true })
    mkdirSync(join(fs, 'var/lib/rk3326-studio'), { recursive: true })
    writeFileSync(join(fs, 'etc/fstab'), '/dev/mmcblk1p1 /roms2 exfat defaults 0 0\n')
    writeFileSync(join(fs, 'roms/rk3326-studio/duplicates-request.txt'), '')
    const bin = join(base, 'hang-mount')
    writeFileSync(bin, '#!/bin/bash\nsleep 100\n')
    chmodSync(bin, 0o755)
    mkdirSync(join(fs, 'usr/local/bin'), { recursive: true })
    writeFileSync(join(fs, 'usr/local/bin/rk3326-studio-boot'), bootScript())
    chmodSync(join(fs, 'usr/local/bin/rk3326-studio-boot'), 0o755)
  })
  afterEach(() => {
    rmSync(base, { recursive: true, force: true })
  })

  it('the before stage ends within the card wait plus one mount check, not 16 looks of a hung check', () => {
    const started = Date.now()
    const run = spawnSync('bash', [join(fs, 'usr/local/bin/rk3326-studio-boot'), 'before'], {
      env: {
        ...process.env,
        RK3326_STUDIO_TEST_ROOT: fs,
        RK3326_STUDIO_TEST_MOUNTPOINT: join(base, 'hang-mount')
      },
      encoding: 'utf8',
      timeout: 90000
    })
    const took = (Date.now() - started) / 1000
    expect(run.status).toBe(0)
    expect(took).toBeLessThan(12)
  }, 100000)
})

d('the stage stop markers', () => {
  it('are honoured only with a test root, and sit after each step of both start stages', () => {
    const script = bootScript()
    const stopBody = fnBody(script, 'stage_stop')
    expect(stopBody).toContain('RK3326_STUDIO_TEST_ROOT')
    expect(stopBody).toContain('RK3326_STUDIO_TEST_STOP')
    const before = [...fnBody(script, 'before_stage').matchAll(/stage_stop before:/g)].length
    const after = [...fnBody(script, 'after_stage').matchAll(/stage_stop after:/g)].length
    expect(before).toBeGreaterThanOrEqual(18)
    expect(after).toBeGreaterThanOrEqual(5)
  })
})
