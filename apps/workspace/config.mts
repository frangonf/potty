// Build-time settings for a trusted deployment. Never commit credentials.

export const guestOptions: import('@potty/session/guest').GuestOptions = {}

export const tools: import('./types.ts').Tool[] = []

export const pairing: boolean = false
