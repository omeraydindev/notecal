import { createContext } from 'react';

/** Opens a note from inside the transcript (note links in the assistant's text). */
export const OpenNoteContext = createContext<((id: string) => void) | null>(null);
