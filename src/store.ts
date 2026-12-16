import { atomWithStorage, createJSONStorage, unstable_withStorageValidator as withStorageValidator } from 'jotai/utils';
import { atom } from 'jotai';
import type { StoredTabsState, MathInstance } from './types';
import { TABS_STORAGE_KEY, INITIAL_TEXT } from './constants';
import { createTab, normalizeTabsState } from './tabUtils';

const isValidTabsState = (v: unknown): v is StoredTabsState =>
  normalizeTabsState(v) !== null;

const defaultTabsState = (): StoredTabsState => {
  const tab = createTab(INITIAL_TEXT, 'New Note');
  return { tabs: [tab], activeTabId: tab.id, updatedAt: Date.now() };
};

export const tabsAtom = atomWithStorage<StoredTabsState>(
  TABS_STORAGE_KEY,
  defaultTabsState(),
  withStorageValidator(isValidTabsState)(createJSONStorage(() => localStorage)),
  { getOnInit: true },
);

/**
 * The note tab open in this browser tab. sessionStorage is per browser tab
 * (survives reloads, never shared with other windows), so two windows can show
 * different notes while the notes themselves stay shared through tabsAtom's
 * localStorage. tabsAtom.activeTabId stays as the tab used last in any window:
 * new windows start there, and it's the fallback when this window's tab is gone.
 */
export const windowActiveTabIdAtom = atomWithStorage<string | null>(
  'notecal-activeTab',
  null,
  createJSONStorage(() => sessionStorage),
  { getOnInit: true },
);

const defaultFontSize = typeof window !== 'undefined' && window.innerWidth < 768 ? 12 : 16;

const isValidFontSize = (v: unknown): v is number =>
  typeof v === 'number' && !isNaN(v) && v >= 10 && v <= 32;

export const fontSizeAtom = atomWithStorage<number>(
  'notecal-fontSize',
  defaultFontSize,
  withStorageValidator(isValidFontSize)(createJSONStorage(() => localStorage)),
  { getOnInit: true },
);

export const wordWrapAtom = atomWithStorage<boolean>('notecal-wordWrap', false, undefined, { getOnInit: true });

/** Whether this window shows the AI chat (per browser tab, like the open note). */
export const chatOpenAtom = atomWithStorage<boolean>('notecal-chatOpen', false, createJSONStorage(() => sessionStorage), {
  getOnInit: true,
});

/** Opt-in for exposing notes to in-browser AI agents via WebMCP (off by default). */
export const webMcpEnabledAtom = atomWithStorage<boolean>('notecal-webmcp', false, undefined, { getOnInit: true });

/** Opt-in for the AI assistant (header button + panel), off by default like other Beta features. */
export const aiChatEnabledAtom = atomWithStorage<boolean>('notecal-ai-chat', false, undefined, { getOnInit: true });

export const mathAtom = atom<MathInstance | null>(null);
