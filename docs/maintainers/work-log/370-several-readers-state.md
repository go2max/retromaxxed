# Work log: per-card state in the tools (#370, part 2b)

Found in `src/main/tools/*.ts` by reading each file. Before: one slot shared by every card, so a second card's
preview or pick replaced the first card's, and the first then said "No preview". Now keyed by card id
(`context.drive.id`), or by a card key where the tool already used one.

| File | State | Was | Now |
|---|---|---|---|
| card-capacity.ts | pending approval token | one slot | Map by card |
| check-up.ts | check session; last complete check; last set-aside; plans | one slot each (session keyed by card key inside) | Maps by card key; plans keep their id |
| disc-playlists.ts | remembered preview; shrink preview | one slot | Map by card |
| help-bundle.ts | pending bundle | one slot | Map by card |
| personal-photos.ts | prepared copy | one slot | Map by card |
| portmaster-install.ts | full installer read | one slot | Map by card (`dropFullSession(driveId)`) |
| start-picture.ts | picked picture | one slot | Map by card |
| verify-games.ts | loaded list; last check | one slot each | Maps by card |
| find-missing-pictures.ts | shared request runtime (limits network calls) | one per app | Unchanged: not card data |

Already per card or per plan id, checked on use, left as they were: fill-from-folder (`plans`, `lastCheck` by card),
game-filter, game-importer, game-picker, mac-leftovers, menu-music, my-cards, ports, screenshots, shrink-pictures,
theme-sounds, theme-video, unpack-games, unused-media, ssh-switch, arcade-sets, hardware-compare, numeric-prefixes,
patches, save-convert. Their plan ids are random and each entry carries its card.

Temp folders: portmaster-install and unpack-games use the computer's temp folder for scratch files; each job makes
its own folder, so two jobs don't share one.

Other shared state fixed here:
- `written-log`: the note queue was one global list; a flush took every note and dropped the other card's. A flush now
  takes only its own card's notes. Writes to one log file are queued, because two cards with the same partition sizes
  share one log.
- Tool runs (`running`, progress, cancel) are keyed by tool and card. The window filters progress by card.

Not done: a card's background copy checks for work on its own card at each step, so a change that starts in the
middle of a step can still overlap that step (as before). Read-only tools hold no claim.
