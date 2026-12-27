/** True when the element accepts typed text (so Space and paste belong to it). */
export function isTextField(el: Element | null | undefined): boolean {
  if (!el || !(el instanceof HTMLElement)) return false
  if (el.isContentEditable) return true
  const tag = el.tagName
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag !== 'INPUT') return false
  const type = (el as HTMLInputElement).type
  return !['button', 'checkbox', 'radio', 'range', 'submit', 'reset', 'file', 'color', 'image'].includes(type)
}

/** onError handler: hide an image that failed to load so the placeholder background shows instead. */
export function hideBrokenImage(e: { currentTarget: HTMLImageElement }): void {
  e.currentTarget.style.visibility = 'hidden'
}
