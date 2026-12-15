import { useEffect } from 'react';

/**
 * Runs `action` when `element` is tapped, without taking focus from the editor, so the
 * on-screen keyboard stays open (editor toolbar buttons like undo/redo).
 *
 * iOS (every iPhone browser, since they all use WebKit) dismisses the keyboard when a tap lands
 * on anything not editable; preventing pointerdown doesn't stop it, only preventing touchstart
 * does. That also suppresses the click, so the action runs on touchend instead, if the finger
 * lifted inside the element. React registers touch listeners as passive (they can't
 * preventDefault), hence native listeners. Mouse and pen still use the element's onClick.
 */
export function useTapWithoutBlur(element: HTMLElement | null, action: () => void) {
  useEffect(() => {
    if (!element) return;
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 1) e.preventDefault();
    };
    const onTouchEnd = (e: TouchEvent) => {
      const touch = e.changedTouches[0];
      if (!touch || e.touches.length > 0) return;
      e.preventDefault();
      const rect = element.getBoundingClientRect();
      const inside = touch.clientX >= rect.left && touch.clientX <= rect.right
        && touch.clientY >= rect.top && touch.clientY <= rect.bottom;
      if (inside && !(element instanceof HTMLButtonElement && element.disabled)) action();
    };
    element.addEventListener('touchstart', onTouchStart, { passive: false });
    element.addEventListener('touchend', onTouchEnd, { passive: false });
    return () => {
      element.removeEventListener('touchstart', onTouchStart);
      element.removeEventListener('touchend', onTouchEnd);
    };
  }, [element, action]);
}
