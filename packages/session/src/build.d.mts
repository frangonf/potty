import type { ReviewMetadata } from '../dist/review-schema.mjs'
export type { ReviewMetadata }

/** First-use order. Each pair is an aligned image byte offset and length. */
export type ReviewProfile = {
  readonly bytes: number
  readonly sha256: string
  readonly ranges: readonly (readonly [number, number])[]
}

import type { ReviewDisk } from '../dist/review-disk-plan.mjs'
export type { ReviewDisk }

/** Package an existing CI output directory. No project commands are executed. */
export declare function packReview(directory: string): Uint8Array<ArrayBuffer>
export declare function inspectReview(bytes: Uint8Array): {
  version: 1
  runtime: 'node' | 'fastapi'
  services: string[]
}
/** Validate canonical publication fields. The publisher supplies their authority. */
export declare function reviewMetadata(
  value: unknown,
  now?: number,
): ReviewMetadata
/** Public cache hint only. Absent for private or small artifacts. */
export declare function buildReviewLayer(
  id: string,
  metadata: ReviewMetadata,
  bytes: Uint8Array,
): Uint8Array<ArrayBuffer> | undefined
/** Use a trusted installer path and an optional profile bound to this exact image. */
export declare function buildDiskPlan(
  image: Uint8Array,
  url: string,
  profile?: ReviewProfile,
): ReviewDisk
/** Build the optional pack from the original disk plan before attaching a template. */
export declare function buildReviewWarm(
  image: Uint8Array,
  disk: ReviewDisk,
  url?: string,
  memoryMiB?: number,
):
  | {
      template: NonNullable<ReviewDisk['template']>
      bytes: Uint8Array<ArrayBuffer>
    }
  | undefined
/** Partition a verified pack using the original disk plan before attaching a template. */
export declare function splitReviewWarm(
  disk: ReviewDisk,
  pack: NonNullable<ReturnType<typeof buildReviewWarm>>,
): {
  segments: NonNullable<ReviewDisk['segments']>
  files: { url: string; bytes: Uint8Array<ArrayBuffer> }[]
}
