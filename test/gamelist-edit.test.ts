import { describe, expect, it } from 'vitest'
import { scanGameList, setGameTags } from '../src/core/gamelist-edit'

const set = (text: string, path: string, tag: 'emulator' | 'core' | 'playcount' | 'lastplayed', value: string | null) =>
  setGameTags(text, path, [{ tag, value }])

describe('gamelist.xml edits', () => {
  it('changes one tag and leaves every other byte alone, with a BOM and CRLF', () => {
    const text = '\uFEFF<gameList>\r\n\t<game>\r\n\t\t<path>./A.nes</path>\r\n\t\t<emulator>retroarch</emulator>\r\n\t</game>\r\n</gameList>\r\n'
    const next = set(text, 'A.nes', 'emulator', 'mednafen')
    expect(next).toBe(text.replace('<emulator>retroarch</emulator>', '<emulator>mednafen</emulator>'))
  })

  it('leaves comments and CDATA alone, and never edits a look-alike entry inside them', () => {
    const text = '<gameList>\n<!-- <game><path>./A.nes</path><core>x</core></game> -->\n<game><path><![CDATA[./A.nes]]></path><core><![CDATA[old]]></core></game>\n</gameList>'
    const next = set(text, 'A.nes', 'core', 'new')
    expect(next).not.toBeNull()
    expect(next).toBe('<gameList>\n<!-- <game><path>./A.nes</path><core>x</core></game> -->\n<game><path><![CDATA[./A.nes]]></path><core>new</core></game>\n</gameList>')
  })

  it('handles single-line files, odd spacing and entities', () => {
    const text = '<gameList><game><path>./Tom &amp; Jerry.nes</path ><name>x</name><core >a &lt; b</core ></game></gameList>'
    const entries = scanGameList(text)
    expect(entries[0]!.path).toBe('Tom & Jerry.nes')
    expect(entries[0]!.core?.value).toBe('a < b')
    const next = set(text, 'Tom & Jerry.nes', 'core', 'b & c')
    expect(next).not.toBeNull()
    expect(next).toBe('<gameList><game><path>./Tom &amp; Jerry.nes</path ><name>x</name><core >b &amp; c</core ></game></gameList>')
  })

  it('updates every duplicate entry for the same path', () => {
    const text = '<gameList>\n<game><path>./A.nes</path><playcount>4</playcount></game>\n<game><path>./A.nes</path><playcount>9</playcount></game>\n</gameList>'
    const next = set(text, 'A.nes', 'playcount', '0')
    expect(next).toBe('<gameList>\n<game><path>./A.nes</path><playcount>0</playcount></game>\n<game><path>./A.nes</path><playcount>0</playcount></game>\n</gameList>')
  })

  it('removes a tag and its line, and keeps the rest', () => {
    const text = '<gameList>\n  <game>\n    <path>./A.nes</path>\n    <playcount>3</playcount>\n    <lastplayed>20240101T120000</lastplayed>\n    <name>A</name>\n  </game>\n</gameList>\n'
    const once = set(text, 'A.nes', 'playcount', null)
    expect(once).toBe('<gameList>\n  <game>\n    <path>./A.nes</path>\n    <lastplayed>20240101T120000</lastplayed>\n    <name>A</name>\n  </game>\n</gameList>\n')
    const twice = set(once!, 'A.nes', 'lastplayed', null)
    expect(twice).toBe('<gameList>\n  <game>\n    <path>./A.nes</path>\n    <name>A</name>\n  </game>\n</gameList>\n')
  })

  it('adds a tag to an entry that lacks it, in the entry\'s own indent', () => {
    const text = '<gameList>\n\t<game>\n\t\t<path>./A.nes</path>\n\t</game>\n</gameList>\n'
    expect(set(text, 'A.nes', 'emulator', 'retroarch')).toBe(
      '<gameList>\n\t<game>\n\t\t<path>./A.nes</path>\n\t\t<emulator>retroarch</emulator>\n\t</game>\n</gameList>\n'
    )
  })

  it('adds a new entry before </gameList> when the path has none', () => {
    const text = '<gameList>\n\t<game>\n\t\t<path>./B.nes</path>\n\t</game>\n</gameList>\n'
    expect(set(text, 'A.nes', 'emulator', 'retroarch')).toBe(
      '<gameList>\n\t<game>\n\t\t<path>./B.nes</path>\n\t</game>\n\t<game>\n\t\t<path>./A.nes</path>\n\t\t<emulator>retroarch</emulator>\n\t</game>\n</gameList>\n'
    )
  })

  it('refuses a file with no gameList to add to, and does nothing for a removal on a missing entry', () => {
    expect(set('<other/>', 'A.nes', 'emulator', 'x')).toBeNull()
    expect(set('<gameList></gameList>', 'A.nes', 'playcount', null)).toBe('<gameList></gameList>')
  })

  it('sets an empty value by writing an explicit empty element', () => {
    const text = '<gameList><game><path>./A.nes</path><core/></game></gameList>'
    expect(set(text, 'A.nes', 'core', 'x')).toBe('<gameList><game><path>./A.nes</path><core>x</core></game></gameList>')
  })
})
