import { normaliseText } from './search'

/*
 * Styles of game, for finding games by what kind they are.
 *
 * A gamelist.xml genre is free text written by whatever filled the list in: on real cards it comes in English and
 * Portuguese, in capitals or not, and often joins two or three with "-" or "/" ("Jogos de RPG-Ação", "Shoot'em Up /
 * Vertical-Shoot'em Up"). One card had 565 different genre texts for under 9,000 games. Each text is read here into
 * a short, fixed list of plain English styles. A game can have more than one style. Pure: safe in tests and the window.
 */

export const STYLES = [
  'Action',
  'Action RPG',
  'RPG',
  'Adventure',
  'Platform',
  'Shooter',
  'Fighting',
  "Beat 'em up",
  'Racing',
  'Sports',
  'Puzzle',
  'Strategy',
  'Simulation',
  'Board and cards',
  'Pinball',
  'Music',
  'Quiz and learning',
  'Hunting and fishing',
  'Compilation',
  'Casual'
] as const
export type Style = (typeof STYLES)[number]

/**
 * Words and phrases for each style, as normaliseText writes them: lower case, no accents, punctuation as spaces.
 * Each must match whole words in the genre text. Portuguese entries come from real ES-DE and ArkOS lists.
 */
const RULES: [Style, string[]][] = [
  ['RPG', ['rpg', 'rpgs', 'role playing', 'roleplaying', 'role play', 'jrpg', 'arpg', 'srpg', 'dungeon crawler']],
  ['Action', ['action', 'acao', 'labirinto', 'maze', 'breakout', 'escalada', 'hack and slash', 'hack n slash']],
  ['Adventure', ['adventure', 'aventura', 'point and click', 'visual novel', 'metroidvania']],
  ['Platform', ['platform', 'platformer', 'plateform', 'plataforma', 'corre e pula', 'run and jump', 'run jump', 'metroidvania']],
  [
    'Shooter',
    ['shooter', 'shoot em up', 'shmup', 'shoot', 'tiro', 'lightgun', 'light gun', 'run and gun', 'corra e atire', 'fps', 'space invader']
  ],
  ['Fighting', ['fight', 'fighting', 'fighter', 'luta', 'versus']],
  ["Beat 'em up", ['beat em up', 'beat m up', 'briga de rua', 'brawler']],
  ['Racing', ['racing', 'race', 'driving', 'corrida', 'pilotagem', 'kart']],
  [
    'Sports',
    ['sport', 'sports', 'esporte', 'esportes', 'soccer', 'football', 'futebol', 'golf', 'golfe', 'tennis', 'tenis', 'baseball',
      'basketball', 'basquete', 'hockey', 'hoquei', 'boxing', 'boxe', 'bowling', 'boliche', 'wrestling', 'luta livre', 'pool', 'sinuca',
      'volleyball', 'voleibol', 'ski', 'esqui', 'skate', 'snowboard']
  ],
  ['Puzzle', ['puzzle', 'quebra cabecas', 'quebra cabeca', 'reflexao', 'logic', 'logica', 'match 3']],
  ['Strategy', ['strategy', 'estrategia', 'tactics', 'tactical', 'tatico', 'tatica', 'wargame', 'rts', 'tower defense']],
  ['Simulation', ['simulation', 'simulacao', 'simulator', 'simulador', 'life sim', 'farming']],
  [
    'Board and cards',
    ['board', 'tabuleiro', 'card', 'cards', 'cartas', 'mahjong', 'shougi', 'shogi', 'hanafuda', 'chess', 'xadrez', 'casino', 'cassino',
      'gambling', 'pachinko', 'jogo de cartas', 'caca niqueis', 'slot']
  ],
  ['Pinball', ['pinball']],
  ['Music', ['music', 'musica', 'dancing', 'dance', 'danca', 'rhythm', 'ritmo']],
  ['Quiz and learning', ['quiz', 'trivia', 'educational', 'educacional', 'educativo', 'learning']],
  ['Hunting and fishing', ['fishing', 'pesca', 'hunting', 'caca e pesca']],
  ['Compilation', ['compilation', 'compilacao', 'collection']],
  ['Casual', ['casual']]
]

/** Each phrase as a whole-word test on normalised text. */
const TESTS: [Style, RegExp][] = RULES.map(([style, phrases]) => [
  style,
  new RegExp(`(?:^| )(?:${phrases.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?: |$)`)
])

const cache = new Map<string, Style[]>()

/** The styles a genre text names, in the order of STYLES. Empty when it names none ("Various", "N/A"). */
export function stylesOf(genre: string): Style[] {
  const key = normaliseText(genre)
  const hit = cache.get(key)
  if (hit) return hit
  const found = new Set<Style>()
  for (const [style, test] of TESTS) if (test.test(key)) found.add(style)
  // An RPG that is also action is an action RPG: real-time fights, loot and levels, like Diablo or Secret of Mana.
  if (found.has('RPG') && (found.has('Action') || found.has("Beat 'em up") || /(?:^| )(?:arpg|action rpg|hack and slash)(?: |$)/.test(key))) {
    found.add('Action RPG')
  }
  // "Luta livre" is wrestling, a sport, not a fighting game on its own.
  if (/(?:^| )luta livre(?: |$)/.test(key) && !/(?:^| )luta(?! livre)/.test(key)) found.delete('Fighting')
  const out = STYLES.filter((s) => found.has(s))
  if (cache.size > 5000) cache.clear()
  cache.set(key, out)
  return out
}

/** Other words people type for a style, normalised. */
const ALIASES: Record<string, Style> = {
  rpg: 'RPG',
  rpgs: 'RPG',
  'role playing': 'RPG',
  jrpg: 'RPG',
  'action rpg': 'Action RPG',
  'action rpgs': 'Action RPG',
  arpg: 'Action RPG',
  'hack and slash': 'Action RPG',
  platformer: 'Platform',
  platformers: 'Platform',
  platform: 'Platform',
  shmup: 'Shooter',
  'shoot em up': 'Shooter',
  shooter: 'Shooter',
  shooters: 'Shooter',
  fighting: 'Fighting',
  fighter: 'Fighting',
  'beat em up': "Beat 'em up",
  brawler: "Beat 'em up",
  racing: 'Racing',
  racer: 'Racing',
  sports: 'Sports',
  sport: 'Sports',
  puzzle: 'Puzzle',
  puzzles: 'Puzzle',
  strategy: 'Strategy',
  tactics: 'Strategy',
  simulation: 'Simulation',
  sim: 'Simulation',
  adventure: 'Adventure',
  action: 'Action',
  pinball: 'Pinball',
  music: 'Music',
  rhythm: 'Music',
  quiz: 'Quiz and learning',
  'board games': 'Board and cards',
  'card games': 'Board and cards',
  fishing: 'Hunting and fishing',
  compilation: 'Compilation',
  casual: 'Casual'
}

/** The style a typed search names as a whole, such as "rpg" or "action RPG". Null when it isn't one. */
export function styleNamed(text: string): Style | null {
  const key = normaliseText(text)
  if (!key) return null
  const byName = STYLES.find((s) => normaliseText(s) === key)
  return byName ?? ALIASES[key] ?? null
}

/** True when the name is one of STYLES, written any way. */
export function isStyle(name: string): Style | null {
  const key = normaliseText(name)
  return STYLES.find((s) => normaliseText(s) === key) ?? null
}
