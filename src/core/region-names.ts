// Pure: no Node module here, so the window can import it (see test/renderer-no-node.test.ts).

/** Names a region can have in a file name. Matched without case. */
export const REGIONS = [
  'USA',
  'Europe',
  'Japan',
  'World',
  'Korea',
  'China',
  'Asia',
  'Brazil',
  'Australia',
  'Taiwan',
  'Hong Kong',
  'Germany',
  'France',
  'Spain',
  'Italy',
  'Canada',
  'UK',
  'Sweden',
  'Russia',
  'Netherlands'
] as const

const REGION_BY_KEY = new Map(REGIONS.map((name) => [name.toLowerCase(), name]))

export function regionsOf(fileName: string): string[] {
  const found = new Set<string>()
  for (const group of fileName.matchAll(/\(([^()]*)\)/g)) {
    for (const part of group[1]!.split(/[,/]/)) {
      const region = REGION_BY_KEY.get(part.trim().toLowerCase())
      if (region) found.add(region)
    }
  }
  return [...found].sort()
}
