export type ReviewDisk = {
  url: string
  bytes: number
  sha256: string
  /** Ordered contiguous byte lengths and their SHA-256 digests. */
  ranges: [number, string][]
  /** Range indices, in first-use order. */
  prefetch: number[]
  /** Optional verified disk bytes prepared by the trusted image installer. */
  template?: {
    url: string
    bytes: number
    sha256: string
    kernel: string
    image: string
    memoryMiB: number
  }
  /** Alternative to a single template. Each part covers the next count
   * entries in prefetch, with its own URL and decoded SHA-256 digest. */
  segments?: {
    kernel: string
    image: string
    memoryMiB: number
    parts: { url: string; bytes: number; sha256: string; count: number }[]
  }
}
