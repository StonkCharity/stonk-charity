/** Opens the connect dialog from anywhere (the header owns it). */
const EVENT = 'stonkcharity:open-picker'
export const openWalletPicker = () => window.dispatchEvent(new Event(EVENT))
export function onOpenPicker(fn: () => void): () => void {
  window.addEventListener(EVENT, fn)
  return () => window.removeEventListener(EVENT, fn)
}
