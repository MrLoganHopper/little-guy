// Keyboard rules for the chat box (pure, unit tested).

/** Enter sends; Shift+Enter makes a new line; Enter while an IME is composing does neither. */
export function isSendKey(e: { key: string; shiftKey: boolean; isComposing?: boolean }): boolean {
  return e.key === 'Enter' && !e.shiftKey && !e.isComposing
}
