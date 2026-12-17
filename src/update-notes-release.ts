import type { UpdateEntry } from './update-notes';

// Prepend a version and user-facing changes for every release. Keep older entries for skipped updates.
export const UPDATE_ENTRIES: UpdateEntry[] = [
  { version: '0.1.3', items: ['toutiaoJuejin'] },
  { version: '0.1.2', items: ['toutiaoJuejin'] },
  { version: '0.1.1', items: ['toutiaoJuejin'] },
  { version: '0.1.0', items: ['mediaPublish'] },
];
