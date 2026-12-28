// Old host styles and automation can target the same nodes without a second
// stylesheet, duplicate wrappers or a mutation observer.
export const playerClass = (name: string) => `xslide-player-${name} pptist-player-${name}`

export const setPlayerData = (node: HTMLElement, name: string, value: string) => {
  node.setAttribute(`data-xslide-${name}`, value)
  node.setAttribute(`data-pptist-${name}`, value)
}

export const INTERACTIVE_SELECTOR = [
  'a,button,input,select,textarea,[contenteditable="true"],video,audio',
  '.xslide-player-link,[data-xslide-no-advance],[data-xslide-interactive]',
  '.pptist-player-link,[data-pptist-no-advance],[data-pptist-interactive]',
].join(',')
