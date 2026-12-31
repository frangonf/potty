import { copyGuestAssets, copyPreviewAssets } from '@potty/session/assets'
import { join } from 'node:path'
export {
  buildDiskPlan,
  buildReviewWarm,
  splitReviewWarm,
} from '@potty/session/build'

export async function install(directory, hostOrigin) {
  await copyGuestAssets(join(directory, 'host/potty'))
  await copyPreviewAssets(join(directory, 'preview'), { hostOrigin })
}
