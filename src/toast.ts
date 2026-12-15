import { atom, getDefaultStore } from 'jotai';

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface ToastMessage {
  id: number;
  message: string;
  action?: ToastAction;
}

/** The one toast on screen; a new toast replaces the current one. */
export const toastAtom = atom<ToastMessage | null>(null);

let nextId = 1;

/** Shows a short message with an optional action (e.g. Undo). Usable outside React. */
export function showToast(message: string, action?: ToastAction) {
  getDefaultStore().set(toastAtom, { id: nextId++, message, action });
}

/** Removes whatever toast is showing, e.g. when its Undo would act on notes that were replaced. */
export function clearToast() {
  getDefaultStore().set(toastAtom, null);
}

export function dismissToast(id: number) {
  const store = getDefaultStore();
  if (store.get(toastAtom)?.id === id) store.set(toastAtom, null);
}
