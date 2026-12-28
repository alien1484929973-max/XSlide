import { defineStore } from 'pinia'

export interface ScreenState {
  screening: boolean
  stepIndex: number
}

export const useScreenStore = defineStore('screen', {
  state: (): ScreenState => ({
    stepIndex: 0,
    screening: false, // 是否进入放映状态
  }),

  actions: {
    setScreening(screening: boolean) {
      if (screening !== this.screening) this.stepIndex = 0
      this.screening = screening
    },
  },
})
