// Loaded with NODE_OPTIONS=--import=<this file> in tests only. Makes the app's file calls go through slow-fs.mjs.
import { register } from 'node:module'

register('./hooks.mjs', import.meta.url)
