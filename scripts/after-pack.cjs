/**
 * electron-builder hook, run after the app folder is made and before the archives are. It gives the 7za programs
 * the executable bit. Some npm installs leave it off (the copy this was written in had it off), and a 7za without
 * it cannot open archives. The game test program (resources/test-run/harness) loses the bit on its way through the build's
 * artifacts, so it gets it back here too. Windows has no such bit, so only the Unix names need the change.
 * Nothing else is touched.
 */
const { chmod, readdir, stat } = require('node:fs/promises')
const { join } = require('node:path')

async function* walk(folder) {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const full = join(folder, entry.name)
    if (entry.isDirectory()) yield* walk(full)
    else yield full
  }
}

exports.default = async function afterPack(context) {
  // asar is off, so the 7zip-bin folder sits in resources/app, which is where the packager keeps the app's files.
  const sevenZip = join(context.packager.getResourcesDir(context.appOutDir), 'app', 'node_modules', '7zip-bin')
  let changed = 0
  for await (const file of walk(sevenZip)) {
    if (!/[\\/]7za$/.test(file)) continue
    const info = await stat(file)
    if ((info.mode & 0o111) === 0o111) continue
    await chmod(file, 0o755)
    changed++
  }
  const harness = join(context.packager.getResourcesDir(context.appOutDir), 'test-run', 'harness')
  // Not every build carries it (see electron-builder.yml): without it there is nothing to do.
  const there = await stat(harness).catch(() => null)
  if (there?.isFile()) {
    await chmod(harness, 0o755)
    console.log('after-pack: made the game test program executable')
  }
  console.log(`after-pack: made ${changed} 7za program(s) executable under ${sevenZip}`)
}
