import { nanoid } from 'nanoid'

// One channel per presentation session. Switching presenter layouts reuses it.
let sessionId = ''
export const startPresentationSession = () => {
  const params = new URLSearchParams(window.location.search)
  sessionId = params.get('mode') === 'audience' ? params.get('session') || nanoid() : nanoid()
}

export const audienceChannel = () => `xslide-audience-${sessionId}`

export const openAudienceWindow = () => {
  const url = new URL(window.location.href)
  url.searchParams.set('mode', 'audience')
  url.searchParams.set('session', sessionId)
  return window.open(url.toString(), audienceChannel(), 'popup')
}
