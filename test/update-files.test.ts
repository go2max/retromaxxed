import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
// The checker is a plain script; the release workflow runs the same functions.
// @ts-expect-error plain .mjs script without types
import { checkUpdateFiles, readManifest } from '../scripts/check-update-files.mjs'

const sha512 = (bytes: Buffer) => createHash('sha512').update(bytes).digest('base64')
const v = '1.2.3'
const names = {
  exe: `RK3326-Studio-Setup-${v}-win-x64.exe`,
  appImage: `RK3326-Studio-${v}-linux-x64.AppImage`,
  mac: `RK3326-Studio-${v}-mac-arm64.zip`
}

describe('the update-file check', () => {
  let folder = ''

  /** A complete release folder: every file and manifest the workflow needs, with matching hashes. */
  async function complete(): Promise<void> {
    const exe = Buffer.from('windows installer bytes')
    const appImage = Buffer.from('linux app bytes, longer')
    const mac = Buffer.from('mac zip bytes')
    await writeFile(join(folder, names.exe), exe)
    await writeFile(join(folder, `${names.exe}.blockmap`), 'map')
    await writeFile(join(folder, names.appImage), appImage)
    await writeFile(join(folder, names.mac), mac)
    await writeFile(join(folder, 'app-update.yml'), 'provider: github\n')
    await writeFile(
      join(folder, 'latest.yml'),
      `version: ${v}\nfiles:\n  - url: ${names.exe}\n    sha512: ${sha512(exe)}\n    size: ${exe.length}\n    blockMapSize: 4\npath: ${names.exe}\nsha512: ${sha512(exe)}\n`
    )
    await writeFile(
      join(folder, 'latest-linux.yml'),
      `version: ${v}\nfiles:\n  - url: ${names.appImage}\n    sha512: ${sha512(appImage)}\n    size: ${appImage.length}\n    blockMapSize: 99\npath: ${names.appImage}\nsha512: ${sha512(appImage)}\n`
    )
    await writeFile(
      join(folder, 'latest-mac.yml'),
      `version: ${v}\nfiles:\n  - url: ${names.mac}\n    sha512: ${sha512(mac)}\n    size: ${mac.length}\npath: ${names.mac}\nsha512: ${sha512(mac)}\n`
    )
  }

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'rk3326-files-'))
  })
  afterEach(async () => {
    await rm(folder, { recursive: true, force: true })
  })

  it('a complete, matching folder has no problems', async () => {
    await complete()
    expect(checkUpdateFiles(folder)).toEqual([])
  })

  it('a missing manifest or app-update.yml is a problem', async () => {
    await complete()
    await rm(join(folder, 'latest-mac.yml'))
    await rm(join(folder, 'app-update.yml'))
    expect(checkUpdateFiles(folder)).toEqual(expect.arrayContaining(['missing latest-mac.yml', 'missing app-update.yml']))
  })

  it('a file whose SHA-512 does not match its manifest is a problem', async () => {
    await complete()
    await writeFile(join(folder, names.appImage), 'changed after the manifest was written, same length!')
    expect(checkUpdateFiles(folder)).toContain(`sha512 of ${names.appImage} does not match latest-linux.yml`)
  })

  it('a file of the wrong size is a problem', async () => {
    await complete()
    await writeFile(join(folder, names.mac), 'short')
    expect(checkUpdateFiles(folder)).toContain(`size of ${names.mac} does not match latest-mac.yml`)
  })

  it('a manifest that names a file which is not there is a problem', async () => {
    await complete()
    await rm(join(folder, names.mac))
    expect(checkUpdateFiles(folder)).toContain(`latest-mac.yml names ${names.mac}, which is not in the folder`)
  })

  it('an installer without its blockmap is a problem', async () => {
    await complete()
    await rm(join(folder, `${names.exe}.blockmap`))
    expect(checkUpdateFiles(folder)).toContain(`missing ${names.exe}.blockmap`)
  })

  it('an AppImage whose manifest has no embedded block map is a problem', async () => {
    await complete()
    const text = await readFile(join(folder, 'latest-linux.yml'), 'utf8')
    await writeFile(join(folder, 'latest-linux.yml'), text.replace(/\n    blockMapSize: 99/, ''))
    expect(checkUpdateFiles(folder)).toContain(`latest-linux.yml has no blockMapSize for ${names.appImage}`)
  })

  it('reads one entry per file, even when the top-level path repeats the url', () => {
    const entries = readManifest(`files:\n  - url: a.exe\n    sha512: AAA\n    size: 3\npath: a.exe\nsha512: AAA\n`)
    expect(entries).toEqual([{ name: 'a.exe', sha512: 'AAA', size: 3, blockMapSize: null }])
  })
})
