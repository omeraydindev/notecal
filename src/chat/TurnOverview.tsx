import { useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useAtomValue } from 'jotai';
import { Badge } from '@/components/ui/badge';
import { ArrowUpRight, Redo2, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CodeBlock, CodeBlockContent, CodeBlockLine } from '@/components/ui/code-block';
import { TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger } from '@/components/ui/trace';
import { tabsAtom } from '../store';
import { getHistoryGeneration, subscribeHistoryGeneration } from '../noteHistory';
import { noteResults, reapplyNoteChanges, revertNoteChanges, type AgentChange } from '../webMcpTools';
import { countChanges, diffLines, type DiffLine } from './lineDiff';
import type { Turn } from './agent';

/** One note's net change over a turn. */
interface NoteSummary {
  id: string;
  title: string;
  changes: AgentChange[];
  created: boolean;
  deleted: boolean;
  /** Text before and after the turn, when the text changed (or the note was created/deleted). */
  before?: string;
  after?: string;
  renamedFrom?: string;
  moved: boolean;
}

const idOf = (c: AgentChange) => (c.kind === 'create' || c.kind === 'delete' ? c.note.id : c.noteId);

function summarize(changes: readonly AgentChange[]): NoteSummary[] {
  const byNote = new Map<string, AgentChange[]>();
  for (const c of changes) {
    const list = byNote.get(idOf(c));
    if (list) list.push(c);
    else byNote.set(idOf(c), [c]);
  }
  const out: NoteSummary[] = [];
  for (const [id, list] of byNote) {
    const created = list.find((c) => c.kind === 'create');
    const deleted = list.findLast((c) => c.kind === 'delete');
    // Created and deleted within one turn: nothing to show or undo.
    if (created && deleted) continue;
    const texts = list.filter((c) => c.kind === 'text');
    const renames = list.filter((c) => c.kind === 'rename');
    let before = texts[0]?.before;
    let after = texts.at(-1)?.after;
    if (created) {
      before = '';
      after = after ?? created.note.text;
    }
    if (deleted) {
      before = before ?? deleted.note.text;
      after = '';
    }
    const lastTitle =
      renames.at(-1)?.to ?? (created ? created.note.title : deleted ? deleted.note.title : (texts.at(-1)?.title ?? ''));
    out.push({
      id,
      title: lastTitle,
      changes: list,
      created: Boolean(created),
      deleted: Boolean(deleted),
      before,
      after,
      renamedFrom: created ? undefined : renames[0]?.from,
      moved: list.some((c) => c.kind === 'move'),
    });
  }
  return out;
}

interface Props {
  turn: Turn;
  onOpenNote: (id: string) => void;
}

/** The end-of-turn card: every note the agent changed, with its diff and an Undo. */
export default function TurnOverview({ turn, onOpenNote }: Props) {
  // turn.changes is replaced (not mutated) on every logged change.
  const summaries = useMemo(() => summarize(turn.changes), [turn.changes]);
  const generation = useSyncExternalStore(subscribeHistoryGeneration, getHistoryGeneration);
  if (!summaries.length) return null;
  // Import, sync join or leaving the shared view replaced every note since this turn.
  const replaced = generation !== turn.generation;
  return (
    <div className="rounded-lg border">
      <p className="border-b px-3 py-2 text-xs text-muted-foreground">
        {summaries.length === 1 ? '1 note changed' : `${summaries.length} notes changed`}
      </p>
      <ul className="divide-y">
        {summaries.map((s) => (
          <NoteRow key={s.id} summary={s} replaced={replaced} onOpenNote={onOpenNote} />
        ))}
      </ul>
    </div>
  );
}

function NoteRow({
  summary,
  replaced,
  onOpenNote,
}: {
  summary: NoteSummary;
  replaced: boolean;
  onOpenNote: (id: string) => void;
}) {
  const tabs = useAtomValue(tabsAtom).tabs;
  const [undone, setUndone] = useState(false);
  // Why the last Undo/Redo was refused (the note changed since, …).
  const [refusal, setRefusal] = useState<string | null>(null);
  const diff = useMemo(
    () =>
      summary.before !== undefined && summary.after !== undefined ? diffLines(summary.before, summary.after) : null,
    [summary.before, summary.after],
  );
  const counts = diff ? countChanges(diff) : null;
  const exists = tabs.some((t) => t.id === summary.id);

  const tags = [
    summary.created && 'new',
    summary.deleted && 'deleted',
    summary.renamedFrom !== undefined && `was ${summary.renamedFrom}`,
    summary.moved && 'moved',
  ].filter((t): t is string => Boolean(t));

  const undo = () => {
    const reason = revertNoteChanges(summary.changes);
    setRefusal(reason && `Can't undo: ${reason}.`);
    if (!reason) setUndone(true);
  };
  const redo = () => {
    const reason = reapplyNoteChanges(summary.changes);
    setRefusal(reason && `Can't redo: ${reason}.`);
    if (!reason) setUndone(false);
  };

  const header = (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className="truncate font-medium text-foreground">{summary.title}</span>
      {tags.map((tag) => (
        <Badge key={tag} variant="secondary" className="shrink-0 font-normal">
          {tag}
        </Badge>
      ))}
      {counts && !summary.deleted && (counts.added > 0 || counts.removed > 0) && (
        <span className="flex shrink-0 gap-1 text-xs tabular-nums">
          {counts.added > 0 && <span className="text-primary">+{counts.added}</span>}
          {counts.removed > 0 && <span className="text-destructive">−{counts.removed}</span>}
        </span>
      )}
    </span>
  );

  // Open and Undo stay on the title row; an expanded diff gets the card's full width below it.
  // 32px icon buttons for touch, pulled into the row's padding so the row keeps its height.
  const actions = (
    <>
      {exists && !summary.deleted && (
        <Button
          variant="ghost"
          size="icon-sm"
          className="-my-1"
          aria-label={`Open ${summary.title}`}
          title="Open note"
          onClick={() => onOpenNote(summary.id)}
        >
          <ArrowUpRight />
        </Button>
      )}
      {undone ? (
        <Button
          variant="ghost"
          size="icon-sm"
          className="-my-1"
          aria-label={`Redo changes to ${summary.title}`}
          title="Redo"
          disabled={replaced}
          onClick={redo}
        >
          <Redo2 />
        </Button>
      ) : (
        <Button
          variant="ghost"
          size="icon-sm"
          className="-my-1"
          aria-label={`Undo changes to ${summary.title}`}
          title="Undo"
          disabled={replaced}
          onClick={undo}
        >
          <Undo2 />
        </Button>
      )}
    </>
  );

  return (
    <li className="px-3 py-2 text-sm">
      {diff && !summary.deleted ? (
        <TraceCollapsible>
          <div className="flex items-center gap-1">
            <TraceCollapsibleTrigger className="max-w-full min-w-0 flex-1">{header}</TraceCollapsibleTrigger>
            {actions}
          </div>
          <TraceCollapsibleContent className="ml-0 border-l-0 pl-0 pr-0">
            <Diff lines={diff} before={summary.before ?? ''} after={summary.after ?? ''} />
          </TraceCollapsibleContent>
        </TraceCollapsible>
      ) : (
        <div className="flex items-center gap-1">
          <div className="min-w-0 flex-1">{header}</div>
          {actions}
        </div>
      )}
      {replaced && (
        <p className="mt-1 text-xs text-muted-foreground">
          Notes were replaced since, so this can't be undone or redone.
        </p>
      )}
      {!replaced && refusal && <p className="mt-1 text-xs text-muted-foreground">{refusal}</p>}
    </li>
  );
}

/** Room for the +/− marker (absolutely placed at the line's start) before the text. */
const LINE_PAD = 'group-data-[size=sm]/code-block:ps-5';

/** Lines kept around each change; longer unchanged runs fold into "⋯". */
const CONTEXT = 2;

function Diff({ lines, before, after }: { lines: DiffLine[]; before: string; after: string }) {
  // Computed when the row is expanded (this component only mounts then).
  const oldResults = useMemo(() => noteResults(before), [before]);
  const newResults = useMemo(() => noteResults(after), [after]);

  const keep = lines.map((l, i) => {
    if (l.kind !== 'same') return true;
    for (let d = -CONTEXT; d <= CONTEXT; d++) if (lines[i + d] && lines[i + d].kind !== 'same') return true;
    return false;
  });
  // Blank context lines at the edges of a shown run (next to a "⋯" or the block's start/end)
  // only add empty space; drop them. Blank lines between shown lines stay.
  const blankContext = (i: number) => lines[i].kind === 'same' && lines[i].text.trim() === '';
  for (let i = 0; i < lines.length; i++) {
    if (keep[i] && (i === 0 || !keep[i - 1]))
      for (let k = i; k < lines.length && keep[k] && blankContext(k); k++) keep[k] = false;
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    if (keep[i] && (i === lines.length - 1 || !keep[i + 1]))
      for (let k = i; k >= 0 && keep[k] && blankContext(k); k--) keep[k] = false;
  }

  const rows: ReactNode[] = [];
  lines.forEach((l, i) => {
    if (!keep[i]) {
      if (i === 0 || keep[i - 1]) {
        rows.push(
          <CodeBlockLine key={`fold-${i}`} className={`${LINE_PAD} text-muted-foreground`}>
            ⋯
          </CodeBlockLine>,
        );
      }
      return;
    }
    const result = l.kind === 'removed' ? oldResults[l.oldLine - 1] : newResults[l.newLine - 1];
    rows.push(
      <CodeBlockLine key={i} variant={l.kind === 'same' ? 'default' : l.kind} className={LINE_PAD}>
        <span className="flex gap-3">
          <span className="min-w-0 flex-1 whitespace-pre-wrap">{l.text}</span>
          {result && <span className="shrink-0 text-primary">{result}</span>}
        </span>
      </CodeBlockLine>,
    );
  });

  return (
    <CodeBlock size="sm" className="mt-1">
      <CodeBlockContent wrap className="max-h-64">
        {rows}
      </CodeBlockContent>
    </CodeBlock>
  );
}
