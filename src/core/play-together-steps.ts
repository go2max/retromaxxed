/**
 * The steps for two handhelds, host and guest side by side. The words in quotes are the words dArkOS's own menu shows
 * (scripts/netplay.sh, read on 31 December 2026; see docs/maintainers/netplay-findings.md). Nothing here was run on two
 * handhelds yet, so every route says so.
 */

export interface Step {
  /** The thing to do, in plain words. Menu names are in quotes and exact. */
  text: string
}

export interface Route {
  id: 'hotspot' | 'router'
  title: string
  /** Where the steps come from. "dArkOS menu" only when the words are on a menu dArkOS shows. */
  source: 'dArkOS menu' | 'RetroArch guide only'
  host: Step[]
  guest: Step[]
  /** Said on the page, always. */
  note: string
}

export const NOT_TRIED = 'Not tried on two handhelds yet.'

export const ROUTES: Route[] = [
  {
    id: 'hotspot',
    title: "The handheld's own hotspot (no router)",
    source: 'dArkOS menu',
    host: [
      { text: 'Open the netplay menu for the game you want to play, and choose "Host an adhoc Netplay Session".' },
      { text: 'Wait for the screen to say the host setup is ready.' },
      { text: 'Then the game starts and waits for the other handheld.' }
    ],
    guest: [
      { text: 'Open the netplay menu for the same game, and choose "Connect to an adhoc Netplay Session".' },
      { text: 'Wait until the screen says the handheld is connected to the host\'s network.' },
      { text: 'Then the game starts and joins the host.' },
      { text: 'To watch only, choose "Spectate an adhoc Netplay Session" instead.' }
    ],
    note: `${NOT_TRIED} dArkOS's script joins a network it makes itself, and the host address is fixed.`
  },
  {
    id: 'router',
    title: 'Through a router',
    source: 'RetroArch guide only',
    host: [
      { text: 'Give each handheld a nickname in its own settings (User, Username).' },
      { text: 'Load the same game, then choose "Start Hosting" from the netplay menu.' },
      { text: 'Allow TCP port 55435 to the host, by UPnP or by a port forward on the router.' },
      { text: "Write down the host's address on the router." }
    ],
    guest: [
      { text: 'Load the same game on the guest.' },
      { text: "Enter the host's address on the router and connect." }
    ],
    note: `${NOT_TRIED} dArkOS's scripts have no router route: the words above come from RetroArch's guide. The menu names other than "Start Hosting" are not checked.`
  }
]
