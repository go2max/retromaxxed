import { app } from 'electron'

/** The My cards folder: one place, so the card history can read the same records without loading the My cards tool. */
export const DIR = (): string => `${app.getPath('userData')}/my-cards`
