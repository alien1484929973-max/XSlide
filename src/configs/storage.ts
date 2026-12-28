export const LOCALSTORAGE_KEY_DISCARDED_DB = 'XSLIDE_DISCARDED_DB'

export const isLocalEditor = () => {
  const mode = document.querySelector('meta[name="xslide-mode"]') ?? document.querySelector('meta[name="pptist-mode"]')
  return mode?.getAttribute('content') === 'local'
}

export const discardedSessionIds = () => {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(LOCALSTORAGE_KEY_DISCARDED_DB) || '[]')
    return Array.isArray(data) ? data.filter((id): id is string => typeof id === 'string') : []
  }
  catch {
    return []
  }
}

export const isDiscardedSnapshot = (name: string, discarded: Set<string>, now: number) => {
  const session = /^XSlide_([A-Za-z0-9_-]{10})_(\d{13})$/.exec(name)
  return !!session && (discarded.has(session[1]) || now - Number(session[2]) >= 12 * 60 * 60 * 1000)
}
