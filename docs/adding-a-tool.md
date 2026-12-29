# Adding a tool

A tool is one entry in the app's **Tools** tab. Each has its own files, so people can work on different tools at the same time.

| File | What goes in it |
|---|---|
| `src/core/<name>.ts` | The work itself. Plain TypeScript, no Electron, easy to test. |
| `test/<name>.test.ts` | Its tests. |
| `src/main/tools/<name>.ts` | `export const tool: MainTool`, joining the work to the window. Check everything the window sends. |
| `src/renderer/src/tools/<name>/tool.tsx` | `export const tool: ToolScreen`, with the screen. Extra files and a `tool.css` can sit beside it. |

Nothing needs registering: the app finds the files itself. Don't edit shared files such as `src/main/index.ts` for a tool.

## Rules

- Follow the safety rules in [CONTRIBUTING.md](../CONTRIBUTING.md). Show what will change before changing it.
- Change the card only inside `context.change(...)`, and call `context.record(...)` afterwards.
- Move or edit files through `src/core/changes.ts`, so History can undo it. Never delete.
- Never send a computer path to the window, or take one from it.
- Use the app's existing styles, plain words, and controls that work with a keyboard.
