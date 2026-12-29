/**
 * The "More looks" colour themes (#371). Each look is one list of flat colours: no pictures, gradients, glows or fonts.
 * Electron-free, so the main process, the preload, the window and the tests all read the same numbers.
 *
 * System, Light and Dark are not here: they keep the light-dark() colours in styles.css. A look sets every name in
 * LOOK_VARIABLES, so no colour can leak in from the defaults. test/theme-contrast.test.ts checks each one.
 */

/** Every colour variable a look sets. The CSS names are the same without the leading dashes. */
export const LOOK_VARIABLES = [
  'bg',
  'sidebar',
  'text',
  'muted',
  'line',
  'hairline',
  'control-line',
  'hover',
  'accent',
  'on-accent',
  'amber',
  'red',
  'grey-0',
  'grey-1',
  'grey-2',
  'focus-ring',
  'tag-red',
  'tag-orange',
  'tag-green',
  'tag-teal',
  'tag-blue',
  'tag-purple',
  'tag-pink',
  'tag-grey',
  'backdrop'
] as const

export type LookVariable = (typeof LOOK_VARIABLES)[number]
export type LookColours = Record<LookVariable, string>

export interface Look {
  readonly id: string
  readonly name: string
  readonly description: string
  /** The base the native controls (scroll bars, form boxes, menus) follow. */
  readonly base: 'light' | 'dark'
  readonly colours: LookColours
}

export const LOOKS: readonly Look[] = [
  {
    id: 'olive-dot',
    name: 'Olive Dot',
    description: 'A dark olive screen with pale green text, in four shades of olive.',
    base: 'dark',
    colours: {
      bg: '#252c19',
      sidebar: '#2d3620',
      text: '#e6ecc4',
      muted: '#b9c28f',
      line: '#4b5836',
      hairline: '#3c4730',
      'control-line': '#8c9a62',
      hover: '#3a4529',
      accent: '#c9dc7a',
      'on-accent': '#1f2615',
      amber: '#ffc24a',
      red: '#ff9d8a',
      'grey-0': '#4f5c36',
      'grey-1': '#69784a',
      'grey-2': '#8c9c66',
      'focus-ring': '#55692a',
      'tag-red': '#ff9d8a',
      'tag-orange': '#ffb86b',
      'tag-green': '#a6dc8a',
      'tag-teal': '#7fd6c0',
      'tag-blue': '#95bdff',
      'tag-purple': '#cdb0ff',
      'tag-pink': '#ff9fd0',
      'tag-grey': '#b5bd9a',
      backdrop: '#000000'
    }
  },
  {
    id: 'plum-dusk',
    name: 'Plum Dusk',
    description: 'A dark purple evening with a warm apricot accent.',
    base: 'dark',
    colours: {
      bg: '#1c1428',
      sidebar: '#241a33',
      text: '#f2e8dc',
      muted: '#bfb2cc',
      line: '#3b2f4d',
      hairline: '#33284a',
      'control-line': '#8f7fa6',
      hover: '#34294b',
      accent: '#f0a060',
      'on-accent': '#1c1428',
      amber: '#ffe08a',
      red: '#ff9088',
      'grey-0': '#4a3d60',
      'grey-1': '#64557e',
      'grey-2': '#7e6e98',
      'focus-ring': '#5a3f78',
      'tag-red': '#ff9088',
      'tag-orange': '#f5a060',
      'tag-green': '#8fd49f',
      'tag-teal': '#7fd3c8',
      'tag-blue': '#9bb8ff',
      'tag-purple': '#cdb0ff',
      'tag-pink': '#f7a1cf',
      'tag-grey': '#a79db8',
      backdrop: '#000000'
    }
  },
  {
    id: 'sun-plastic',
    name: 'Sun Plastic',
    description: 'Cream and grey, like plastic left in the sun, with a blue-green accent.',
    base: 'light',
    colours: {
      bg: '#f5f0e1',
      sidebar: '#e7e1cf',
      text: '#2a2824',
      muted: '#5a5649',
      line: '#d6cfbb',
      hairline: '#ddd6c3',
      'control-line': '#7a7364',
      hover: '#ddd5bf',
      accent: '#17566b',
      'on-accent': '#ffffff',
      amber: '#625200',
      red: '#7a1712',
      'grey-0': '#bdb7a5',
      'grey-1': '#9f9a88',
      'grey-2': '#7f7a69',
      'focus-ring': '#efc76a',
      'tag-red': '#a3261c',
      'tag-orange': '#8a4f0a',
      'tag-green': '#3d6b35',
      'tag-teal': '#2b6d68',
      'tag-blue': '#34568a',
      'tag-purple': '#6a4a86',
      'tag-pink': '#9a3f6e',
      'tag-grey': '#5f5a4b',
      backdrop: '#000000'
    }
  },
  {
    id: 'night-blue',
    name: 'Night Blue',
    description: 'A deep blue night with amber for the accent.',
    base: 'dark',
    colours: {
      bg: '#0b1730',
      sidebar: '#0f1e3d',
      text: '#dce6fb',
      muted: '#9fb3d9',
      line: '#22365e',
      hairline: '#1b2d52',
      'control-line': '#6e84b8',
      hover: '#173060',
      accent: '#ffb000',
      'on-accent': '#0b1730',
      amber: '#ffd27a',
      red: '#ff8f8f',
      'grey-0': '#33487a',
      'grey-1': '#4d6294',
      'grey-2': '#6e83b3',
      'focus-ring': '#2c4a85',
      'tag-red': '#ff8f8f',
      'tag-orange': '#ffb36b',
      'tag-green': '#8fe0a4',
      'tag-teal': '#7fdcd0',
      'tag-blue': '#8fb4ff',
      'tag-purple': '#c9b1ff',
      'tag-pink': '#ff9fd0',
      'tag-grey': '#a1afcc',
      backdrop: '#000000'
    }
  },
  {
    id: 'high-contrast',
    name: 'High Contrast',
    description: 'Dark grey with white text and yellow accents, low glare for tired eyes.',
    base: 'dark',
    colours: {
      bg: '#151515',
      sidebar: '#1b1b1b',
      text: '#ffffff',
      muted: '#d0d0d0',
      line: '#5e5e5e',
      hairline: '#4a4a4a',
      'control-line': '#bdbdbd',
      hover: '#2c2c2c',
      accent: '#ffe14d',
      'on-accent': '#000000',
      amber: '#ffb84d',
      red: '#ff7a7a',
      'grey-0': '#5e5e5e',
      'grey-1': '#808080',
      'grey-2': '#a0a0a0',
      'focus-ring': '#5a4d00',
      'tag-red': '#ff7a7a',
      'tag-orange': '#ffb84d',
      'tag-green': '#7ff0a0',
      'tag-teal': '#6fe6e0',
      'tag-blue': '#8ab8ff',
      'tag-purple': '#d2b4ff',
      'tag-pink': '#ff9ad6',
      'tag-grey': '#bdbdbd',
      backdrop: '#000000'
    }
  }
]

export const LOOK_IDS: readonly string[] = LOOKS.map((look) => look.id)

/** The look with this id, or undefined. Only the ids in LOOKS count, so a stray saved word is never used. */
export function findLook(id: unknown): Look | undefined {
  return typeof id === 'string' ? LOOKS.find((look) => look.id === id) : undefined
}

/** The CSS custom properties a look sets, as [name, value] pairs. Used by the page, and by the first paint. */
export function lookProperties(look: Look): [string, string][] {
  return LOOK_VARIABLES.map((name) => [`--${name}`, look.colours[name]] as [string, string])
}
