import { app } from 'electron'
import { locateHarness } from '../core/test-run/locate'

/** The program the app ships with for test runs, or the app's one line about why there is none. Never a computer path. */
export function harnessFor() {
  return locateHarness({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    projectRoot: app.getAppPath(),
    platform: process.platform,
    arch: process.arch,
  })
}
