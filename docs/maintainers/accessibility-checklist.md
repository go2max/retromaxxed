# Accessibility checklist

Run the automatic walk first, then the manual steps below with a real screen reader.

## Automatic walk

    npm run build
    node scripts/accessibility-walk.mjs            # on Linux without a display: xvfb-run -a node scripts/accessibility-walk.mjs

It opens the sample card, walks every tab and every tool, and prints one JSON line per finding. It checks
control names, heading order, Tab order and focus rings, Escape and Back, status text, and fit at 640 px and at
200% text. It finds only part of the problems. An empty list does not mean the app is accessible.

## Manual, with NVDA on Windows and VoiceOver on macOS

- [ ] Pick a card, run a backup and preview a clean-up using only the keyboard (Tab, Enter, Escape).
- [ ] Each button, field and table row is read with a clear name.
- [ ] After an action, the result is read out (role "status" or "alert"), not only shown in colour.
- [ ] Pressing Enter several times on a confirm question never starts a flash or a delete.
- [ ] Escape leaves a tool and puts focus back on its "Open" button.
- [ ] The Keyboard shortcuts list matches what the keys do.
- [ ] At 640 px wide and at 200% text, nothing is cut off and nothing scrolls sideways.
