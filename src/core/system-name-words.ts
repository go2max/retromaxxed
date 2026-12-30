// Pure: no Node module here, so the window can import it (see test/renderer-no-node.test.ts).

/** Words that only say what a system is based on. A name made of these (and versions or codenames) is not the system's name. */
const GENERAL_WORDS = new Set(['debian', 'ubuntu', 'armbian', 'raspbian', 'gnu', 'linux', 'gnulinux', 'lts'])
const CODENAMES = new Set(['bookworm', 'bullseye', 'buster', 'trixie', 'jammy', 'noble', 'focal', 'bionic', 'lunar', 'mantic'])

/** True when the name is only a general Linux name, such as "Debian GNU/Linux 12 (bookworm)". Such a name is never shown as the system. */
export function isGeneralLinuxName(name: string): boolean {
  const words = name
    .replace(/\([^)]*\)/g, ' ')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w !== '')
  return words.length > 0 && words.every((w) => GENERAL_WORDS.has(w) || CODENAMES.has(w))
}

/**
 * The part of a name that says which system it is: no version, date, brackets or letter case.
 * "dArkOSRE 2.0 (2025-08)" and "dArkOSRE" give the same key. "dArkOS" and "dArkOSRE" do not.
 */
export function systemNameKey(name: string): string {
  return name
    .replace(/\([^)]*\)/g, ' ')
    .split(/\s+/)
    .filter((w) => w !== '' && !/\d/.test(w))
    .join(' ')
    .toLowerCase()
}
