import { useContext, useMemo } from 'react';
import { useAtomValue } from 'jotai';
import { selectAtom } from 'jotai/utils';
import { tabsAtom } from '../store';
import ContextChip from './ContextChip';
import { OpenNoteContext } from './openNoteContext';

/**
 * A `[title](note:ID)` link in the assistant's text: a chip that opens the note. It shows the
 * note's current title (renamed since, or a link text that doesn't match), and the link text only
 * once the note is gone. Subscribes to that note's title alone, not to every keystroke.
 */
export default function NoteLink({ id, text }: { id: string; text: string }) {
  const openNote = useContext(OpenNoteContext);
  const title = useAtomValue(
    useMemo(() => selectAtom(tabsAtom, (t) => t.tabs.find((tab) => tab.id === id)?.title ?? null), [id]),
  );
  return (
    <ContextChip
      context={{ noteId: id, title: title ?? text }}
      className="mx-0.5 align-middle"
      disabled={title === null || !openNote}
      onClick={() => openNote?.(id)}
    />
  );
}
