// Enforced before crossing the preview origin and again in the guest worker.
export const MAX_ACTIVE = 16
export const MAX_WAITING = 256
export const MAX_BODY = 8 * 1024 * 1024
export const BODY_BUDGET = 4 * MAX_BODY
export const IDLE = 60000

// Keep the build-time trace and the read-only app disk aligned.
export const IMAGE_BLOCK = 4096
export const IMAGE_REQUEST = 524_288 // 512 KiB
