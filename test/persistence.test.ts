import { openDraftStore, PersistenceStorage } from '../src';

interface Draft {
  title?: string;
  body?: string;
  tags?: string[];
}

const createStorage = () => {
  const map = new Map<string, string>();
  const storage: PersistenceStorage = {
    getItem: (key) => (map.has(key) ? map.get(key)! : null),
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
  return { storage, map };
};

const open = (storage: PersistenceStorage, compactAfter?: number) =>
  openDraftStore<Draft>({ storage, key: 'draft', compactAfter });

const readRecords = (raw: string) =>
  raw
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line.slice(line.indexOf(':') + 1)));

test('journals every save with consecutive sequence numbers', () => {
  const { storage, map } = createStorage();
  const store = open(storage);
  store.save({ title: 'a' });
  store.save({ title: 'a', body: 'b' });
  store.save({ title: 'c', body: 'b' });
  expect(store.seq).toBe(3);
  const records = readRecords(map.get('draft')!);
  expect(records.map((record) => record.seq)).toEqual([1, 2, 3]);
  expect(records.map((record) => record.type)).toEqual([
    'change',
    'change',
    'change',
  ]);
  expect(records[0].set).toEqual({ title: 'a' });
  expect(records[1].set).toEqual({ body: 'b' });
  expect(records[2].set).toEqual({ title: 'c' });
});

test('reopens from the last complete save and continues the sequence', () => {
  const { storage } = createStorage();
  const store = open(storage);
  store.save({ title: 'a', body: 'b' });
  store.save({ title: 'a2', body: 'b' });
  const reopened = open(storage);
  expect(reopened.getState()).toEqual({ title: 'a2', body: 'b' });
  expect(reopened.seq).toBe(2);
  reopened.save({ title: 'a3', body: 'b' });
  expect(reopened.seq).toBe(3);
  expect(open(storage).getState()).toEqual({ title: 'a3', body: 'b' });
});

test('a torn tail only loses the incomplete record', () => {
  const { storage, map } = createStorage();
  const store = open(storage);
  store.save({ title: 'a', body: 'b' });
  store.save({ title: 'a2', body: 'b' });
  const complete = map.get('draft')!;
  // A power cut leaves half of the next record behind.
  map.set('draft', `${complete}\n1f2a9b4c:{"v":2,"seq":3,"type":"ch`);
  const recovered = open(storage);
  expect(recovered.getState()).toEqual({ title: 'a2', body: 'b' });
  expect(recovered.seq).toBe(2);
  // The log is repaired, so later saves are still recorded and recovered.
  recovered.save({ title: 'a3', body: 'b' });
  expect(open(storage).getState()).toEqual({ title: 'a3', body: 'b' });
  expect(open(storage).seq).toBe(3);
});

test('a corrupted tail only loses the corrupted record', () => {
  const { storage, map } = createStorage();
  const store = open(storage);
  store.save({ title: 'a', body: 'b' });
  store.save({ title: 'a2', body: 'b' });
  const lines = map.get('draft')!.split('\n');
  // Flip a character of the last record without updating its checksum.
  lines[1] = lines[1].replace('"a2"', '"a3"');
  map.set('draft', lines.join('\n'));
  const recovered = open(storage);
  expect(recovered.getState()).toEqual({ title: 'a', body: 'b' });
  expect(recovered.seq).toBe(1);
});

test('merges fields edited in two windows by their sequence numbers', () => {
  const { storage } = createStorage();
  const windowA = open(storage);
  windowA.save({ title: 't0', body: 'b0' });
  const windowB = open(storage);
  // The other window changes the title.
  windowB.save({ title: 't-B', body: 'b0' });
  // Back in the first window, saving the body must not overwrite the title.
  const merged = windowA.save({ title: 't0', body: 'b-A' });
  expect(merged).toEqual({ title: 't-B', body: 'b-A' });
  expect(open(storage).getState()).toEqual({ title: 't-B', body: 'b-A' });
  // A field changed on both sides is decided by the later sequence number.
  windowA.save({ title: 't-A', body: 'b-A' });
  windowB.save({ title: 't-B2', body: 'b-A' });
  expect(open(storage).getState()).toEqual({ title: 't-B2', body: 'b-A' });
});

test('undo then edit does not replay duplicated edits', () => {
  const { storage, map } = createStorage();
  const store = open(storage);
  store.save({ body: 'abc' });
  store.save({ body: '' });
  store.save({ body: 'abcX' });
  expect(open(storage).getState()).toEqual({ body: 'abcX' });
  // A record that was written twice is applied only once.
  const raw = map.get('draft')!;
  const lastLine = raw.split('\n').pop()!;
  map.set('draft', `${raw}\n${lastLine}`);
  expect(open(storage).getState()).toEqual({ body: 'abcX' });
});

test('folds the journal into a snapshot after enough changes', () => {
  const { storage, map } = createStorage();
  const store = open(storage, 3);
  store.save({ title: 't1' });
  store.save({ title: 't2' });
  const beforeFolding = open(storage).getState();
  store.save({ title: 't3' });
  const records = readRecords(map.get('draft')!);
  expect(records).toHaveLength(1);
  expect(records[0].type).toBe('snapshot');
  expect(records[0].seq).toBe(3);
  // Recovery is the same before and after folding.
  expect(beforeFolding).toEqual({ title: 't2' });
  expect(open(storage).getState()).toEqual({ title: 't3' });
  // The sequence continues after folding.
  const reopened = open(storage, 3);
  reopened.save({ title: 't4' });
  expect(reopened.seq).toBe(4);
  expect(open(storage).getState()).toEqual({ title: 't4' });
});

test('compact() folds the journal without changing the recovered state', () => {
  const { storage, map } = createStorage();
  const store = open(storage);
  store.save({ title: 't1', body: 'b1' });
  store.save({ title: 't2', body: 'b1' });
  store.compact();
  const records = readRecords(map.get('draft')!);
  expect(records).toHaveLength(1);
  expect(records[0].type).toBe('snapshot');
  expect(records[0].seq).toBe(2);
  expect(open(storage).getState()).toEqual({ title: 't2', body: 'b1' });
  expect(open(storage).seq).toBe(2);
});

test('opens drafts written in the old format', () => {
  const { storage, map } = createStorage();
  map.set('draft', JSON.stringify({ title: 'old', body: 'text' }));
  const store = open(storage);
  expect(store.getState()).toEqual({ title: 'old', body: 'text' });
  expect(store.seq).toBe(0);
  // The old draft is migrated and later saves are journaled on top of it.
  store.save({ title: 'new', body: 'text' });
  expect(store.seq).toBe(1);
  const records = readRecords(map.get('draft')!);
  expect(records.map((record) => record.v)).toEqual([2, 2]);
  expect(open(storage).getState()).toEqual({ title: 'new', body: 'text' });
});

test('opens an empty storage as an empty draft', () => {
  const { storage } = createStorage();
  const store = open(storage);
  expect(store.getState()).toEqual({});
  expect(store.seq).toBe(0);
  store.save({ title: 'a' });
  expect(open(storage).getState()).toEqual({ title: 'a' });
});

test('tracks added and removed fields', () => {
  const { storage } = createStorage();
  const store = open(storage);
  store.save({ title: 't', tags: ['a'] });
  store.save({ title: 't' });
  expect(open(storage).getState()).toEqual({ title: 't' });
});

test('snapshot() records a full state with a new sequence number', () => {
  const { storage, map } = createStorage();
  const store = open(storage);
  store.save({ title: 't1', body: 'b1' });
  store.snapshot({ title: 'full', body: 'state' });
  expect(store.seq).toBe(2);
  const records = readRecords(map.get('draft')!);
  expect(records).toHaveLength(1);
  expect(records[0].type).toBe('snapshot');
  expect(open(storage).getState()).toEqual({ title: 'full', body: 'state' });
});
