export type MediaKind = 'image' | 'svg' | 'audio' | 'video' | 'poster'

export interface MediaAsset {
  path: string
  publicUrl: string
  size: number
  mimeType: string
  extension: string
  originalName: string
  optimization?: {
    converted: boolean
    reason?: string
    originalSize: number
    size: number
    width: number
    height: number
  }
}

export interface MediaUploadProgress {
  loaded: number
  total: number
  percentage: number
}
