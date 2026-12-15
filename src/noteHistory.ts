import { Annotation, ChangeSet, EditorSelection, EditorState, Facet, StateField, Transaction, type Extension, type StateEffect, type TransactionSpec } from '@codemirror/state';
import { EditorView, ViewPlugin, keymap } from '@codemirror/view';
import { history, historyField, historyKeymap, isolateHistory, undo, undoDepth } from '@codemirror/commands';
import { ExternalChange } from '@uiw/react-codemirror';
import { diffText, normalizeLineEndings } from './textDiff';

/**
 * Per-note undo history for this browser tab, kept in memory (gone on reload).
 *
 * The editor is remounted per note (App keys it by note), so each note has its own
 * CodeMirror state: text, cursor and history. While a note is open, the editor's live
 * state is the truth; when it closes, a copy (history-only config) is kept here and
 * restored through react-codemirror's `initialState` when the note opens again.
 *
 * Who can undo what:
 * - Your typing and agent (WebMCP) edits made in this window are recorded. Agent edits
 *   are isolated steps, and are recorded even into notes that aren't open.
 * - Cloud sync and other windows are not recorded. Their changes are still applied to
 *   every kept history (`syncExternalTexts`), and CodeMirror maps the undo stack through
 *   them, so undoing your edit later rebases onto the other device's text instead of
 *   overwriting it.
 * - Replacing every note (backup import, joining sync) starts over: `resetNoteHistory`.
 *
 * CodeMirror stores line breaks as \n, so note texts are normalized before diffing
 * against a state; `Kept.text` holds the raw atom text for the cheap identity check.
 */

/** Marks an agent edit: recorded in history even though it carries ExternalChange. */
const AgentChange = Annotation.define<boolean>();

/**
 * Counts recorded doc changes, so an "Undo" offered for one change (agent toast) can tell
 * whether anything else was recorded since. Unrecorded external edits don't count.
 */
const recordedEdits = StateField.define<number>({
  create: () => 0,
  update: (n, tr) => (tr.docChanged && tr.annotation(Transaction.addToHistory) !== false ? n + 1 : n),
  toJSON: (n) => n,
  fromJSON: (n) => (typeof n === 'number' ? n : 0),
});

const FIELDS = { history: historyField, recordedEdits };

/**
 * react-codemirror pushes a changed `value` prop as a whole-document replace tagged
 * ExternalChange, which CodeMirror would record. Changes that reach the editor from
 * outside are never the user's to undo; only agent edits opt back in.
 */
const externalNotRecorded = EditorState.transactionExtender.of((tr) =>
  tr.annotation(ExternalChange) && !tr.annotation(AgentChange) && tr.annotation(Transaction.addToHistory) === undefined
    ? { annotations: Transaction.addToHistory.of(false) }
    : null,
);

const historyKey = Facet.define<string, string | null>({ combine: (values) => values[0] ?? null });

/** History config shared by the live editor and kept copies, so restored stacks behave the same. */
const historyExtension = history();
const DETACHED_EXTENSIONS: Extension = [historyExtension, recordedEdits];

interface Kept {
  state: EditorState;
  /** The note text this state matches; compared by identity first, so unchanged notes cost nothing. */
  text: string;
}

let mounted: { key: string; view: EditorView } | null = null;
const kept = new Map<string, Kept>();
/**
 * Where each kept note was scrolled, as CodeMirror's own scroll snapshot (a document position
 * plus offset, restored against the line box). Pixels wouldn't do: a remounted editor
 * re-estimates the heights of lines it hasn't rendered, wrapped lines especially.
 */
const scrollTops = new Map<string, StateEffect<unknown>>();

/** When a kept note was first seen missing from the notes; dropped after PRUNE_AFTER_MS. */
const missingSince = new Map<string, number>();
/** Long enough for a "Closed · Undo" toast, or cloud sync bringing a closed note back. */
const PRUNE_AFTER_MS = 5 * 60 * 1000;

/** Bumped by resetNoteHistory; App keys the editor by it so the open note remounts fresh. */
let generation = 0;
const generationListeners = new Set<() => void>();

const toKept = (state: EditorState): Kept => ({
  state: EditorState.fromJSON(state.toJSON(FIELDS), { extensions: DETACHED_EXTENSIONS }, FIELDS),
  text: state.doc.toString(),
});

/** Applies a change from outside (sync, other windows) without recording it. */
const applyExternal = (entry: Kept, text: string): Kept => {
  const change = diffText(entry.state.doc.toString(), normalizeLineEndings(text));
  if (!change) return { state: entry.state, text };
  return {
    state: entry.state.update({ changes: change, annotations: Transaction.addToHistory.of(false) }).state,
    text,
  };
};

const forget = (key: string) => {
  kept.delete(key);
  scrollTops.delete(key);
  missingSince.delete(key);
};

/**
 * Tracks which note the editor shows; keeps its state when the editor unmounts.
 * react-codemirror can create the next note's view before destroying this one, and by
 * destroy this view's DOM is detached, so the scroll position is remembered as it changes.
 */
const tracker = ViewPlugin.define((view) => {
  const key = view.state.facet(historyKey);
  const createdIn = generation;
  if (key !== null) {
    mounted = { key, view };
    kept.delete(key); // The live editor owns it now.
  }
  let snapshot: StateEffect<unknown> | null = null;
  const onScroll = () => { snapshot = view.scrollSnapshot(); };
  view.scrollDOM.addEventListener('scroll', onScroll, { passive: true });
  return {
    destroy() {
      view.scrollDOM.removeEventListener('scroll', onScroll);
      if (key === null) return;
      if (mounted?.view === view) mounted = null;
      else if (mounted?.key === key) return; // Another view already shows this note (StrictMode remount).
      if (createdIn !== generation) return; // Notes were replaced since; this history is stale.
      kept.set(key, toKept(view.state));
      if (snapshot) scrollTops.set(key, snapshot);
      else scrollTops.delete(key);
    },
  };
});

const editorBase: Extension = [historyExtension, keymap.of(historyKeymap), recordedEdits, externalNotRecorded, tracker];

/**
 * History key for a note. Notes in the ?v= shared view get their own namespace: their ids
 * can equal local notes' ids (a link shared from this device).
 */
export const historyKeyFor = (noteId: string, shared: boolean) => (shared ? `shared:${noteId}` : noteId);

/** Editor extensions for the note with this history key. Pass basicSetup `history: false`. */
export const noteEditorExtension = (key: string): Extension => [editorBase, historyKey.of(key)];

/** react-codemirror `initialState` restoring a note's kept state, if this window has one. */
export function initialEditorState(key: string, text: string) {
  const entry = kept.get(key);
  if (!entry) return undefined;
  const synced = entry.text === text ? entry : applyExternal(entry, text);
  kept.set(key, synced);
  return { json: synced.state.toJSON(FIELDS), fields: FIELDS };
}

/**
 * Scrolls a freshly mounted note's editor back to where it was when last closed in this window.
 * If the note changed meanwhile, CodeMirror clips the snapshot's position to the document.
 */
export function restoreScroll(key: string, view: EditorView) {
  const snapshot = scrollTops.get(key);
  scrollTops.delete(key);
  if (snapshot) view.dispatch({ effects: snapshot });
}

/**
 * Drops every kept history and makes the open editor start a fresh one (App remounts it on the
 * generation change). Call after replacing every note (backup import, joining sync) or leaving
 * the shared view: an old stack rebased onto unrelated text would undo into garbage.
 */
export function resetNoteHistory() {
  kept.clear();
  scrollTops.clear();
  missingSince.clear();
  generation += 1;
  generationListeners.forEach((listener) => listener());
}

export const subscribeHistoryGeneration = (listener: () => void) => {
  generationListeners.add(listener);
  return () => { generationListeners.delete(listener); };
};

export const getHistoryGeneration = () => generation;

/**
 * Applies changed note texts from outside the editor (cloud sync, other windows) to the open
 * editor and every kept history, unrecorded. Must run in the same task as the atom write
 * (App's synchronous store.sub), so a keystroke can't send the editor's stale text back.
 * Local notes only: the shared view never receives outside changes. Also drops histories of
 * notes that have been gone for a while.
 */
export function syncExternalTexts(tabs: ReadonlyArray<{ id: string; text: string }>) {
  for (const tab of tabs) {
    if (mounted?.key === tab.id) {
      const { view } = mounted;
      const change = diffText(view.state.doc.toString(), normalizeLineEndings(tab.text));
      if (change) view.dispatch({ changes: change, annotations: [ExternalChange.of(true), Transaction.addToHistory.of(false)] });
      continue;
    }
    const entry = kept.get(tab.id);
    if (entry && entry.text !== tab.text) kept.set(tab.id, applyExternal(entry, tab.text));
  }

  if (kept.size === 0 && missingSince.size === 0) return;
  const ids = new Set(tabs.map((tab) => tab.id));
  const now = Date.now();
  for (const key of kept.keys()) {
    if (ids.has(key)) {
      missingSince.delete(key);
      continue;
    }
    const since = missingSince.get(key);
    if (since === undefined) missingSince.set(key, now);
    else if (now - since > PRUNE_AFTER_MS) forget(key);
  }
}

/** Identifies one recorded change, for an Undo button that must only undo that change. */
export interface RecordedEdit {
  key: string;
  /** recordedEdits after the change: anything recorded since changes it. */
  seq: number;
  /**
   * undoDepth after the change: an unrecorded remote edit that swallows the change makes
   * CodeMirror drop it from the stack without touching seq, and the top would then be an
   * older (the user's own) step.
   */
  depth: number;
}

const recorded = (key: string, state: EditorState): RecordedEdit => ({
  key,
  seq: state.field(recordedEdits),
  depth: undoDepth(state),
});

const isLatest = (edit: RecordedEdit, state: EditorState) =>
  state.field(recordedEdits) === edit.seq && undoDepth(state) === edit.depth;

/**
 * Records an agent's edit of a local note as one undo step in this window, whether or not
 * the note is open. Call right before writing `next` to tabsAtom; the atom write then finds
 * the editor/history already up to date. `current` is the note's text in tabsAtom.
 */
export function recordAgentEdit(noteId: string, current: string, next: string): RecordedEdit | null {
  const target = normalizeLineEndings(next);
  if (mounted?.key === noteId) {
    const { view } = mounted;
    const steps = agentEditSteps(view.state, target);
    if (!steps) return null;
    for (const step of steps) view.dispatch(step);
    return recorded(noteId, view.state);
  }
  let entry = kept.get(noteId) ?? { state: EditorState.create({ doc: current, extensions: DETACHED_EXTENSIONS }), text: current };
  if (entry.text !== current) entry = applyExternal(entry, current);
  const steps = agentEditSteps(entry.state, target);
  if (!steps) return null;
  let { state } = entry;
  for (const step of steps) state = state.update(step).state;
  kept.set(noteId, { state, text: next });
  return recorded(noteId, state);
}

/**
 * An agent edit as two transactions. Undo puts the cursor back where it was before the undone
 * step, which for an agent edit is wherever the user's cursor happened to be, unrelated to the
 * change. So the cursor is first parked at the change (unrecorded, so history ignores it) to
 * become the undo target, and the edit itself puts the user's own selection back (mapped through
 * the change): the user's cursor never visibly moves, and Cmd+Z lands where the text changed.
 */
function agentEditSteps(state: EditorState, target: string): TransactionSpec[] | null {
  const change = diffText(state.doc.toString(), target);
  if (!change) return null;
  const changes = ChangeSet.of(change, state.doc.length);
  return [
    { selection: EditorSelection.cursor(change.from), annotations: [ExternalChange.of(true), Transaction.addToHistory.of(false)] },
    {
      changes,
      selection: state.selection.map(changes),
      annotations: [ExternalChange.of(true), AgentChange.of(true), isolateHistory.of('full'), Transaction.userEvent.of('agent')],
    },
  ];
}

/**
 * Undoes `edit` if it's still the latest step in its note's history: nothing was typed,
 * undone or recorded there since, and no outside change swallowed it. An open note is undone
 * in the editor, whose onChange saves it; a closed one through `writeText`. Returns false
 * otherwise.
 */
export function undoRecordedEdit(edit: RecordedEdit, writeText: (text: string) => void): boolean {
  if (mounted?.key === edit.key) {
    if (!isLatest(edit, mounted.view.state)) return false;
    return undo(mounted.view);
  }
  const entry = kept.get(edit.key);
  if (!entry || !isLatest(edit, entry.state)) return false;
  let next: EditorState | null = null;
  undo({ state: entry.state, dispatch: (tr) => { next = tr.state; } });
  if (!next) return false;
  const text = (next as EditorState).doc.toString();
  kept.set(edit.key, { state: next, text });
  writeText(text);
  return true;
}
