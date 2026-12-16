import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, useSyncExternalStore, lazy, Suspense, type CSSProperties } from 'react';
import { useAtom, getDefaultStore } from 'jotai';
import { Tooltip } from 'react-tooltip';
import BetaSwitch from './components/BetaSwitch';
import { Calculator, Sun, Moon, Monitor, ZoomIn, ZoomOut, Plus, X, WrapText, MoreHorizontal, Download, Upload, Link, Cloud, CloudCheck, CloudOff, CloudAlert, Bot, Undo2, Redo2, Sparkles, Loader2 } from 'lucide-react';
import type { MathScope, NoteTab, Result, StoredTabsState } from './types';
import CodeMirror from '@uiw/react-codemirror';
import { EditorView, type ViewUpdate } from '@codemirror/view';
import { undo, redo, undoDepth, redoDepth } from '@codemirror/commands';
import { autocompletion } from '@codemirror/autocomplete';
import { mathLanguageExtension } from './mathLanguage';
import { mathDarkTheme, mathLightTheme } from './mathTheme';
import { createTab, getNextNewNoteTitle, getUniqueTitle } from './tabUtils';
import { normalizeLineEndings } from './textDiff';
import {
  getHistoryGeneration,
  historyKeyFor,
  initialEditorState,
  noteEditorExtension,
  resetNoteHistory,
  subscribeHistoryGeneration,
  syncExternalTexts,
  restoreScroll,
} from './noteHistory';
import { clearToast, showToast } from './toast';
import { tabsAtom, windowActiveTabIdAtom, fontSizeAtom, wordWrapAtom, mathAtom, webMcpEnabledAtom, aiChatEnabledAtom, chatOpenAtom } from './store';
import { processLines } from './evalUtils';
import { initMath } from './constants';
import { useMediaQuery } from './hooks/useMediaQuery';
import { useClickOutside } from './hooks/useClickOutside';
import { useCurrencyRates } from './hooks/useCurrencyRates';
import { useAutocomplete } from './hooks/useAutocomplete';
import { useSelectionPopup } from './hooks/useSelectionPopup';
import { useWrappedLineLayout } from './hooks/useWrappedLineLayout';
import { useTabBackup } from './hooks/useTabBackup';
import { useScrollSync } from './hooks/useScrollSync';
import { useCloudSync } from './hooks/useCloudSync';
import { SYNC_AVAILABLE } from './sync/types';
import { takeSyncLinkFromLocation, type SyncLink } from './sync/syncLink';
import { webMcpSupport } from './webMcp';
import { useWebMcp } from './hooks/useWebMcp';
import { useTabDnd } from './hooks/useTabDnd';
import { useTapWithoutBlur } from './hooks/useTapWithoutBlur';
import { useCrossTabRef } from './hooks/useCrossTabRef';
import { useUrlState } from './hooks/useUrlState';
import SharedStateBanner from './components/SharedStateBanner';
import ShareModal from './components/ShareModal';
import SortableTab from './components/SortableTab';
import Toast from './components/Toast';
const SyncModal = lazy(() => import('./components/SyncModal'));
// The AI chat (AI SDK, providers, markdown) is only downloaded when the chat is opened.
const ChatPanel = lazy(() => import('./chat/ChatPanel'));
import type { ChatContext } from './chat/agent';
import { aiSettingsAtom } from './chat/settings';
import { exchangeOpenRouterCode, takeOpenRouterCallback, type OpenRouterAuthStatus } from './chat/openRouterAuth';
import {
  DndContext,
  closestCenter,
  DragOverlay,
} from '@dnd-kit/core';
import {
  SortableContext,
  horizontalListSortingStrategy,
} from '@dnd-kit/sortable';

/** Most of a selection the chat passes along as context; longer ones are cut. */
const MAX_SELECTION_CHARS = 4000;

type EditorSelectionLines = NonNullable<ChatContext['selection']>;

/** The whole lines a non-empty editor selection touches, or null. */
function selectedLines(state: EditorView['state']): EditorSelectionLines | null {
  const { from, to } = state.selection.main;
  if (from === to) return null;
  const first = state.doc.lineAt(from);
  // A selection ending at the very start of a line doesn't include that line.
  let last = state.doc.lineAt(to);
  if (to === last.from && last.number > first.number) last = state.doc.line(last.number - 1);
  const text = state.doc.sliceString(first.from, last.to).slice(0, MAX_SELECTION_CHARS);
  return { fromLine: first.number, toLine: last.number, text };
}

/** Keeps the previous object when the selected lines didn't change, so App doesn't re-render. */
const keepSameSelection = (next: EditorSelectionLines | null) => (prev: EditorSelectionLines | null) =>
  prev === next || (prev && next && prev.fromLine === next.fromLine && prev.toLine === next.toLine && prev.text === next.text)
    ? prev
    : next;

export default function App() {
  const [savedTabsState, savedSetTabsState] = useAtom(tabsAtom);
  const { decodedUrlState, buildShareUrl, clearUrlParam } = useUrlState();

  const [sharedState, setSharedState] = useState<StoredTabsState | null>(decodedUrlState);

  const isViewingShared = sharedState !== null;

  const setTabsState = useCallback(
    (value: StoredTabsState | ((prev: StoredTabsState) => StoredTabsState)) => {
      if (isViewingShared) {
        setSharedState(prev => {
          const next = typeof value === 'function' ? value(prev!) : value;
          return next;
        });
      } else {
        savedSetTabsState(value);
      }
    },
    [isViewingShared, savedSetTabsState],
  );

  const tabsState = isViewingShared ? sharedState! : savedTabsState;
  const { tabs } = tabsState;
  // Each browser tab keeps its own open note (see windowActiveTabIdAtom); the
  // shared ?v= view keeps its own in-memory state instead.
  const [windowActiveTabId, setWindowActiveTabId] = useAtom(windowActiveTabIdAtom);
  const preferredTabId = isViewingShared ? tabsState.activeTabId : windowActiveTabId;
  const activeTab = tabs.find((tab) => tab.id === preferredTabId)
    ?? tabs.find((tab) => tab.id === tabsState.activeTabId)
    ?? tabs[0];
  const activeTabId = activeTab.id;

  // Pin whatever this window shows, including the fallback a new window starts
  // on. Otherwise a window that hasn't picked a tab yet would follow the shared
  // "last used" tab whenever another window switches.
  useEffect(() => {
    if (!isViewingShared && windowActiveTabId !== activeTabId) setWindowActiveTabId(activeTabId);
  }, [isViewingShared, windowActiveTabId, activeTabId, setWindowActiveTabId]);
  const text = activeTab?.text ?? '';
  const [results, setResults] = useState<Result[]>([]);
  const [fontSize, setFontSize] = useAtom(fontSizeAtom);
  const [wordWrap, setWordWrap] = useAtom(wordWrapAtom);
  const [isRenamingTab, setIsRenamingTab] = useState(false);
  // The tab the rename started on. Commit targets it by id, and the input only shows on it,
  // so a note switched or deleted from outside the editor (WebMCP open_note/delete_note,
  // cloud sync) can't redirect the user's typed title to a different note.
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  // If the open note changes from outside the editor mid-rename, cancel the rename, as clicking
  // another tab does. Adjusted during render (React's pattern for reacting to a changed value):
  // it only fires when activeTabId actually changes, so a rename that is just starting (which
  // switches to its tab in the same update) is never cancelled.
  const [renameCheckTabId, setRenameCheckTabId] = useState(activeTabId);
  if (renameCheckTabId !== activeTabId) {
    setRenameCheckTabId(activeTabId);
    if (isRenamingTab && renamingTabId !== activeTabId) setIsRenamingTab(false);
  }
  const [math, setMath] = useAtom(mathAtom);
  
  // Theme mode: 'device' follows system, 'light'/'dark' are explicit
  const [themeMode, setThemeMode] = useState<'device' | 'light' | 'dark'>('device');
  const systemDark = useMediaQuery('(prefers-color-scheme: dark)');

  const isDarkMode = themeMode === 'device' ? systemDark : themeMode === 'dark';

  const cycleTheme = useCallback(() => {
    setThemeMode(prev => {
      if (prev === 'device') return 'light';
      if (prev === 'light') return 'dark';
      return 'device';
    });
  }, []);

  const editorRef = useRef<HTMLDivElement>(null);
  // The editor is remounted per note (keyed by its history key), so each note keeps its own
  // undo history, cursor and scroll position (see noteHistory.ts).
  const [editorView, setEditorView] = useState<EditorView | null>(null);
  const editorHistoryKey = historyKeyFor(activeTabId, isViewingShared);
  // Bumped when every note is replaced (import, sync join, leaving the shared view): the open
  // note's editor then remounts with a fresh history.
  const historyGeneration = useSyncExternalStore(subscribeHistoryGeneration, getHistoryGeneration);
  const [historyDepth, setHistoryDepth] = useState({ undo: 0, redo: 0 });
  const isCoarsePointer = useMediaQuery('(pointer: coarse)');
  // Touch-screen undo/redo buttons; taps run through useTapWithoutBlur so the keyboard stays open.
  const [undoButton, setUndoButton] = useState<HTMLButtonElement | null>(null);
  const [redoButton, setRedoButton] = useState<HTMLButtonElement | null>(null);
  const isViewingSharedRef = useRef(isViewingShared);
  const resultsRef = useRef<HTMLDivElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const tabsScrollRef = useRef<HTMLDivElement>(null);
  const scopeRef = useRef<MathScope>({});
  const [isOverflowOpen, setIsOverflowOpen] = useState(false);
  const overflowRef = useRef<HTMLDivElement>(null);
  const [isSyncOpen, setIsSyncOpen] = useState(false);
  const [syncLink, setSyncLink] = useState<SyncLink | null>(null);
  const cloudSync = useCloudSync();

  // Sync links (#sync= / #sync-pair=, from the sync dialog's QRs) open the dialog.
  // Never act on our own: joining replaces this device's notes, and a scanned
  // pairing QR could be anyone's. The hash is stripped as it's read, so
  // StrictMode's second run finds nothing.
  useEffect(() => {
    if (!SYNC_AVAILABLE) return;
    const openFromLink = () => {
      const link = takeSyncLinkFromLocation();
      if (!link) return;
      setSyncLink(link);
      setIsSyncOpen(true);
    };
    openFromLink();
    // A link pasted into an already-open tab only changes the hash.
    window.addEventListener('hashchange', openFromLink);
    return () => window.removeEventListener('hashchange', openFromLink);
  }, []);

  // AI chat: a docked column from lg up, a full-screen sheet below (the editor would be ~180px at md).
  const [isChatOpen, setIsChatOpen] = useAtom(chatOpenAtom);
  const isChatDocked = useMediaQuery('(min-width: 1024px)');
  const [chatAuth, setChatAuth] = useState<OpenRouterAuthStatus | null>(null);
  // Opened with the header button (not restored on load): the chat may take focus.
  const [chatOpenedByUser, setChatOpenedByUser] = useState(false);
  // Lines selected in the editor, for the chat's context chip.
  const [editorSelection, setEditorSelection] = useState<EditorSelectionLines | null>(null);
  // The cursor's line, for the chat's context; only a move to another line re-renders.
  const [cursorLine, setCursorLine] = useState(1);

  // Back from OpenRouter's sign-in (chat setup): trade the code for a key and reopen the chat.
  // The parameters are stripped as they're read, so StrictMode's second run finds nothing.
  useEffect(() => {
    const code = takeOpenRouterCallback();
    if (code === null || isViewingSharedRef.current) return;
    // The sign-in was started from the chat, so it's opted in (e.g. even if switched off meanwhile).
    getDefaultStore().set(aiChatEnabledAtom, true);
    setIsChatOpen(true);
    // The exchange takes a moment: setup shows OpenRouter selected with a spinner meanwhile.
    getDefaultStore().set(aiSettingsAtom, (s) => ({ ...s, provider: 'openrouter' }));
    setChatAuth({ state: 'connecting' });
    exchangeOpenRouterCode(code)
      .then((key) => {
        getDefaultStore().set(aiSettingsAtom, (s) => ({ ...s, provider: 'openrouter', keys: { ...s.keys, openrouter: key } }));
        setChatAuth({ state: 'connected' });
      })
      .catch((e: unknown) => setChatAuth({ state: 'failed', message: e instanceof Error ? e.message : String(e) }));
  }, [setIsChatOpen]);

  useClickOutside(overflowRef, () => setIsOverflowOpen(false), isOverflowOpen);

  const currencyLoaded = useCurrencyRates();

  const { popup, clearPopup, selectionExtension } = useSelectionPopup(scopeRef);

  const { exportTabs, importTabs } = useTabBackup(tabsState, setTabsState, setIsOverflowOpen);


  const latestTabsRef = useRef(tabs);
  useLayoutEffect(() => {
    isViewingSharedRef.current = isViewingShared;
    latestTabsRef.current = tabs;
  }, [isViewingShared, tabs]);

  // Text changed outside the editor (cloud sync, other windows): push it into CodeMirror and
  // every kept note history in the same task as the atom update, as minimal unrecorded edits
  // so the cursor and undo history survive. Waiting for React's render would let a keystroke
  // in between send the editor's stale text back and erase the remote edit.
  useEffect(() => {
    const store = getDefaultStore();
    return store.sub(tabsAtom, () => {
      if (!isViewingSharedRef.current) syncExternalTexts(store.get(tabsAtom).tabs);
    });
  }, []);

  // Read once per mounted editor: react-codemirror only uses initialState when it creates the view.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const editorInitialState = useMemo(() => initialEditorState(editorHistoryKey, text), [editorHistoryKey, historyGeneration]);

  const readHistoryDepth = useCallback((state: EditorView['state']) => {
    const next = { undo: undoDepth(state), redo: redoDepth(state) };
    setHistoryDepth((prev) => (prev.undo === next.undo && prev.redo === next.redo ? prev : next));
  }, []);

  // Stable, like updateActiveTabText: react-codemirror reconfigures the editor whenever
  // onChange's or onUpdate's identity changes.
  const handleEditorUpdate = useCallback((update: ViewUpdate) => {
    if (update.transactions.length) readHistoryDepth(update.state);
    if (update.selectionSet || update.docChanged) {
      setEditorSelection(keepSameSelection(selectedLines(update.state)));
      setCursorLine(update.state.doc.lineAt(update.state.selection.main.head).number);
    }
  }, [readHistoryDepth]);

  const undoInEditor = useCallback(() => { if (editorView) undo(editorView); }, [editorView]);
  const redoInEditor = useCallback(() => { if (editorView) redo(editorView); }, [editorView]);
  useTapWithoutBlur(undoButton, undoInEditor);
  useTapWithoutBlur(redoButton, redoInEditor);

  const handleCreateEditor = (view: EditorView) => {
    setEditorView(view);
    readHistoryDepth(view.state);
    setEditorSelection(keepSameSelection(selectedLines(view.state)));
    setCursorLine(view.state.doc.lineAt(view.state.selection.main.head).number);
    restoreScroll(editorHistoryKey, view);
  };

  const syncPhase = cloudSync.status.phase;
  const showSync = SYNC_AVAILABLE && !isViewingShared;
  const syncLabel = {
    off: 'Cloud sync: off',
    standby: 'Cloud sync: running in another tab',
    connecting: 'Cloud sync: connecting…',
    synced: 'Cloud sync: synced',
    offline: 'Cloud sync: offline, will retry',
    error: 'Cloud sync: error',
  }[syncPhase];
  const SyncIcon = syncPhase === 'synced' || syncPhase === 'standby'
    ? CloudCheck
    : syncPhase === 'error' ? CloudAlert : syncPhase === 'offline' ? CloudOff : Cloud;

  const { sensors, handleDragStart, handleDragEnd, activeId } = useTabDnd(tabs, setTabsState);

  const { resolveRef, tabsContentKey, tabScopesRef } = useCrossTabRef(tabs);
  const tabsContentKeyRef = useRef<string | null>(null);
  const [webMcpEnabled, setWebMcpEnabled] = useAtom(webMcpEnabledAtom);
  // Not offered in ?v= shared view: those notes aren't the user's to expose.
  const showWebMcpToggle = webMcpSupport === 'native' && !isViewingShared;
  useWebMcp(showWebMcpToggle && webMcpEnabled);
  const [aiChatEnabled, setAiChatEnabled] = useAtom(aiChatEnabledAtom);
  // Works in every browser, so it's offered everywhere except the ?v= shared view.
  const showAiChatToggle = !isViewingShared;
  const currencyLoadedRef = useRef(false);

  // Built when the dialog opens, so the link is a snapshot of that moment.
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const handleCreateShareLink = useCallback(() => {
    setShareUrl(buildShareUrl({ ...tabsState, activeTabId }));
    setIsOverflowOpen(false);
  }, [tabsState, activeTabId, buildShareUrl]);

  const handleGoBack = useCallback(() => {
    // A pending "Closed … · Undo" would reopen into the shared notes that are going away,
    // and their histories are of no further use.
    clearToast();
    resetNoteHistory();
    setSharedState(null);
    clearUrlParam();
  }, [clearUrlParam]);

  const completionSource = useAutocomplete(scopeRef);

  useEffect(() => {
    initMath().then(setMath);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Evaluate text line by line whenever it changes
  useEffect(() => {
    if (!math) return;

    // Clear cached cross-tab scopes when currency first loads — they may have
    // been evaluated without currency units and cached stale (empty) scopes.
    if (currencyLoaded && !currencyLoadedRef.current) {
      Object.keys(tabScopesRef.current).forEach(k => delete tabScopesRef.current[k]);
    }
    currencyLoadedRef.current = currencyLoaded;

    // Any note change (edit, rename, add, delete) clears every cached scope, not just the
    // changed note's: a note that ref()s a note that ref()s the changed one would otherwise
    // keep serving values computed from the old text. Scopes are rebuilt lazily on the next ref().
    if (tabsContentKeyRef.current !== null && tabsContentKeyRef.current !== tabsContentKey) {
      Object.keys(tabScopesRef.current).forEach(k => delete tabScopesRef.current[k]);
    }
    tabsContentKeyRef.current = tabsContentKey;

    const scope: MathScope = { ref: resolveRef };
    const newResults = processLines(text.split('\n'), scope, math);

    setResults(newResults);
    scopeRef.current = { ...scope, ref: resolveRef }; // Store scope for popup evaluation (keep ref)
    tabScopesRef.current[activeTab.title] = { ...scope };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, currencyLoaded, activeTab.title, tabsContentKey, math]);

  useEffect(() => {
    if (!isRenamingTab) return;

    renameInputRef.current?.focus();
    renameInputRef.current?.select();
  }, [isRenamingTab]);

  useEffect(() => {
    const container = tabsScrollRef.current;
    if (!container) return;
    const activeEl = container.querySelector(`[data-tab-id="${activeTabId}"]`);
    if (activeEl) {
      activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [activeTabId, tabs.length]);

  /** Opens `tabId` in this window, and records it as the last-used tab for new windows. */
  const setActiveTab = (tabId: string) => {
    if (!isViewingShared) setWindowActiveTabId(tabId);
    setTabsState((current) => (current.activeTabId === tabId ? current : { ...current, activeTabId: tabId }));
  };

  // Edits target this window's open tab, not tabsAtom.activeTabId (which
  // another window may have changed).
  // Stable per note: react-codemirror reconfigures the editor whenever onChange's identity changes.
  const updateActiveTabText = useCallback((nextText: string) => {
    setTabsState((current) => ({
      ...current,
      tabs: current.tabs.map((tab) => (
        tab.id === activeTabId ? { ...tab, text: nextText, lastModified: Date.now() } : tab
      )),
    }));
  }, [activeTabId, setTabsState]);

  const beginRenameTab = (tabId: string, title: string) => {
    clearPopup();
    setRenameDraft(title);
    setRenamingTabId(tabId);
    setIsRenamingTab(true);
    setActiveTab(tabId);
  };

  const commitRenameActiveTab = () => {
    const nextTitle = renameDraft.trim() || 'Untitled';
    const targetId = renamingTabId;
    setTabsState((current) => ({
      ...current,
      tabs: current.tabs.map((tab) => (
        tab.id === targetId ? { ...tab, title: nextTitle, lastModified: Date.now() } : tab
      )),
    }));
    setIsRenamingTab(false);
  };

  const cancelRenameActiveTab = () => {
    setIsRenamingTab(false);
  };

  const selectTab = (tabId: string) => {
    clearPopup();
    setIsRenamingTab(false);
    setActiveTab(tabId);
  };

  const addTab = () => {
    clearPopup();
    setIsRenamingTab(false);
    const tab = createTab('', getNextNewNoteTitle(tabs));
    setTabsState((current) => ({ ...current, tabs: [...current.tabs, tab], activeTabId: tab.id }));
    if (!isViewingShared) setWindowActiveTabId(tab.id);
  };

  const closeTab = (tabId: string) => {
    clearPopup();
    setIsRenamingTab(false);
    const tabIndex = tabs.findIndex((tab) => tab.id === tabId);
    if (tabs.length <= 1 || tabIndex === -1) return;
    const nextTabs = tabs.filter((tab) => tab.id !== tabId);
    const nextActiveTabId = activeTabId === tabId ? nextTabs[Math.max(0, tabIndex - 1)].id : activeTabId;

    setTabsState((current) => {
      if (current.tabs.length <= 1) return current;
      return { ...current, tabs: current.tabs.filter((tab) => tab.id !== tabId), activeTabId: nextActiveTabId };
    });
    if (!isViewingShared) setWindowActiveTabId(nextActiveTabId);
    const closed = tabs[tabIndex];
    showToast(`Closed "${closed.title}"`, { label: 'Undo', run: () => reopenTab(closed, tabIndex) });
  };

  /**
   * Undo for closing a note: puts it back where it was and opens it. Its undo history was kept.
   * If another note took its title meanwhile (e.g. + created a new "New Note (2)"), it comes back
   * as "Title (2)" so ref() lookups by title stay unambiguous.
   */
  const reopenTab = (tab: NoteTab, index: number) => {
    // Runs from a toast, long after the render that created it: read the notes as they are now.
    const currentTabs = latestTabsRef.current;
    // Already back (e.g. cloud sync restored it because another device typed into it): just open it.
    if (!currentTabs.some((t) => t.id === tab.id)) {
      const title = getUniqueTitle(tab.title, currentTabs);
      setTabsState((current) => {
        if (current.tabs.some((t) => t.id === tab.id)) return current;
        const nextTabs = [...current.tabs];
        nextTabs.splice(Math.min(index, nextTabs.length), 0, { ...tab, title, lastModified: Date.now() });
        return { ...current, tabs: nextTabs, activeTabId: tab.id };
      });
      if (title !== tab.title) showToast(`Restored as "${title}"`);
    }
    setTabsState((current) => (current.activeTabId === tab.id ? current : { ...current, activeTabId: tab.id }));
    if (!isViewingShared) setWindowActiveTabId(tab.id);
  };

  // Styling and layout calculations
  const lineHeight = fontSize * 2;

  // With word wrap on, results are placed at their lines' tops as CodeMirror lays them out.
  const { wrappedLayout, heightListener } = useWrappedLineLayout(wordWrap, editorView);

  useScrollSync(editorView?.scrollDOM ?? null, resultsRef, wrappedLayout ?? results);

  const paddingTop = 24;
  const paddingBottom = `calc(${paddingTop}px + 50vh)`;
  const stripeColor = isDarkMode ? 'rgba(255, 255, 255, 0.03)' : 'rgba(0, 0, 0, 0.04)';
  
  // By shifting the starting Y position strictly upwards by one line height, 
  // we mathematically guarantee the 'transparent' portion of the repeating gradient 
  // completely covers the 24px top padding area. The background naturally spans 
  // edge-to-edge horizontally because we removed the restrictive background-clip.
  const sharedStyle = {
    fontSize: `${fontSize}px`,
    lineHeight: `${lineHeight}px`,
    paddingTop: `${paddingTop}px`,
    paddingBottom: paddingBottom,
    backgroundImage: `repeating-linear-gradient(transparent, transparent ${lineHeight}px, ${stripeColor} ${lineHeight}px, ${stripeColor} ${lineHeight * 2}px)`,
    backgroundAttachment: 'local',
    backgroundPosition: `0 ${paddingTop - lineHeight}px`,
    willChange: 'scroll-position', // Hardware accelerate scrolling
  };

  const editorContainerStyle = {
    '--line-height': `${lineHeight}px`,
    '--padding-top': `${paddingTop}px`,
    '--padding-bottom': paddingBottom,
    '--stripe-color': stripeColor,
  } as CSSProperties;

  // Create EditorView theme to force exact line height matching stripes
  const editorTheme = useMemo(() => EditorView.theme({
    '.cm-content': {
      padding: 'var(--padding-top) var(--padding-top) var(--padding-bottom) var(--padding-top) !important',
    },
    '.cm-line': {
      padding: '0 !important',
      lineHeight: `${lineHeight}px !important`,
    },
    '.cm-scroller': {
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace !important',
      fontSize: `${fontSize}px !important`,
      lineHeight: `${lineHeight}px !important`,
    },
    '.cm-completionIcon-unit': {
      display: 'none !important',
    },
    '.cm-tooltip-autocomplete ul li[aria-selected]': {
      background: 'rgba(17,119,204,0.15) !important',
      color: 'inherit !important',
    },
  }), [lineHeight, fontSize]);

  const cmExtensions = useMemo(() => [
    noteEditorExtension(editorHistoryKey),
    heightListener,
    mathLanguageExtension,
    editorTheme,
    selectionExtension,
    autocompletion({
      override: [completionSource],
      addToOptions: [{
        position: 10,
        render(completion) {
          if ((completion as unknown as Record<string, unknown>).icon === 'currency') {
            const span = document.createElement('span');
            span.style.cssText = 'color:#10b981;font-weight:700;padding-right:10px';
            span.textContent = '$';
            return span;
          }
          if ((completion as unknown as Record<string, unknown>).icon === 'unit') {
            const span = document.createElement('span');
            span.style.cssText = 'color:#3b82f6;font-weight:700;padding-right:10px';
            span.textContent = '#';
            return span;
          }
          return null;
        },
      }],
    }),
    ...(wordWrap ? [EditorView.lineWrapping] : []),
  ], [editorHistoryKey, heightListener, editorTheme, selectionExtension, wordWrap, completionSource]);

  // Shown while a lazy modal's chunk downloads (noticeable on first open).
  const renderModalLoading = (label: string) => (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className={`w-full max-w-sm rounded-xl border shadow-2xl p-5 text-center text-sm ${isDarkMode ? 'bg-slate-900 border-slate-700 text-slate-400' : 'bg-white border-slate-200 text-slate-500'}`}
      >
        Loading...
      </div>
    </div>
  );

  const showChat = isChatOpen && !isViewingShared && aiChatEnabled;
  const chatContext: ChatContext | null = isViewingShared
    ? null
    : {
        noteId: activeTabId,
        title: activeTab.title,
        ...(editorSelection ? { selection: editorSelection } : { cursorLine }),
      };

  const renderChat = (layout: 'docked' | 'sheet') => (
    <Suspense
      fallback={
        <div
          className={`${layout === 'docked' ? 'w-[360px] shrink-0 border-l' : 'fixed inset-0 z-40'} flex items-center justify-center text-sm ${
            isDarkMode ? 'bg-slate-950 border-slate-800 text-slate-400' : 'bg-white border-slate-200 text-slate-500'
          } gap-2`}
        >
          <Loader2 size={16} className="animate-spin" aria-hidden />
          Loading…
        </div>
      }
    >
      <ChatPanel
        focusComposer={chatOpenedByUser && layout === 'docked'}
        isDarkMode={isDarkMode}
        layout={layout}
        context={chatContext}
        auth={chatAuth}
        onOpenNote={(id) => {
          if (!tabs.some((t) => t.id === id)) return;
          selectTab(id);
          // The sheet covers the editor; close it so the note is visible.
          if (layout === 'sheet') setIsChatOpen(false);
        }}
        onClose={() => {
          setIsChatOpen(false);
          setChatAuth(null);
          editorView?.focus();
        }}
      />
    </Suspense>
  );

  return (
    <div className={`flex flex-col h-screen font-sans transition-colors duration-200 ${isDarkMode ? 'bg-slate-900 text-slate-100' : 'bg-slate-50 text-slate-900'}`}>
      <style>{`
        /* Hide scrollbars for a cleaner notepad look, but retain functionality */
        .no-scrollbar::-webkit-scrollbar { display: none; }
        .no-scrollbar { -ms-overflow-style: none; scrollbar-width: none; }
      `}</style>

      {isViewingShared && (
        <SharedStateBanner
          isDarkMode={isDarkMode}
          onGoBack={handleGoBack}
        />
      )}

      {/* Header */}
      <header className={`flex items-center justify-between px-5 sm:px-6 py-2.5 border-b shadow-sm z-10 transition-colors duration-200 ${isDarkMode ? 'bg-slate-950 border-slate-800' : 'bg-white border-slate-200'}`}>
        <div className="flex items-center gap-x-3">
          <div className="p-1.5 bg-emerald-500/20 text-emerald-500 rounded-lg">
            <Calculator size={22} />
          </div>
          <h1 className={`text-lg font-bold tracking-tight ${isDarkMode ? 'text-white' : 'text-slate-900'}`}>NoteCal</h1>
        </div>
        
        <div className="flex items-center gap-x-2.5">
          {/* AI chat (first in the header on all screens, once opted in under ⋯; not in the shared view,
              whose notes aren't the user's) */}
          {!isViewingShared && aiChatEnabled && (
            <button type="button"
              onClick={() => {
                setChatOpenedByUser(!isChatOpen);
                setIsChatOpen(!isChatOpen);
              }}
              aria-label={isChatOpen ? 'Close AI assistant' : 'Open AI assistant'}
              aria-pressed={isChatOpen}
              className={`p-2.5 rounded-lg border transition-colors ${
                isChatOpen
                  ? isDarkMode
                    ? 'border-emerald-700 bg-emerald-900/30 text-emerald-400'
                    : 'border-emerald-300 bg-emerald-50 text-emerald-600'
                  : isDarkMode
                    ? 'border-slate-800 bg-slate-900 text-slate-400 hover:text-emerald-400 hover:border-slate-700'
                    : 'border-slate-200 bg-slate-100 text-slate-500 hover:text-emerald-600 hover:border-slate-300'
              }`}
              data-tooltip-id="header-tooltip"
              data-tooltip-content="AI assistant"
            >
              <Sparkles size={17} />
            </button>
          )}

          {/* Desktop inline controls */}
          <div className="hidden md:flex items-center gap-x-2.5">
            <div className={`flex items-center rounded-lg border transition-colors ${isDarkMode ? 'border-slate-800 bg-slate-900 text-slate-400 hover:border-slate-700' : 'border-slate-200 bg-slate-100 text-slate-500 hover:border-slate-300'}`}>
              <button type="button"
                onClick={() => setFontSize(Math.max(10, fontSize - 1))}
                data-tooltip-id="header-tooltip"
                data-tooltip-content="Decrease font size"
                className={`p-2.5 rounded-l-lg transition-colors ${isDarkMode ? 'hover:text-emerald-400' : 'hover:text-emerald-600'}`}
              >
                <ZoomOut size={17} />
              </button>
              <div className={`w-px h-4 ${isDarkMode ? 'bg-slate-800' : 'bg-slate-300'}`}></div>
              <button type="button"
                onClick={() => setFontSize(Math.min(32, fontSize + 1))}
                data-tooltip-id="header-tooltip"
                data-tooltip-content="Increase font size"
                className={`p-2.5 rounded-r-lg transition-colors ${isDarkMode ? 'hover:text-emerald-400' : 'hover:text-emerald-600'}`}
              >
                <ZoomIn size={17} />
              </button>
            </div>

            <button type="button"
              onClick={() => setWordWrap(!wordWrap)}
              className={`p-2.5 rounded-lg border transition-colors ${
                wordWrap
                  ? isDarkMode
                    ? 'border-emerald-700 bg-emerald-900/30 text-emerald-400'
                    : 'border-emerald-300 bg-emerald-50 text-emerald-600'
                  : isDarkMode
                    ? 'border-slate-800 bg-slate-900 text-slate-400 hover:text-emerald-400 hover:border-slate-700'
                    : 'border-slate-200 bg-slate-100 text-slate-500 hover:text-emerald-600 hover:border-slate-300'
              }`}
              data-tooltip-id="header-tooltip"
              data-tooltip-content="Toggle word wrap"
            >
              <WrapText size={17} />
            </button>

            <button type="button"
              onClick={cycleTheme}
              className={`p-2.5 rounded-lg border transition-colors ${isDarkMode ? 'border-slate-800 bg-slate-900 text-slate-400 hover:text-emerald-400 hover:border-slate-700' : 'border-slate-200 bg-slate-100 text-slate-500 hover:text-emerald-600 hover:border-slate-300'}`}
              data-tooltip-id="header-tooltip"
              data-tooltip-content={themeMode === 'device' ? 'System theme' : themeMode === 'light' ? 'Light theme' : 'Dark theme'}
            >
              {themeMode === 'device' ? <Monitor size={17} /> : themeMode === 'light' ? <Sun size={17} /> : <Moon size={17} />}
            </button>

          </div>

          {/* Undo/redo on touch screens, which have no Cmd+Z. Taps go through useTapWithoutBlur so
              the on-screen keyboard stays open; preventDefault on pointerdown does the same for a
              mouse or pen, which use onClick. */}
          {isCoarsePointer && (
            <div className={`flex items-center rounded-lg border transition-colors ${isDarkMode ? 'border-slate-800 bg-slate-900 text-slate-400' : 'border-slate-200 bg-slate-100 text-slate-500'}`}>
              <button type="button"
                ref={setUndoButton}
                onPointerDown={(e) => e.preventDefault()}
                onClick={undoInEditor}
                disabled={!historyDepth.undo}
                aria-label="Undo"
                className={`p-2.5 rounded-l-lg transition-colors disabled:opacity-40 ${isDarkMode ? 'enabled:active:text-emerald-400' : 'enabled:active:text-emerald-600'}`}
              >
                <Undo2 size={17} />
              </button>
              <div className={`w-px h-4 ${isDarkMode ? 'bg-slate-800' : 'bg-slate-300'}`}></div>
              <button type="button"
                ref={setRedoButton}
                onPointerDown={(e) => e.preventDefault()}
                onClick={redoInEditor}
                disabled={!historyDepth.redo}
                aria-label="Redo"
                className={`p-2.5 rounded-r-lg transition-colors disabled:opacity-40 ${isDarkMode ? 'enabled:active:text-emerald-400' : 'enabled:active:text-emerald-600'}`}
              >
                <Redo2 size={17} />
              </button>
            </div>
          )}

          {/* Cloud sync status (all screens) */}
          {showSync && (
            <button type="button"
              onClick={() => setIsSyncOpen(true)}
              aria-label={syncLabel}
              className={`p-2.5 rounded-lg border transition-colors ${isDarkMode ? 'border-slate-800 bg-slate-900 hover:border-slate-700' : 'border-slate-200 bg-slate-100 hover:border-slate-300'} ${
                syncPhase === 'error'
                  ? 'text-red-500'
                  : syncPhase === 'synced' || syncPhase === 'standby'
                    ? isDarkMode ? 'text-emerald-400' : 'text-emerald-600'
                    : syncPhase === 'offline' || syncPhase === 'connecting'
                      ? 'text-amber-500'
                      : isDarkMode ? 'text-slate-400 hover:text-emerald-400' : 'text-slate-500 hover:text-emerald-600'
              }`}
              data-tooltip-id="header-tooltip"
              data-tooltip-content={syncLabel}
            >
              <SyncIcon size={17} />
            </button>
          )}

          {/* Overflow menu (mobile: full, desktop: export/import only) */}
          <div className="relative flex" ref={overflowRef}>
            <button type="button"
              onClick={() => setIsOverflowOpen((v) => !v)}
              aria-label="More options"
              className={`relative p-2.5 rounded-lg border transition-colors ${isDarkMode ? 'border-slate-800 bg-slate-900 text-slate-400 hover:text-emerald-400 hover:border-slate-700' : 'border-slate-200 bg-slate-100 text-slate-500 hover:text-emerald-600 hover:border-slate-300'}`}
            >
              <MoreHorizontal size={17} />
            </button>
            {isOverflowOpen && (
              <div className={`absolute top-full right-0 mt-1.5 py-1.5 rounded-lg border shadow-lg flex flex-col z-50 min-w-[190px] whitespace-nowrap ${isDarkMode ? 'bg-slate-900 border-slate-700' : 'bg-white border-slate-200'}`}>
                {/* Mobile-only items */}
                <div className="md:hidden flex flex-col">
                  <button type="button"
                    onClick={() => setFontSize(Math.min(32, fontSize + 1))}
                    className={`flex items-center gap-3 px-3.5 py-2 text-sm transition-colors ${isDarkMode ? 'text-slate-300 hover:bg-slate-800 active:bg-slate-700 hover:text-emerald-400 active:text-emerald-300' : 'text-slate-600 hover:bg-slate-100 active:bg-slate-200 hover:text-emerald-700 active:text-emerald-800'}`}
                  >
                    <ZoomIn size={16} /> Increase font size
                  </button>
                  <button type="button"
                    onClick={() => setFontSize(Math.max(10, fontSize - 1))}
                    className={`flex items-center gap-3 px-3.5 py-2 text-sm transition-colors ${isDarkMode ? 'text-slate-300 hover:bg-slate-800 active:bg-slate-700 hover:text-emerald-400 active:text-emerald-300' : 'text-slate-600 hover:bg-slate-100 active:bg-slate-200 hover:text-emerald-700 active:text-emerald-800'}`}
                  >
                    <ZoomOut size={16} /> Decrease font size
                  </button>
                  <button type="button"
                    onClick={() => setWordWrap(!wordWrap)}
                    className={`flex items-center gap-3 px-3.5 py-2 text-sm transition-colors ${
                      wordWrap
                        ? isDarkMode
                          ? 'text-emerald-400 hover:bg-slate-800 active:bg-slate-700'
                          : 'text-emerald-700 hover:bg-slate-100 active:bg-slate-200'
                        : isDarkMode
                          ? 'text-slate-300 hover:bg-slate-800 active:bg-slate-700 hover:text-emerald-400 active:text-emerald-300'
                          : 'text-slate-600 hover:bg-slate-100 active:bg-slate-200 hover:text-emerald-700 active:text-emerald-800'
                    }`}
                  >
                    <WrapText size={16} /> {wordWrap ? 'Word wrap on' : 'Word wrap off'}
                  </button>
                  <button type="button"
                    onClick={cycleTheme}
                    className={`flex items-center gap-3 px-3.5 py-2 text-sm transition-colors ${isDarkMode ? 'text-slate-300 hover:bg-slate-800 active:bg-slate-700 hover:text-emerald-400 active:text-emerald-300' : 'text-slate-600 hover:bg-slate-100 active:bg-slate-200 hover:text-emerald-700 active:text-emerald-800'}`}
                  >
                    {themeMode === 'device' ? <Monitor size={16} /> : themeMode === 'light' ? <Sun size={16} /> : <Moon size={16} />} {themeMode === 'device' ? 'System theme' : themeMode === 'light' ? 'Light theme' : 'Dark theme'}
                  </button>
                  <div className={`mx-3.5 my-1.5 border-t ${isDarkMode ? 'border-slate-700' : 'border-slate-200'}`} />
                </div>
                {/* All-screen items */}
                <button type="button"
                  onClick={exportTabs}
                  className={`flex items-center gap-3 px-3.5 py-2 text-sm transition-colors ${isDarkMode ? 'text-slate-300 hover:bg-slate-800 active:bg-slate-700 hover:text-emerald-400 active:text-emerald-300' : 'text-slate-600 hover:bg-slate-100 active:bg-slate-200 hover:text-emerald-700 active:text-emerald-800'}`}
                >
                  <Download size={16} /> Export data
                </button>
                {!isViewingShared && (
                  <button type="button"
                    onClick={importTabs}
                    className={`flex items-center gap-3 px-3.5 py-2 text-sm transition-colors ${isDarkMode ? 'text-slate-300 hover:bg-slate-800 active:bg-slate-700 hover:text-emerald-400 active:text-emerald-300' : 'text-slate-600 hover:bg-slate-100 active:bg-slate-200 hover:text-emerald-700 active:text-emerald-800'}`}
                  >
                    <Upload size={16} /> Import data
                  </button>
                )}
                <button type="button"
                  onClick={handleCreateShareLink}
                  className={`flex items-center gap-3 px-3.5 py-2 text-sm transition-colors ${isDarkMode ? 'text-slate-300 hover:bg-slate-800 active:bg-slate-700 hover:text-emerald-400 active:text-emerald-300' : 'text-slate-600 hover:bg-slate-100 active:bg-slate-200 hover:text-emerald-700 active:text-emerald-800'}`}
                >
                  <Link size={16} /> Create share link
                </button>
                {/* Experimental, opt-in features (the WebMCP one only where the browser supports it) */}
                {(showAiChatToggle || showWebMcpToggle) && (
                  <div className={`mx-3.5 my-1.5 border-t ${isDarkMode ? 'border-slate-700' : 'border-slate-200'}`} />
                )}
                {showAiChatToggle && (
                  <BetaSwitch
                    icon={<Sparkles size={16} />}
                    label="AI assistant"
                    checked={aiChatEnabled}
                    onChange={(on) => {
                      setAiChatEnabled(on);
                      if (!on) setIsChatOpen(false);
                    }}
                    isDarkMode={isDarkMode}
                  />
                )}
                {showWebMcpToggle && (
                  <BetaSwitch
                    icon={<Bot size={16} />}
                    label="WebMCP"
                    checked={webMcpEnabled}
                    onChange={setWebMcpEnabled}
                    isDarkMode={isDarkMode}
                  />
                )}
              </div>
            )}
          </div>

        </div>
      </header>

      {/* Notes (tabs + editor + results), with the docked chat beside them on wide screens */}
      <div className="flex flex-1 min-h-0">
      <div className="flex flex-1 min-w-0 flex-col">
      {/* Tabs */}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
      >
        <div ref={tabsScrollRef} className={`flex items-stretch border-b overflow-x-auto no-scrollbar overscroll-x-none transition-colors duration-200 ${isDarkMode ? 'bg-slate-950/80 border-slate-800' : 'bg-slate-100 border-slate-200'}`}>
          <SortableContext
            items={tabs.map((t) => t.id)}
            strategy={horizontalListSortingStrategy}
          >
            {tabs.map((tab, index) => {
              const isActive = tab.id === activeTabId;

              return (
                <SortableTab
                  key={tab.id}
                  tab={tab}
                  index={index}
                  isActive={isActive}
                  isDarkMode={isDarkMode}
                  isRenaming={isActive && isRenamingTab && tab.id === renamingTabId}
                  renameDraft={renameDraft}
                  tabsLength={tabs.length}
                  onSelect={() => selectTab(tab.id)}
                  onClose={() => closeTab(tab.id)}
                  onBeginRename={() => beginRenameTab(tab.id, tab.title)}
                  onRenameChange={setRenameDraft}
                  onRenameCommit={commitRenameActiveTab}
                  onRenameCancel={cancelRenameActiveTab}
                  renameInputRef={renameInputRef}
                  onKeyDown={(e) => {
                    if (e.key === 'F2') {
                      e.preventDefault();
                      beginRenameTab(tab.id, tab.title);
                    }
                    if (e.key === 'Escape') {
                      cancelRenameActiveTab();
                    }
                  }}
                />
              );
            })}
          </SortableContext>

          <button type="button"
            onClick={addTab}
            className={`shrink-0 flex items-center gap-1.5 h-9 px-3 text-sm transition-colors ${isDarkMode ? 'border-slate-800 text-slate-400 hover:bg-slate-900 hover:text-emerald-300' : 'border-slate-200 text-slate-500 hover:bg-white hover:text-emerald-700'}`}
          >
            <Plus size={15} />
          </button>

        </div>

        <DragOverlay dropAnimation={null}>
          {activeId ? (
            (() => {
              const activeTab = tabs.find((t) => t.id === activeId);
              const index = tabs.findIndex((t) => t.id === activeId);
              if (!activeTab) return null;

              const title = activeTab.title.trim() || (index === 0 ? 'New Note' : `New Note (${index + 1})`);

              return (
                <div
                  className={`flex shrink-0 basis-22 sm:basis-26 items-center h-9 border-r text-sm ${
                    isDarkMode
                      ? 'bg-slate-800 border-slate-600 text-slate-100 shadow-2xl'
                      : 'bg-white border-slate-400 text-slate-900 shadow-2xl'
                  }`}
                  style={{ transform: 'scale(1.05)', opacity: 0.95 }}
                >
                  <span className="min-w-0 flex-1 px-3 truncate">{title}</span>
                  {tabs.length > 1 && (
                    <div className={`mr-2 shrink-0 p-0.5 opacity-60 ${isDarkMode ? 'text-slate-400' : 'text-slate-500'}`}>
                      <X size={14} />
                    </div>
                  )}
                </div>
              );
            })()
          ) : null}
        </DragOverlay>
      </DndContext>

      {/* Main Workspace */}
      <main className="flex flex-1 overflow-hidden relative">
        {/* Editor Area */}
        <div
          ref={editorRef}
          className="flex-1 w-full h-full overflow-hidden"
          style={editorContainerStyle}
        >
          <style>{`
            .editor-with-stripes .cm-scroller {
              background-image: repeating-linear-gradient(
                transparent,
                transparent ${lineHeight}px,
                ${stripeColor} ${lineHeight}px,
                ${stripeColor} ${lineHeight * 2}px
              );
              background-position: 0 ${paddingTop - lineHeight}px;
            }
          `}</style>
          <CodeMirror
            key={`${historyGeneration}:${editorHistoryKey}`}
            // CodeMirror stores \n; a note still holding \r\n (older data, older synced clients) would
            // otherwise differ on every mount and be replaced wholesale, dropping its undo history.
            value={normalizeLineEndings(text)}
            initialState={editorInitialState}
            onChange={updateActiveTabText}
            onUpdate={handleEditorUpdate}
            onCreateEditor={handleCreateEditor}
            theme={isDarkMode ? mathDarkTheme : mathLightTheme}
            extensions={cmExtensions}
            basicSetup={{
              lineNumbers: false,
              foldGutter: false,
              highlightActiveLineGutter: false,
              highlightActiveLine: false,
              dropCursor: false,
              allowMultipleSelections: false,
              indentOnInput: false,
              bracketMatching: false,
              closeBrackets: false,
              autocompletion: false,
              rectangularSelection: false,
              crosshairCursor: false,
              highlightSelectionMatches: false,
              closeBracketsKeymap: false,
              searchKeymap: false,
              foldKeymap: false,
              completionKeymap: false,
              lintKeymap: false,
              // Per-note history comes from noteEditorExtension.
              history: false,
              historyKeymap: false,
            }}
            style={{
              fontSize: `${fontSize}px`,
              lineHeight: `${lineHeight}px`,
              height: '100%',
            }}
            className={`h-full editor-with-stripes ${isDarkMode ? 'text-slate-200' : 'text-slate-800'}`}
          />
        </div>

        {/* Results Panel Container */}
        <div className={`w-32 md:w-56 h-full border-l shadow-inner transition-colors duration-200 ${isDarkMode ? 'bg-slate-800/40 border-slate-800/80' : 'bg-slate-100/50 border-slate-200'}`}>
          {/* Results Panel Content */}
          <div
            ref={resultsRef}
            style={sharedStyle}
            className={`w-full h-full px-4 md:px-6 overflow-y-auto overflow-x-hidden results-scroll font-mono text-right transition-colors duration-200 ${isDarkMode ? 'text-emerald-400' : 'text-emerald-600'}`}
          >
             {wrappedLayout ? (
               <div className="relative" style={{ height: wrappedLayout.height }}>
                 {results.map((res, i) => (
                   res.text && i < wrappedLayout.tops.length ? (
                     <div key={i} style={{ top: wrappedLayout.tops[i], height: lineHeight }} className="absolute inset-x-0 truncate pr-2 tracking-wide font-medium">
                       {res.text}
                     </div>
                   ) : null
                 ))}
               </div>
             ) : results.map((res, i) => (
               <div key={i} style={{ height: lineHeight }} className="truncate pr-2 tracking-wide font-medium">
                 {res.text}
               </div>
             ))}
          </div>
        </div>
      </main>
      </div>
      {showChat && isChatDocked && renderChat('docked')}
      </div>
      {showChat && !isChatDocked && renderChat('sheet')}

      {/* Instant Result Popup */}
      {popup.visible && (
        <div
          className={`fixed z-50 px-3 py-2 rounded-lg shadow-2xl border font-mono text-sm font-semibold pointer-events-none transition-opacity duration-150 ${isDarkMode ? 'bg-slate-800 border-slate-700 text-emerald-400' : 'bg-white border-slate-300 text-emerald-600'}`}
          style={{
            left: `${popup.x}px`,
            top: `${popup.y}px`,
          }}
        >
          = {popup.result}
        </div>
      )}

      {shareUrl !== null && (
        <ShareModal
          isDarkMode={isDarkMode}
          url={shareUrl}
          onClose={() => setShareUrl(null)}
        />
      )}

      {isSyncOpen && (
        <Suspense fallback={renderModalLoading('Cloud sync')}>
          <SyncModal
            isDarkMode={isDarkMode}
            status={cloudSync.status}
            link={syncLink}
            onCreate={cloudSync.create}
            onJoin={cloudSync.join}
            onStop={cloudSync.stop}
            onClose={() => {
              setIsSyncOpen(false);
              setSyncLink(null);
            }}
          />
        </Suspense>
      )}

      <Toast isDarkMode={isDarkMode} />

      <Tooltip
        id="header-tooltip"
        place="bottom"
        offset={8}
        className={`!text-[13px] !px-1 !py-0.5 !z-[60] ${isDarkMode ? '!bg-slate-800 !text-slate-100' : '!bg-white !text-slate-900 !border !border-slate-300'}`}
        noArrow
      />
    </div>
  );
}
