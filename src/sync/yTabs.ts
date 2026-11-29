import * as Y from 'yjs';
import type { NoteTab } from '../types';
import { diffText } from '../textDiff';
import { base64ToBytes, bytesToBase64 } from './syncCrypto';

/**
 * Yjs shape of a synced notebook:
 *   order: Y.Array<string>            tab ids in display order
 *   tabs:  Y.Map<Y.Map>               id → { title: string, text: Y.Text, deletedSV?: string }
 *
 * Tab text is a Y.Text so concurrent edits merge per character; titles and
 * order are last-writer-wins. The active tab and lastModified are per-device.
 *
 * Closing a tab is a soft delete that records the closing device's state
 * vector. If another device concurrently typed into the tab (text the closer
 * hadn't seen), every device shows the tab again instead of losing that text.
 */

export type SyncedTab = Pick<NoteTab, 'id' | 'title' | 'text'>;

const getOrder = (doc: Y.Doc) => doc.getArray<string>('order');
const getTabs = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>('tabs');

const isVisible = (entry: Y.Map<unknown>) => {
  const deletedSV = entry.get('deletedSV');
  if (typeof deletedSV !== 'string') return true;
  const text = entry.get('text');
  if (!(text instanceof Y.Text)) return false;
  const seen = Y.decodeStateVector(base64ToBytes(deletedSV));
  for (let item = text._start; item; item = item.right) {
    if (!item.deleted && item.id.clock + item.length > (seen.get(item.id.client) ?? 0)) return true;
  }
  return false;
};

export const readTabs = (doc: Y.Doc): SyncedTab[] => {
  const tabsMap = getTabs(doc);
  const seen = new Set<string>();
  const ids: string[] = [];
  // Concurrent reorders can leave duplicates or dangling ids; normalize on read.
  for (const id of [...getOrder(doc).toArray(), ...tabsMap.keys()]) {
    const entry = tabsMap.get(id);
    if (!seen.has(id) && entry && isVisible(entry)) ids.push(id);
    seen.add(id);
  }

  return ids.map((id) => {
    const tab = tabsMap.get(id)!;
    const title = tab.get('title');
    const text = tab.get('text');
    return {
      id,
      title: typeof title === 'string' ? title : 'New Note',
      text: text instanceof Y.Text ? text.toString() : '',
    };
  });
};

const applyTextDiff = (ytext: Y.Text, next: string) => {
  const change = diffText(ytext.toString(), next);
  if (!change) return;
  if (change.to > change.from) ytext.delete(change.from, change.to - change.from);
  if (change.insert) ytext.insert(change.from, change.insert);
};

/**
 * Bring the doc in line with the local tab list. Only changed fields are
 * written, so calling this with an unchanged list produces no Yjs update.
 */
export const writeTabs = (doc: Y.Doc, tabs: SyncedTab[], origin: unknown) => {
  doc.transact(() => {
    const tabsMap = getTabs(doc);
    const order = getOrder(doc);
    const nextIds = new Set(tabs.map((tab) => tab.id));

    for (const [id, entry] of tabsMap.entries()) {
      if (!nextIds.has(id) && isVisible(entry)) {
        entry.set('deletedSV', bytesToBase64(Y.encodeStateVector(doc)));
      }
    }

    for (const tab of tabs) {
      let entry = tabsMap.get(tab.id);
      if (!entry) {
        entry = new Y.Map<unknown>();
        entry.set('text', new Y.Text());
        tabsMap.set(tab.id, entry);
      } else if (!isVisible(entry)) {
        entry.delete('deletedSV'); // Same id re-added locally (e.g. re-import).
      }
      if (entry.get('title') !== tab.title) entry.set('title', tab.title);
      let text = entry.get('text');
      if (!(text instanceof Y.Text)) {
        text = new Y.Text();
        entry.set('text', text);
      }
      applyTextDiff(text as Y.Text, tab.text);
    }

    const currentOrder = order.toArray();
    const nextOrder = tabs.map((tab) => tab.id);
    if (currentOrder.length !== nextOrder.length || currentOrder.some((id, i) => id !== nextOrder[i])) {
      order.delete(0, order.length);
      order.insert(0, nextOrder);
    }
  }, origin);
};
