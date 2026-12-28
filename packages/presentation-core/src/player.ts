import type { AnimationTimeline, TimelineAnimation, TimelineTarget, TimelineTrigger } from './types'

export interface AnimationStep<T> {
  animations: T[]
  autoAdvance: boolean
}

export type TimelineStep = AnimationStep<TimelineAnimation>

export interface SlideEntryAnimationPlan {
  phase: 'withTransition' | 'afterTransition'
  steps: TimelineStep[]
}

export const timelineTargetKey = (target: TimelineTarget) => {
  const element = target.groupId || target.elementId || target.sourceShapeId
  if (!element) return undefined
  const paragraph = target.paragraphRange
    ? `${target.paragraphRange.start}:${target.paragraphRange.end}`
    : target.paragraphIndex === undefined ? '*' : `${target.paragraphIndex}:${target.paragraphIndex}`
  const character = target.characterRange
    ? `${target.characterRange.start}:${target.characterRange.end}`
    : '*'
  const widgetPart = target.widgetPart ? `|w:${JSON.stringify(target.widgetPart)}` : ''
  return `${element}|p:${paragraph}|c:${character}${widgetPart}`
}

export interface PlayableSlide {
  id: string
  hidden?: boolean
  animationTimeline?: AnimationTimeline
}

// Keep physical page numbers stable for links, saved cursors and annotations.
export const findVisibleSlideIndex = (slides: readonly { hidden?: boolean }[], from: number, step: 1 | -1) => {
  for (let i = from + step; i >= 0 && i < slides.length; i += step) {
    if (!slides[i].hidden) return i
  }
  return -1
}

const clampIndex = (index: number, max: number) =>
  Math.min(Math.max(Math.trunc(index) || 0, 0), Math.max(0, max))

export type PlayerAction =
  | { type: 'animations'; slideIndex: number; stepIndex: number; direction: 'forward' | 'backward'; step: TimelineStep }
  | { type: 'slide'; slideIndex: number }
  | { type: 'start' }
  | { type: 'end' }

/**
 * Compiles PowerPoint's On Click / With Previous / After Previous rules into
 * renderer-neutral playback steps. targetKey prevents two simultaneous
 * effects from fighting over the same target; the later effect wins.
 */
export const compileAnimationSteps = <T>(
  animations: readonly T[],
  triggerOf: (animation: T) => TimelineTrigger,
  targetKey?: (animation: T) => string | undefined,
): AnimationStep<T>[] => {
  const steps: AnimationStep<T>[] = []
  for (const animation of animations) {
    const trigger = triggerOf(animation)
    if (trigger === 'withPrevious' && steps.length) {
      steps[steps.length - 1].animations.push(animation)
      continue
    }

    if ((trigger === 'afterPrevious' || trigger === 'auto') && steps.length) {
      steps[steps.length - 1].autoAdvance = true
    }
    steps.push({ animations: [animation], autoAdvance: false })
  }
  if (targetKey) {
    // Scan backwards so the latest effect wins at its original position.
    // Single-action steps need no key allocation.
    for (const { animations: group } of steps) {
      if (group.length < 2) continue
      const seen = new Set<string>()
      let write = group.length
      for (let i = group.length - 1; i >= 0; i--) {
        const key = targetKey(group[i])
        if (key && seen.has(key)) continue
        if (key) seen.add(key)
        group[--write] = group[i]
      }
      if (write) group.splice(0, write)
    }
  }
  return steps
}

export const compileTimeline = (timeline?: AnimationTimeline): TimelineStep[] => {
  if (!timeline) return []
  return compileAnimationSteps(
    timeline.animations,
    animation => animation.timing.trigger,
    animation => timelineTargetKey(animation.target),
  )
}

/**
 * Framework-independent navigation and animation cursor. Renderers decide how
 * to execute returned actions; Vue, React, or a Web Component can share it.
 */
export class PresentationPlayerController<T extends PlayableSlide = PlayableSlide> {
  private slides: T[] = []
  private _slideIndex = 0
  private _stepIndex = 0

  // A loaded deck is a snapshot. Reload after editing timing/targets in place.
  private compiled = new WeakMap<TimelineAnimation[], { count: number; steps: TimelineStep[] }>()

  get currentSteps(): readonly TimelineStep[] {
    const timeline = this.currentSlide?.animationTimeline
    if (!timeline) return []
    const items = timeline.animations
    const cached = this.compiled.get(items)
    if (cached && cached.count === items.length) return cached.steps
    const steps = compileTimeline(timeline)
    this.compiled.set(items, { count: items.length, steps })
    return steps
  }

  get slideIndex() {
    return this._slideIndex
  }

  get stepIndex() {
    return this._stepIndex
  }

  get currentSlide() {
    return this.slides[this._slideIndex]
  }

  load(slides: T[], startIndex?: number) {
    this.compiled = new WeakMap()
    this.slides = slides
    const start = startIndex ?? findVisibleSlideIndex(slides, -1, 1)
    this._slideIndex = clampIndex(start, slides.length - 1)
    this._stepIndex = 0
  }

  goTo(slideIndex: number): PlayerAction {
    if (!this.slides.length) return { type: 'end' }
    this._slideIndex = clampIndex(slideIndex, this.slides.length - 1)
    this._stepIndex = 0
    return { type: 'slide', slideIndex: this._slideIndex }
  }

  /**
   * Restore a deterministic playback cursor without running animations. This
   * is used by presenter/audience hand-off and by hosts that persist progress.
   */
  seek(slideIndex: number, stepIndex = 0): PlayerAction {
    const action = this.goTo(slideIndex)
    if (action.type !== 'slide' || !this.currentSlide) return action
    const stepCount = this.currentSteps.length
    this._stepIndex = clampIndex(stepIndex, stepCount)
    return action
  }

  /**
   * Consume the automatic animation chain at the beginning of a newly entered
   * slide. PowerPoint treats the slide transition as the previous event for
   * the first animation: With Previous overlaps it, After Previous waits for
   * it, and On Click remains pending.
   */
  consumeSlideEntryAnimations(): SlideEntryAnimationPlan | undefined {
    if (!this.currentSlide || this._stepIndex !== 0) return undefined
    const steps = this.currentSteps
    const first = steps[0]?.animations[0]
    if (!first || first.timing.trigger === 'click') return undefined

    const automaticSteps: TimelineStep[] = []
    let index = 0
    do {
      automaticSteps.push(steps[index])
      this._stepIndex += 1
      index += 1
    } while (index < steps.length && steps[index - 1].autoAdvance)

    return {
      phase: first.timing.trigger === 'withPrevious' ? 'withTransition' : 'afterTransition',
      steps: automaticSteps,
    }
  }

  next(): PlayerAction {
    if (!this.currentSlide) return { type: 'end' }
    const steps = this.currentSteps
    if (this._stepIndex < steps.length) {
      const stepIndex = this._stepIndex++
      return { type: 'animations', slideIndex: this._slideIndex, stepIndex, direction: 'forward', step: steps[stepIndex] }
    }
    const next = findVisibleSlideIndex(this.slides, this._slideIndex, 1)
    if (next === -1) return { type: 'end' }
    this._slideIndex = next
    this._stepIndex = 0
    return { type: 'slide', slideIndex: this._slideIndex }
  }

  previous(): PlayerAction {
    if (!this.currentSlide) return { type: 'start' }
    this._stepIndex = Math.min(this._stepIndex, this.currentSteps.length)
    if (this._stepIndex > 0) {
      this._stepIndex--
      return {
        type: 'animations',
        slideIndex: this._slideIndex,
        stepIndex: this._stepIndex,
        direction: 'backward',
        step: this.currentSteps[this._stepIndex],
      }
    }
    const previous = findVisibleSlideIndex(this.slides, this._slideIndex, -1)
    if (previous === -1) return { type: 'start' }
    this._slideIndex = previous
    this._stepIndex = this.currentSteps.length
    return { type: 'slide', slideIndex: this._slideIndex }
  }
}
