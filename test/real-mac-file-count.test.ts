import { describe, expect, it } from 'vitest'
import { countCardFiles, FILE_COUNT_CAP, fileCountWords, type ListedEntry, type ListFolder } from '../src/core/file-count'
import { cardDisplayName, isGenericCardName } from '../src/core/card-name'

/** A fake disk: a map from folder path to its entries. A path not in the map can't be read. */
function fakeDisk(tree: Record<string, ListedEntry[]>): { list: ListFolder; reads: string[] } {
  const reads: string[] = []
  return {
    reads,
    list: async (path) => {
      reads.push(path)
      return tree[path] ? tree[path]! : null
    }
  }
}

const file = (name: string): ListedEntry => ({ name, isDir: false, isFile: true })
const dir = (name: string): ListedEntry => ({ name, isDir: true, isFile: false })

/** Folders of files: `folders` console folders with `perFolder` games each. */
function bigTree(root: string, folders: number, perFolder: number): Record<string, ListedEntry[]> {
  const tree: Record<string, ListedEntry[]> = { [root]: [] }
  for (let f = 0; f < folders; f++) {
    tree[root]!.push(dir(`console${f}`))
    const path = `${root}/console${f}`
    tree[path] = Array.from({ length: perFolder }, (_, i) => file(`game${i}.bin`))
  }
  return tree
}

describe('counting the files on a card', () => {
  it('counts every file down every folder: about 20,000 files on a 39 GB card', async () => {
    const tree = bigTree('/Volumes/EASYROMS', 200, 100)
    const disk = fakeDisk(tree)
    const count = await countCardFiles([{ label: 'EASYROMS', mountPath: '/Volumes/EASYROMS', size: 39e9 }], disk.list)
    expect(count.files).toBe(20_000)
    expect(count.capped).toBe(false)
    expect(count.unreadable).toEqual([])
    expect(fileCountWords(count)).toBe('About 20,000 files')
  })

  it('stops at the cap and says "More than", so a huge card never takes minutes', async () => {
    const tree = bigTree('/Volumes/EASYROMS', 600, 100) // 60,000 files
    const count = await countCardFiles([{ label: 'EASYROMS', mountPath: '/Volumes/EASYROMS', size: 39e9 }], fakeDisk(tree).list)
    expect(count.capped).toBe(true)
    expect(count.files).toBe(FILE_COUNT_CAP)
    expect(fileCountWords(count)).toBe('More than 50,000 files')
  })

  it('small counts are exact, and singular for one', () => {
    expect(fileCountWords({ files: 312, capped: false, unreadable: [] })).toBe('312 files')
    expect(fileCountWords({ files: 1, capped: false, unreadable: [] })).toBe('1 file')
  })

  it('a partition the computer did not mount is named as not counted, and the count covers the rest', async () => {
    const tree = bigTree('/Volumes/EASYROMS', 2, 10)
    const count = await countCardFiles(
      [
        { label: 'rootfs', mountPath: null, size: 4e9 },
        { label: 'EASYROMS', mountPath: '/Volumes/EASYROMS', size: 39e9 }
      ],
      fakeDisk(tree).list
    )
    expect(count.unreadable).toEqual(['rootfs'])
    expect(count.files).toBe(20)
    const words = fileCountWords(count)
    expect(words).toContain('rootfs')
    expect(words).toContain("couldn't be opened here")
  })

  it('a folder that cannot be read (a damaged tools/PortMaster) makes its partition unreadable, never "fine"', async () => {
    const tree: Record<string, ListedEntry[]> = {
      '/v/ROMS': [dir('tools'), dir('gba')],
      '/v/ROMS/gba': [file('a.gba')],
      '/v/ROMS/tools': [dir('PortMaster')]
      // '/v/ROMS/tools/PortMaster' is missing: its listing fails
    }
    const count = await countCardFiles([{ label: 'ROMS', mountPath: '/v/ROMS', size: 1e9 }], fakeDisk(tree).list)
    expect(count.unreadable).toEqual(['ROMS'])
    expect(count.files).toBe(1)
  })

  it('hidden names are not counted, and paths use "/" only', async () => {
    const disk = fakeDisk({ '/v/R': [file('.DS_Store'), file('._x'), file('ok.gba'), dir('sub')], '/v/R/sub': [file('b.gba')] })
    const count = await countCardFiles([{ label: 'R', mountPath: '/v/R', size: 1 }], disk.list)
    expect(count.files).toBe(2)
    expect(disk.reads.every((p) => !p.includes('\\'))).toBe(true)
  })

  it('the words never end with a full stop (the screen adds it), and an unknown count says so', () => {
    expect(fileCountWords(null)).toBe("Couldn't count the files")
    const words = fileCountWords({ files: 5, capped: false, unreadable: ['a', 'b'] })
    expect(words.endsWith('.')).toBe(false)
  })
})

const part = (label: string) => ({ label, filesystem: null, size: null, mountPath: null })

describe('card names', () => {
  it('a reader name is replaced by the games partition label', () => {
    expect(cardDisplayName({ name: 'MassStorageClass', size: 58e9, partitions: [part('BOOT'), part('EASYROMS')] })).toBe('EASYROMS')
  })

  it('without a games label, it says the card is in the reader, with its size', () => {
    expect(cardDisplayName({ name: 'MassStorageClass', size: 58e9, partitions: [part('BOOT')] })).toBe('Card in your reader, 58 GB')
    expect(cardDisplayName({ name: 'Generic- SD/MMC', size: null, partitions: [] })).toBe('Card in your reader, size unknown')
  })

  it('a real name is kept', () => {
    expect(cardDisplayName({ name: 'SanDisk Ultra', size: 58e9, partitions: [part('EASYROMS')] })).toBe('SanDisk Ultra')
  })

  it('the generic reader names are recognised, and only those', () => {
    for (const n of ['MassStorageClass', 'Mass Storage Device', 'USB SD Reader', 'Generic', '', 'USB SD/MMC']) expect(isGenericCardName(n)).toBe(true)
    expect(isGenericCardName('Kingston Canvas')).toBe(false)
  })
})
