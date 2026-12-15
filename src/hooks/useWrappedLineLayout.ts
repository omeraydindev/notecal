import { useState, useEffect, useMemo } from 'react';
import { EditorView } from '@codemirror/view';

/** Where each document line starts in the editor (px from the top of the content), and the content height. */
export interface WrappedLineLayout {
  tops: number[];
  height: number;
}

type SetLayout = (update: (prev: WrappedLineLayout | null) => WrappedLineLayout | null) => void;

interface LayoutScheduler {
  /** Latest settings and state setter; called from an effect, never during render. */
  configure(wordWrap: boolean, setLayout: SetLayout): void;
  /** Re-reads `view`'s layout on the next frame (at most once per frame). */
  schedule(view: EditorView): void;
  cancel(): void;
}

const sameLayout = (a: WrappedLineLayout, b: WrappedLineLayout) =>
  a.height === b.height && a.tops.length === b.tops.length && a.tops.every((top, i) => top === b.tops[i]);

/**
 * Plain closure rather than refs, so the editor's update listener can reach the latest
 * settings without React treating it as a ref read during render.
 */
function createLayoutScheduler(): LayoutScheduler {
  let wordWrap = false;
  let setLayout: SetLayout | null = null;
  let frame = 0;

  const measure = (view: EditorView) => {
    if (!setLayout) return;
    if (!wordWrap) {
      setLayout((prev) => (prev ? null : prev));
      return;
    }
    const { doc } = view.state;
    const tops = new Array<number>(doc.lines);
    for (let i = 1; i <= doc.lines; i++) tops[i - 1] = view.lineBlockAt(doc.line(i).from).top;
    const next = { tops, height: view.lineBlockAt(doc.length).bottom };
    setLayout((prev) => (prev && sameLayout(prev, next) ? prev : next));
  };

  return {
    configure(nextWordWrap, nextSetLayout) {
      wordWrap = nextWordWrap;
      setLayout = nextSetLayout;
    },
    // Scrolling fires a height change for every batch of newly rendered lines; once per frame is enough.
    schedule(view) {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => measure(view));
    },
    cancel() {
      cancelAnimationFrame(frame);
    },
  };
}

/**
 * With word wrap on, the results panel places each result at its line's top as CodeMirror lays
 * it out (`lineBlockAt`), so results stay beside their lines however many rows a line wraps to.
 *
 * Read from CodeMirror's height map, never by measuring `.cm-line` elements: CodeMirror only
 * renders lines near the viewport. Off-screen lines are estimated (a stretch of lines shares an
 * average height), but the editor's own scroll height uses the same numbers, so the panel stays
 * the editor's height, and lines are measured exactly once they scroll into view, which fires
 * a height change and a re-read here. Counting whole rows per line instead (the earlier design)
 * drifted, since rounding those fractional averages accumulates.
 *
 * Returns null when word wrap is off (every line is one row; the panel uses fixed rows), plus
 * `heightListener`, an editor extension that must be in the editor's extensions.
 */
export function useWrappedLineLayout(wordWrap: boolean, view: EditorView | null) {
  const [layout, setLayout] = useState<WrappedLineLayout | null>(null);
  const [scheduler] = useState(createLayoutScheduler);

  const heightListener = useMemo(
    () => EditorView.updateListener.of((update) => {
      if (update.heightChanged || update.geometryChanged || update.docChanged) scheduler.schedule(update.view);
    }),
    [scheduler],
  );

  useEffect(() => {
    scheduler.configure(wordWrap, setLayout);
    if (view) scheduler.schedule(view);
    return () => scheduler.cancel();
  }, [scheduler, view, wordWrap]);

  return { wrappedLayout: wordWrap ? layout : null, heightListener };
}
