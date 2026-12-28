import { nanoid } from 'nanoid'
import { SVGPathData } from 'svg-pathdata'
import {
  compileAnimationSteps,
  createAnimationTimelineFromLegacy,
  timelineTargetKey,
  type TimelineAnimation,
  type TimelineTrigger,
} from '@pptist/presentation-core'
import type { PPTAnimation, PPTElement, Slide } from '@/types/slides'
import { getElementRange, getLineElementPath } from './element'

export interface FormatedAnimation {
  animations: PPTAnimation[]
  autoNext: boolean
}

// 与本机画布和正式播放器的组合容器一致，保留旧文稿中成员不连续的组合。
export const getAnimationGroups = (elements: PPTElement[]) => {
  const groups = new Map<string, PPTElement[]>()
  for (const element of elements) {
    if (!element.groupId) continue
    const members = groups.get(element.groupId) || []
    members.push(element)
    groups.set(element.groupId, members)
  }
  return groups
}

export const getSlideAnimations = (slide?: Slide) => {
  if (!slide?.animations?.length) return []
  const ids = new Set(slide.elements.map(el => el.id))
  const groups = getAnimationGroups(slide.elements)
  return slide.animations.filter(item => item.target?.groupId
    ? groups.has(item.target.groupId)
    : ids.has(item.elId))
}

export const formatAnimations = (animations: PPTAnimation[]): FormatedAnimation[] => {
  const triggerOf = (animation: PPTAnimation): TimelineTrigger => {
    if (animation.trigger === 'meantime') return 'withPrevious'
    if (animation.trigger === 'auto') return 'afterPrevious'
    return 'click'
  }
  return compileAnimationSteps(animations, triggerOf, animation => timelineTargetKey({
    ...animation.target,
    elementId: animation.target?.groupId ? undefined : animation.elId,
  })).map(step => ({ animations: step.animations, autoNext: step.autoAdvance }))
}

// 不改动未编辑的来源信息。替换效果、调整顺序和删除动画时，保留仅出现在导入时间线中的条目。
export const animationUpdate = (slide: Slide, animations: PPTAnimation[]) => {
  const existing = slide.animationTimeline?.animations || []
  const byId = new Map(existing.map(item => [item.id, item]))
  const previous = new Map(slide.animations?.map(item => [item.id, item]))
  const edits = animations.map(animation => {
    const original = byId.get(animation.id)
    const old = previous.get(animation.id)
    if (original && old === animation) return original
    const generated = createAnimationTimelineFromLegacy([animation]).animations[0]
    const target = { ...original?.target, ...generated.target }
    const scoped = target.paragraphRange || target.characterRange || target.paragraphIndex !== undefined
    // 只改时间或目标时，保留 PPTX 中精确的角度、比例和兼容性等参数。
    const unchangedEffect = old && old.effect === animation.effect && old.type === animation.type &&
      old.direction === animation.direction && old.motionPath === animation.motionPath
    const effect = original && unchangedEffect ? original.effect : {
      ...original?.effect,
      ...generated.effect,
      compatibility: generated.effect.canonical && scoped ? 'approximate' as const : generated.effect.compatibility,
    }
    return {
      ...original,
      ...generated,
      target,
      timing: { ...original?.timing, ...generated.timing },
      effect,
    }
  })
  const activeIds = new Set(animations.map(item => item.id))
  const timeline: TimelineAnimation[] = []
  let index = 0
  for (const item of existing) {
    if (activeIds.has(item.id)) timeline.push(edits[index++])
    else if (!previous.has(item.id)) timeline.push(item)
  }
  timeline.push(...edits.slice(index))
  return { animations, animationTimeline: { version: 1 as const, animations: timeline } }
}

export const getAnimationConflict = (slide: Slide, ids: string[], groupId?: string) => {
  const animations = getSlideAnimations(slide)
  if (groupId) {
    const members = new Set(slide.elements.filter(el => el.groupId === groupId).map(el => el.id))
    if (animations.some(item => !item.target?.groupId && members.has(item.elId))) {
      return '组内成员已有动画，无法为组合添加动画。'
    }
  }
  else {
    const groups = new Set(slide.elements.filter(el => ids.includes(el.id)).map(el => el.groupId))
    if (animations.some(item => item.target?.groupId && groups.has(item.target.groupId))) {
      return '组合已有整体动画，无法为成员添加动画。'
    }
  }
  return ''
}

// 组合、解组和删除都要保留只有时间线能描述的导入动画，除非其实际目标已移除。
export const animationsForElements = (slide: Slide, elements: PPTElement[]) => {
  const ids = new Set(elements.map(el => el.id))
  const groups = getAnimationGroups(elements)
  const timeline = slide.animationTimeline
  const animations = slide.animations?.filter(item => item.target?.groupId
    ? groups.has(item.target.groupId)
    : ids.has(item.elId))
  const animationTimeline = timeline ? {
    ...timeline,
    animations: timeline.animations.filter(({ target }) => {
      if (target.groupId) return groups.has(target.groupId)
      return !target.elementId || ids.has(target.elementId)
    }),
  } : undefined
  return { animations, animationTimeline }
}

export const ungroupSingleMembers = (elements: PPTElement[]) => {
  const groups = getAnimationGroups(elements)
  return elements.map(element => {
    if (!element.groupId || groups.get(element.groupId)?.length !== 1) return element
    const member = { ...element }
    delete member.groupId
    return member
  })
}

// 计算动画自身的变换范围；有折点或曲率的线条不能只取两个端点。
export const getAnimationGroupRange = (members: PPTElement[], tableHeights?: Map<string, number>) => {
  const ranges = members.map(el => {
    if (el.type === 'line') {
      const { minX, maxX, minY, maxY } = new SVGPathData(getLineElementPath(el)).getBounds()
      return { minX: el.left + minX, maxX: el.left + maxX, minY: el.top + minY, maxY: el.top + maxY }
    }
    if (el.type === 'table') return getElementRange({ ...el, height: tableHeights?.get(el.id) ?? el.height })
    return getElementRange(el)
  })
  return {
    minX: Math.min(...ranges.map(range => range.minX)), maxX: Math.max(...ranges.map(range => range.maxX)),
    minY: Math.min(...ranges.map(range => range.minY)), maxY: Math.max(...ranges.map(range => range.maxY)),
  }
}

// 复制时同时携带编辑器的可编辑动画和正式时间线的导入元数据。
export interface CopiedGroupAnimation {
  timeline: TimelineAnimation
  animation?: PPTAnimation
}

export const getCopiedGroupAnimations = (slide: Slide, elements: PPTElement[]): CopiedGroupAnimation[] => {
  const ids = new Set(elements.map(el => el.id))
  const groups = getAnimationGroups(slide.elements)
  const timeline = slide.animationTimeline || createAnimationTimelineFromLegacy(slide.animations)
  const byId = new Map(slide.animations?.map(item => [item.id, item]))
  return timeline.animations.flatMap(item => {
    const members = item.target.groupId && groups.get(item.target.groupId)
    if (!members || members.length < 2 || !members.every(member => ids.has(member.id))) return []
    return [{ timeline: item, animation: byId.get(item.id) }]
  })
}

export const copyGroupAnimations = (
  copies: CopiedGroupAnimation[],
  groupIdMap: Record<string, string>,
  slide: Slide,
): Pick<Slide, 'animations' | 'animationTimeline'> => {
  const additions: PPTAnimation[] = []
  const steps: TimelineAnimation[] = []
  for (const { animation, timeline } of copies) {
    const groupId = timeline?.target?.groupId && groupIdMap[timeline.target.groupId]
    if (!groupId) continue
    const id = nanoid(10)
    const target = { ...timeline.target, groupId, elementId: undefined }
    steps.push({ ...timeline, id, target })
    if (animation) {
      additions.push({ ...animation, id, elId: groupId, target: { ...animation.target, groupId, elementId: undefined } })
    }
  }
  if (!steps.length) return {}
  const current = slide.animationTimeline || createAnimationTimelineFromLegacy(slide.animations)
  return {
    animations: [...(slide.animations || []), ...additions],
    animationTimeline: { ...current, animations: [...current.animations, ...steps] },
  }
}
