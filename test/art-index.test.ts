import { describe, expect, it } from 'vitest'
import { hasArtList, indexList, libretroName, matchInIndex, pictureUrl, artListFor, findReference, type ArtList } from '../src/core/art-index'
import indexJson from '../data/art/index.json'

const LIST: ArtList = {
  repo: 'Test_-_Repo',
  commit: 'abc123',
  names: [
    'Tetra (Europe)',
    'Tetra (Japan)',
    'Tetra (USA)',
    'Tetra (USA) (Rev 1)',
    'Tetra (Japan) (Rev 1)',
    'Crimson Tide Tactics (USA)',
    'Crimson Tide Tactics (USA) (Hack)',
    'Glass Orchard (USA) (Disc 1)',
    'Glass Orchard (USA) (Disc 2)',
    'Tom _ Jerry (USA)',
    'Pokémon Red (Japan)',
    'Legend of Zelda, The (USA)',
    'Alien # 2 (Europe)',
    'Bonus 100% + More (USA)',
    "Gremlin's Quest (USA)",
    'Café Crème (Europe)',
    'Tetra (Europe) (Pirate)',
    'Demo Land (World) (Demo)',
    'Demo Land (USA)',
    'Solo Run (Beta)',
    'Solo Run (USA) (Proto)',
    'Alias Name (USA)'
  ],
  links: { 'Alias Name (USA)': 'Tetra (USA)' }
}

const index = indexList(LIST)

function match(fileName: string, title = fileName.replace(/\.[^.]+$/, '')) {
  return matchInIndex(index, fileName, title, 'gb')
}

describe('Libretro file names', () => {
  it('turns the characters Libretro does not allow into underscores', () => {
    expect(libretroName('Tom & Jerry: A*B/C?<D>|E\\F"G`H')).toBe('Tom _ Jerry_ A_B_C__D__E_F_G_H')
  })

  it('builds raw.githubusercontent addresses with every part encoded', () => {
    expect(pictureUrl('Repo', 'abc', 'Tom _ Jerry (USA)')).toBe(
      'https://raw.githubusercontent.com/libretro-thumbnails/Repo/abc/Named_Snaps/Tom%20_%20Jerry%20(USA).png'
    )
  })

  it('encodes &, #, %, + and accents, and keeps apostrophes as they are', () => {
    expect(pictureUrl('R', 'c', 'Tom & Jerry #1 50% + Café')).toBe(
      'https://raw.githubusercontent.com/libretro-thumbnails/R/c/Named_Snaps/Tom%20%26%20Jerry%20%231%2050%25%20%2B%20Caf%C3%A9.png'
    )
    expect(pictureUrl('R', 'c', "Gremlin's Quest (USA)")).toBe(
      "https://raw.githubusercontent.com/libretro-thumbnails/R/c/Named_Snaps/Gremlin's%20Quest%20(USA).png"
    )
  })
})

describe('matching a game to a picture', () => {
  it('matches the exact file name first', () => {
    expect(match('Tetra (Europe).gb')).toEqual({
      name: 'Tetra (Europe)',
      url: pictureUrl('Test_-_Repo', 'abc123', 'Tetra (Europe)'),
      exact: true
    })
  })

  it('matches the same clean title and region when the revision differs', () => {
    expect(match('Tetra (Japan) (Rev 2).gb')).toMatchObject({ name: 'Tetra (Japan)', exact: true })
  })

  it('prefers USA, then World, Europe and Japan, when there is no region match, and marks it not exact', () => {
    expect(match('Tetra.gb')).toMatchObject({ name: 'Tetra (USA)', exact: false })
    expect(match('Tetra (Spain).gb')).toMatchObject({ name: 'Tetra (USA)', exact: false })
  })

  it('treats the clean title as the same when the accents differ', () => {
    expect(match('Pokemon Red (France).gb')).toMatchObject({ name: 'Pokémon Red (Japan)', exact: false })
  })

  it('matches a title written with "The" moved to the end, as libretro writes it', () => {
    expect(match('The Legend of Zelda (Europe).gb', 'The Legend of Zelda')).toMatchObject({
      name: 'Legend of Zelda, The (USA)',
      exact: false
    })
  })

  it('uses the same file name characters that Libretro does', () => {
    expect(match('Tom & Jerry (USA).zip')).toMatchObject({ name: 'Tom _ Jerry (USA)', exact: true })
  })

  it('follows a symlink to the real picture and uses the real name', () => {
    expect(match('Alias Name (USA).gb')).toMatchObject({ name: 'Tetra (USA)', exact: true })
    expect(match('Alias Name (USA).gb')?.url).toContain('/Named_Snaps/Tetra%20(USA).png')
  })

  it('never matches a normal game to a name with a Hack, Beta, Proto, Demo or Pirate tag', () => {
    expect(match('Crimson Tide Tactics (USA).zip')).toMatchObject({ name: 'Crimson Tide Tactics (USA)', exact: true })
    expect(match('Crimson Tide Tactics.zip')).toMatchObject({ name: 'Crimson Tide Tactics (USA)', exact: false })
    // A plain file finds only the plain name.
    expect(match('Demo Land (USA).gb')).toMatchObject({ name: 'Demo Land (USA)', exact: true })
    expect(match('Solo Run (USA).gb')).toBeNull()
    // A file with the tag may match a name with that tag, but never a plain one.
    expect(match('Tetra (USA) (Pirate).gb')).toMatchObject({ name: 'Tetra (Europe) (Pirate)', exact: false })
    expect(match('Demo Land (USA) (Demo).gb')).toMatchObject({ name: 'Demo Land (World) (Demo)', exact: false })
    expect(match('Solo Run (USA) (Beta).gb')).toMatchObject({ name: 'Solo Run (Beta)', exact: false })
    expect(match('Solo Run (USA) (Beta).gb')?.name).not.toBe('Solo Run (USA)')
  })

  it('matches a hack only when the file itself is that hack', () => {
    expect(match('Crimson Tide Tactics (USA) (Hack).zip')).toMatchObject({
      name: 'Crimson Tide Tactics (USA) (Hack)',
      exact: true
    })
  })

  it('keeps discs apart, and matches a disc to the same disc', () => {
    expect(match('Glass Orchard (USA) (Disc 2).zip')).toMatchObject({ name: 'Glass Orchard (USA) (Disc 2)', exact: true })
    expect(match('Glass Orchard (Europe) (Disc 1).zip')).toMatchObject({ name: 'Glass Orchard (USA) (Disc 1)', exact: false })
    expect(match('Glass Orchard (USA).zip')).toBeNull()
  })

  it('refuses a title match when the title shown for the game is different from its file name', () => {
    expect(matchInIndex(index, 'Tetra.gb', 'Something Else', 'gb')).toBeNull()
    expect(matchInIndex(index, 'Tetra.gb', 'Tetra (Hack)', 'gb')).toBeNull()
    expect(matchInIndex(index, 'Tetra.gb', 'Tetra', 'gb')).toMatchObject({ name: 'Tetra (USA)', exact: false })
  })

  it('matches an exact file name whatever the title says, because the file name is the identity', () => {
    expect(matchInIndex(index, 'Tetra (USA).gb', 'Something Else', 'gb')).toMatchObject({ name: 'Tetra (USA)', exact: true })
  })

  it('returns null for a title it does not have, and never guesses by similarity', () => {
    expect(match('Tetr4 (USA).gb')).toBeNull()
    expect(match('Tetra Plus (USA).gb')).toBeNull()
  })

  it('returns null for a name with nothing left after the tags', () => {
    expect(match('(USA).gb', '(USA)')).toBeNull()
  })
})

describe('lookups through the built-in lists', () => {
  it('maps every mapped console folder to a list file that exists and loads', async () => {
    const files = new Set(Object.values(indexJson as Record<string, string>))
    expect(files.size).toBeGreaterThanOrEqual(30)
    for (const folder of Object.keys(indexJson)) {
      expect(hasArtList(folder)).toBe(true)
      const loaded = await artListFor(folder)
      expect(loaded, folder).not.toBeNull()
      expect(loaded!.commit).toMatch(/^[0-9a-f]{40}$/)
    }
  })

  it('has no list for ports, arcade, or consoles without a list', async () => {
    expect(hasArtList('ports')).toBe(false)
    expect(hasArtList('arcade')).toBe(false)
    expect(await findReference('ports', 'Game.sh', 'Game')).toBeNull()
    expect(await findReference('arcade', 'pacman.zip', 'pacman')).toBeNull()
    expect(await findReference('unknownfolder', 'Game.zip', 'Game')).toBeNull()
  })

  it('finds a real picture name through the built-in list', async () => {
    const found = await findReference('gb', 'Tetris (World) (Rev A).gb', 'Tetris (World) (Rev A)')
    expect(found).not.toBeNull()
    expect(found!.url).toMatch(/^https:\/\/raw\.githubusercontent\.com\/libretro-thumbnails\/Nintendo_-_Game_Boy\/[0-9a-f]{40}\/Named_Snaps\/.+\.png$/)
  })

  it('indexes 10,000 games against a long list in well under 5 seconds', () => {
    const started = Date.now()
    const names = Array.from({ length: 10_000 }, (_, i) => `Game ${i} (USA)`)
    const big = indexList({ repo: 'Big', commit: 'c', names, links: {} })
    let found = 0
    for (let i = 0; i < 10_000; i++) {
      if (matchInIndex(big, `Game ${i} (Europe).zip`, `Game ${i}`, 'gba')) found++
    }
    expect(found).toBe(10_000)
    expect(Date.now() - started).toBeLessThan(5000)
  })
})
