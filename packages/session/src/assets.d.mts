/** Node only. Install the guest worker, WASM and notices into a new directory under an existing parent. */
export declare function copyGuestAssets(destination: string): Promise<void>
/** Node only. Display isolation headers for every installed route. Add the route's Content-Type separately. */
export declare function previewHeaders(options: { hostOrigin: string }): {
  'Referrer-Policy': string
  'Permissions-Policy': string
  'X-Content-Type-Options': string
  'X-DNS-Prefetch-Control': string
  'Content-Security-Policy': string
}
/** Node only. Install the separate preview site for one trusted embedding origin. */
export declare function copyPreviewAssets(
  destination: string,
  options: { hostOrigin: string },
): Promise<void>
