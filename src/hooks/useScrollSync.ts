import { useEffect, useLayoutEffect, type RefObject } from 'react';

/**
 * Keeps the results panel scrolled with the editor. `scroller` is the current editor's
 * `.cm-scroller` (view.scrollDOM); the editor is remounted per note, so this rebinds then.
 * `renderedResults` (the wrap-adjusted rows the panel shows) re-aligns after the panel's
 * content changes: a position set before the new note's rows rendered gets clamped to the old
 * panel height.
 */
export function useScrollSync(
  scroller: HTMLElement | null,
  resultsRef: RefObject<HTMLDivElement | null>,
  renderedResults: unknown,
) {
  useEffect(() => {
    const resultsPanel = resultsRef.current;
    if (!scroller || !resultsPanel) return;

    const handleEditorScroll = () => {
      if (resultsPanel.scrollTop !== scroller.scrollTop) {
        resultsPanel.scrollTop = scroller.scrollTop;
      }
    };

    const handleResultsScroll = () => {
      // A panel still too short for the editor's position (its rows not rendered or measured
      // yet, e.g. right after a note's scroll position was restored) gets clamped at its
      // bottom; that clamp must not drag the editor back up.
      const pinnedAtBottom = resultsPanel.scrollTop + resultsPanel.clientHeight >= resultsPanel.scrollHeight - 1;
      if (pinnedAtBottom && scroller.scrollTop > resultsPanel.scrollTop) return;
      if (scroller.scrollTop !== resultsPanel.scrollTop) {
        scroller.scrollTop = resultsPanel.scrollTop;
      }
    };

    resultsPanel.scrollTop = scroller.scrollTop;
    scroller.addEventListener('scroll', handleEditorScroll, { passive: true });
    resultsPanel.addEventListener('scroll', handleResultsScroll, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', handleEditorScroll);
      resultsPanel.removeEventListener('scroll', handleResultsScroll);
    };
  }, [scroller, resultsRef]);

  useLayoutEffect(() => {
    const resultsPanel = resultsRef.current;
    if (scroller && resultsPanel && resultsPanel.scrollTop !== scroller.scrollTop) {
      resultsPanel.scrollTop = scroller.scrollTop;
    }
  }, [renderedResults, scroller, resultsRef]);
}
