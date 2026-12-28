import { jsonrepair } from 'jsonrepair'
import type { AIPPTSlide } from '@/types/AIPPT'

// Transport chunks can split both JSONL records and multibyte characters.
export const readTemplateStream = async (response: Response, update?: (text: string) => void) => {
  if (!response?.ok || !response.body) throw new Error('模板服务未返回有效内容')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      text += decoder.decode(value, { stream: !done })
      update?.(text)
      if (done) return text
    }
  }
  finally {
    reader.releaseLock()
  }
}

export const parseTemplateSlides = (text: string): AIPPTSlide[] => {
  const slides: AIPPTSlide[] = []
  for (const line of text.split(/\r?\n/)) {
    const raw = line.trim().replace(/^```(?:jsonl?)?/i, '').replace(/```$/, '').trim()
    if (!raw) continue
    const slide: AIPPTSlide = JSON.parse(jsonrepair(raw))
    if (!['cover', 'contents', 'transition', 'content', 'end'].includes(slide?.type) ||
        (slide.type !== 'end' && !slide.data) ||
        ((slide.type === 'contents' || slide.type === 'content') && !Array.isArray(slide.data.items))) {
      throw new Error('幻灯片数据不完整')
    }
    slides.push(slide)
  }
  if (!slides.length) throw new Error('没有生成幻灯片')
  return slides
}
