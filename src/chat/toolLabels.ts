import { getDefaultStore } from 'jotai';
import { tabsAtom } from '../store';

/** Labels for an agent tool call's one-liner: while it runs, once it's done, and when it fails. */
export interface ToolLabel {
  running: string;
  done: string;
  failed: string;
}

const get = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;

const str = (value: unknown, key: string): string | undefined => {
  const v = get(value, key);
  return typeof v === 'string' && v ? v : undefined;
};

/** The note's title from the tool's output, else from its id in the current notes. */
export function noteTitle(input: unknown, output: unknown): string {
  const fromOutput = str(output, 'title') ?? str(get(output, 'opened'), 'title') ?? str(get(output, 'deleted'), 'title');
  if (fromOutput) return fromOutput;
  const id = str(input, 'id');
  return (id && getDefaultStore().get(tabsAtom).tabs.find((t) => t.id === id)?.title) || 'a note';
}

const quote = (s: string) => `"${s.length > 40 ? `${s.slice(0, 40)}…` : s}"`;

export function toolLabel(toolName: string, input: unknown, output: unknown): ToolLabel {
  const title = noteTitle(input, output);
  switch (toolName) {
    case 'list_notes':
      return { running: 'Listing notes', done: 'Listed notes', failed: "Couldn't list notes" };
    case 'read_note':
      return { running: `Reading ${title}`, done: `Read ${title}`, failed: `Couldn't read ${title}` };
    case 'evaluate': {
      const n = (str(input, 'expressions') ?? '').split('\n').filter((l) => l.trim()).length;
      const what = n === 1 ? '1 line' : `${n} lines`;
      return { running: `Evaluating ${what}`, done: `Evaluated ${what}`, failed: `Couldn't evaluate ${what}` };
    }
    case 'search_notes': {
      const q = str(input, 'query') ?? '';
      return { running: `Searching notes for ${quote(q)}`, done: `Searched notes for ${quote(q)}`, failed: "Search failed" };
    }
    case 'preview_changes': {
      const notes = get(output, 'notes');
      const titles = Array.isArray(notes) ? notes.map((n) => str(n, 'title')).filter(Boolean).join(', ') : '';
      return {
        running: 'Previewing changes',
        done: titles ? `Previewed changes to ${titles}` : 'Previewed changes',
        failed: "Couldn't preview changes",
      };
    }
    case 'open_note':
      return { running: `Opening ${title}`, done: `Opened ${title}`, failed: `Couldn't open ${title}` };
    case 'create_note': {
      const t = str(output, 'title') ?? str(input, 'title') ?? 'a note';
      return { running: `Creating ${t}`, done: `Created ${t}`, failed: `Couldn't create ${t}` };
    }
    case 'append_to_note':
      return { running: `Adding to ${title}`, done: `Added to ${title}`, failed: `Couldn't add to ${title}` };
    case 'edit_note':
    case 'write_note':
      return { running: `Editing ${title}`, done: `Edited ${title}`, failed: `Couldn't edit ${title}` };
    case 'move_note': {
      const pos = get(input, 'position');
      return {
        running: `Moving ${title}`,
        done: typeof pos === 'number' ? `Moved ${title} to position ${pos}` : `Moved ${title}`,
        failed: `Couldn't move ${title}`,
      };
    }
    case 'rename_note': {
      const from = str(output, 'previous_title') ?? title;
      const to = str(output, 'title') ?? str(input, 'title') ?? '';
      return { running: `Renaming ${from}`, done: `Renamed ${from} to ${to}`, failed: `Couldn't rename ${from}` };
    }
    case 'delete_note':
      return { running: `Deleting ${title}`, done: `Deleted ${title}`, failed: `Couldn't delete ${title}` };
    default:
      return { running: `Running ${toolName}`, done: `Ran ${toolName}`, failed: `${toolName} failed` };
  }
}
