/** The app's `images` options for `server.tsx`. A build for Duoryn puts them here as they are (`compiler/duoryn/links.ts`). */
import type { ImageOptions } from '#spec'
import { imageOptions } from './index.ts'

export const IMAGES: ImageOptions = imageOptions()
