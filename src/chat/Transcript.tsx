import { Fragment, memo, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { useAtomValue } from 'jotai';
import { selectAtom } from 'jotai/utils';
import type { DynamicToolUIPart } from 'ai';
import { CircleAlert, RotateCcw } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Bubble, BubbleContent } from '@/components/ui/bubble';
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '@/components/ui/message-scroller';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceLine,
  TraceTitle,
} from '@/components/ui/trace';
import { tabsAtom } from '../store';
import { getTurn, getTurnsVersion, subscribeTurns, type ChatContext, type ChatMessage } from './agent';
import ContextChip from './ContextChip';
import Markdown from './Markdown';
import { OpenNoteContext } from './openNoteContext';
import TurnOverview from './TurnOverview';
import { noteTitle, toolLabel } from './toolLabels';

type Part = ChatMessage['parts'][number];

interface Props {
  messages: ChatMessage[];
  /** A response is being generated (submitted or streaming). */
  busy: boolean;
  error: Error | undefined;
  onRetry: () => void;
  onOpenSetup: () => void;
  onOpenNote: (id: string) => void;
}

/** A user message and the assistant messages answering it. */
interface Exchange {
  user: ChatMessage;
  replies: ChatMessage[];
}

function groupExchanges(messages: ChatMessage[]): Exchange[] {
  const out: Exchange[] = [];
  for (const m of messages) {
    if (m.role === 'user') out.push({ user: m, replies: [] });
    else if (m.role === 'assistant' && out.length) out.at(-1)!.replies.push(m);
  }
  return out;
}

const userText = (m: ChatMessage) =>
  m.parts
    .filter((p): p is Extract<Part, { type: 'text' }> => p.type === 'text')
    .map((p) => p.text)
    .join('\n');

export default memo(Transcript);

function Transcript({ messages, busy, error, onRetry, onOpenSetup, onOpenNote }: Props) {
  // Re-render when a turn logs a change (the overview cards read the log).
  useSyncExternalStore(subscribeTurns, getTurnsVersion);
  const exchanges = groupExchanges(messages);

  if (!exchanges.length) return null;

  return (
    <OpenNoteContext.Provider value={onOpenNote}>
      <MessageScrollerProvider autoScroll defaultScrollPosition="end">
        <MessageScroller>
          <MessageScrollerViewport aria-label="Chat messages">
            <MessageScrollerContent className="gap-5 px-4 py-4">
              {exchanges.map((ex, i) => {
                const last = i === exchanges.length - 1;
                const streaming = last && busy;
                const turn = getTurn(ex.user.id);
                const context = ex.user.metadata?.context;
                return (
                  <Fragment key={ex.user.id}>
                    <MessageScrollerItem messageId={ex.user.id} scrollAnchor className="flex flex-col items-end">
                      <Bubble variant="muted" align="end">
                        <BubbleContent className="flex flex-col items-start gap-1.5">
                          {/* The same chip the composer showed, so it reads as "sent along with this". */}
                          {context && <SentContext context={context} onOpenNote={onOpenNote} />}
                          <span className="max-w-full whitespace-pre-wrap wrap-anywhere">{userText(ex.user)}</span>
                        </BubbleContent>
                      </Bubble>
                    </MessageScrollerItem>
                    {ex.replies.map((reply) => (
                      <MessageScrollerItem key={reply.id} messageId={reply.id} className="flex flex-col gap-2.5">
                        <AssistantParts messageId={reply.id} parts={reply.parts} streaming={streaming} />
                      </MessageScrollerItem>
                    ))}
                    {last && busy && !ex.replies.length && (
                      <MessageScrollerItem>
                        <Trace>
                          <TraceLine status="running">
                            <TraceTitle>Working</TraceTitle>
                          </TraceLine>
                        </Trace>
                      </MessageScrollerItem>
                    )}
                    {turn && turn.changes.length > 0 && !streaming && (
                      <MessageScrollerItem>
                        <TurnOverview turn={turn} onOpenNote={onOpenNote} />
                      </MessageScrollerItem>
                    )}
                    {last && error && !busy && (
                      <MessageScrollerItem>
                        <Alert variant="destructive">
                          <CircleAlert />
                          <AlertDescription className="flex min-w-0 flex-col items-start gap-2 wrap-anywhere">
                            {error.message}
                            <span className="flex gap-2">
                              <Button variant="outline" size="sm" onClick={onRetry}>
                                <RotateCcw /> Retry
                              </Button>
                              {/^Key rejected|^Model not found|^Choose|^Enter|^Connect/.test(error.message) && (
                                <Button variant="outline" size="sm" onClick={onOpenSetup}>
                                  Open setup
                                </Button>
                              )}
                            </span>
                          </AlertDescription>
                        </Alert>
                      </MessageScrollerItem>
                    )}
                  </Fragment>
                );
              })}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton />
        </MessageScroller>
      </MessageScrollerProvider>
    </OpenNoteContext.Provider>
  );
}

/** A sent message's note chip; opens the note. Subscribes to that note's existence only, so the
 *  transcript doesn't re-render on every keystroke in the editor. */
function SentContext({ context, onOpenNote }: { context: ChatContext; onOpenNote: (id: string) => void }) {
  const exists = useAtomValue(
    useMemo(() => selectAtom(tabsAtom, (t) => t.tabs.some((tab) => tab.id === context.noteId)), [context.noteId]),
  );
  return <ContextChip context={context} disabled={!exists} onClick={() => onOpenNote(context.noteId)} />;
}

function AssistantParts({ messageId, parts, streaming }: { messageId: string; parts: Part[]; streaming: boolean }) {
  const out: ReactNode[] = [];
  let reads: DynamicToolUIPart[] = [];
  let traces: ReactNode[] = [];

  const flushReads = () => {
    if (!reads.length) return;
    const titles = [
      ...new Set(reads.map((p) => noteTitle(p.input, p.state === 'output-available' ? p.output : undefined))),
    ];
    traces.push(
      <TraceLine key={`reads-${reads[0].toolCallId}`}>
        <TraceTitle>Read {titles.join(', ')}</TraceTitle>
      </TraceLine>,
    );
    reads = [];
  };
  const flushTraces = (key: string) => {
    flushReads();
    if (traces.length) out.push(<Trace key={`trace-${key}`}>{traces}</Trace>);
    traces = [];
  };

  parts.forEach((part, i) => {
    if (part.type === 'dynamic-tool') {
      // Consecutive finished reads collapse into one line: "Read Budget, Trip".
      if (part.toolName === 'read_note' && part.state === 'output-available') {
        reads.push(part);
        return;
      }
      flushReads();
      traces.push(<ToolLine key={part.toolCallId} part={part} streaming={streaming} />);
    } else if (part.type === 'reasoning') {
      flushReads();
      traces.push(
        <Reasoning
          key={`reasoning-${i}`}
          id={`${messageId}:${i}`}
          text={part.text}
          running={streaming && part.state === 'streaming'}
        />,
      );
    } else if (part.type === 'text') {
      flushTraces(String(i));
      if (part.text.trim()) {
        out.push(<Markdown key={`text-${i}`} text={part.text} streaming={streaming && part.state === 'streaming'} />);
      }
    }
  });
  flushTraces('end');
  return <>{out}</>;
}

function ToolLine({ part, streaming }: { part: DynamicToolUIPart; streaming: boolean }) {
  const output = part.state === 'output-available' ? part.output : undefined;
  const label = toolLabel(part.toolName, part.input, output);
  switch (part.state) {
    case 'output-available':
      return (
        <TraceLine>
          <TraceTitle>{label.done}</TraceTitle>
        </TraceLine>
      );
    case 'output-error':
      return (
        <TraceCollapsible>
          <TraceCollapsibleTrigger>
            <TraceLine status="error">
              <TraceTitle>{label.failed}</TraceTitle>
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent className="text-xs whitespace-pre-wrap wrap-anywhere">
            {part.errorText}
          </TraceCollapsibleContent>
        </TraceCollapsible>
      );
    case 'output-denied':
      return (
        <TraceLine status="pending">
          <TraceTitle>Skipped: {label.running}</TraceTitle>
        </TraceLine>
      );
    default:
      // Still running, or left unfinished when the user pressed Stop.
      return streaming ? (
        <TraceLine status="running">
          <TraceTitle>{label.running}</TraceTitle>
        </TraceLine>
      ) : (
        <TraceLine status="pending">
          <TraceTitle>Stopped: {label.running}</TraceTitle>
        </TraceLine>
      );
  }
}

/**
 * When each reasoning part started and finished streaming, keyed by message id + part index.
 * Module-level because the transcript unmounts while setup is open. Parts that arrive already
 * finished (some providers send reasoning in one piece) have no entry and read just "Thought".
 */
const thinkingTimes = new Map<string, { start: number; end?: number }>();
const timesListeners = new Set<() => void>();
let timesVersion = 0;
const subscribeTimes = (listener: () => void) => {
  timesListeners.add(listener);
  return () => void timesListeners.delete(listener);
};
const getTimesVersion = () => timesVersion;

function useThoughtSeconds(id: string, running: boolean): number | null {
  useSyncExternalStore(subscribeTimes, getTimesVersion);
  useEffect(() => {
    const times = thinkingTimes.get(id);
    if (running && !times) {
      thinkingTimes.set(id, { start: Date.now() });
    } else if (!running && times && times.end === undefined) {
      times.end = Date.now();
      timesVersion++;
      timesListeners.forEach((listener) => listener());
    }
  }, [id, running]);
  const times = thinkingTimes.get(id);
  return times?.end === undefined ? null : Math.max(1, Math.round((times.end - times.start) / 1000));
}

const formatSeconds = (s: number) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`);

function Reasoning({ id, text, running }: { id: string; text: string; running: boolean }) {
  const seconds = useThoughtSeconds(id, running);
  if (running) {
    return (
      <TraceLine status="running">
        <TraceTitle>Thinking</TraceTitle>
      </TraceLine>
    );
  }
  const title = seconds === null ? 'Thought' : `Thought for ${formatSeconds(seconds)}`;
  // Some providers only report that the model reasoned, without the text.
  if (!text.trim()) {
    return (
      <TraceLine>
        <TraceTitle>{title}</TraceTitle>
      </TraceLine>
    );
  }
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>
        <TraceLine>
          <TraceTitle>{title}</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="text-xs whitespace-pre-wrap wrap-anywhere">{text}</TraceCollapsibleContent>
    </TraceCollapsible>
  );
}
