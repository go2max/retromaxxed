// A pretend emulator core for tests. It is NOT an emulator. The game "bytes" are a text line that says
// how the fake game behaves, for example "SIMGAME good" or "SIMGAME hang:1800".
// Each frame, step() returns a picture, a sound and a game state as bytes. Same input, same output.

import { readFileSync } from 'node:fs'

function bytesOfNumber(n) {
  const b = new Uint8Array(8)
  let x = BigInt(n)
  for (let i = 0; i < 8; i++) {
    b[i] = Number(x & 0xffn)
    x >>= 8n
  }
  return b
}

function noise(seed) {
  // Small linear congruential generator. Same seed, same bytes.
  const out = new Uint8Array(8)
  let s = BigInt(seed) * 6364136223846793005n + 1442695040888963407n
  for (let i = 0; i < 8; i++) {
    s = (s * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n)
    out[i] = Number(s >> 56n)
  }
  return out
}

export function createCore(gameBytes) {
  const text = new TextDecoder().decode(gameBytes).split('\n')[0] ?? ''
  const m = /^SIMGAME (\S+)/.exec(text)
  const mode = m ? m[1] : 'bad'
  const [kind, arg] = mode.split(':')
  const N = Number(arg)
  let frame = 0
  let picture = 0
  let sound = 0
  let state = 0
  let noisePicture = null
  let progress = 0
  const seq = arg && kind === 'wait' ? arg.split(',') : []
  const zero = new Uint8Array(8)

  return {
    step(presses) {
      const f = frame++
      if (kind === 'bad') throw new Error('bad fake game')
      if (kind === 'crash' && f === N) throw new Error('fake crash')
      if (kind === 'spin' && f === N) {
        // Never returns. The parent must stop it.
        for (;;) {
          /* spin */
        }
      }
      if (kind === 'snoop') {
        // Tries to read a file it was not given. Must fail under the engine's permissions.
        let read = true
        try {
          readFileSync('/etc/hostname')
        } catch {
          read = false
        }
        if (read) throw new Error('file read was allowed')
      }
      if (kind === 'nonsense') return { picture: 'not bytes', sound: zero, state: zero }

      if (kind === 'good' || kind === 'crash' || kind === 'spin') {
        picture = f
        sound = f
        state = f
      } else if (kind === 'hang') {
        if (f < N) {
          picture = f
          sound = f
          state = f
        }
      } else if (kind === 'garbage') {
        if (f < N) {
          picture = f
          sound = f
          state = f
        } else {
          // Picture noise changes every frame, but presses do nothing and the game state stays still.
          noisePicture = noise(f)
        }
      } else if (kind === 'menu') {
        // A still menu: the picture only moves when a button is pressed.
        for (const p of presses) if (p.down) state++
        picture = state
        sound = 0
      } else if (kind === 'wait') {
        // Needs the button sequence (for example UP,DOWN,A) before the game goes on.
        for (const p of presses) {
          if (p.down && progress < seq.length && p.button === seq[progress]) {
            progress++
            state++
          }
        }
        if (progress >= seq.length) {
          state = 1000 + f
          picture = state
          sound = state
        } else {
          picture = progress
          sound = 0
        }
      }
      const pic = noisePicture ?? bytesOfNumber(picture)
      noisePicture = null
      return { picture: pic, sound: bytesOfNumber(sound), state: bytesOfNumber(state) }
    },
  }
}
