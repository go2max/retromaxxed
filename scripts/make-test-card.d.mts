export interface TestCardOptions {
  games?: number
  consoles?: number
  pictures?: number
  saves?: number
}
export interface TestCardCounts {
  consoles: number
  games: number
  pictures: number
  saves: number
}
export function makeTestCard(folder: string, options?: TestCardOptions): Promise<TestCardCounts>
export function consoleList(count: number): { folder: string; name: string; ext: string }[]
