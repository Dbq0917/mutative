/**
 * Journaled persistence for immutable draft states.
 *
 * `openDraftStore` keeps an append-only journal of field-level changes for a
 * draft held in a `localStorage`-like storage. Every save is recorded with a
 * consecutive sequence number, recovery replays the journal from the last
 * snapshot, a torn tail only loses the incomplete record, fields edited on
 * either side are merged by their sequence numbers, and the journal is folded
 * into a full snapshot once it grows past `compactAfter` records. Drafts
 * written by the previous format (a plain JSON serialization of the state)
 * are migrated on open.
 */
const recordVersion = 2;
const defaultCompactAfter = 64;

/**
 * A minimal synchronous storage, compatible with `localStorage`.
 */
export interface PersistenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * Options of `openDraftStore`.
 */
export interface DraftPersistenceOptions {
  /**
   * The storage that holds the journal, e.g. `window.localStorage`.
   */
  storage: PersistenceStorage;
  /**
   * The storage key of the draft.
   */
  key: string;
  /**
   * Fold the journal into a full snapshot once this many change records have
   * accumulated since the last snapshot. Defaults to `64`.
   */
  compactAfter?: number;
}

/**
 * A journaled draft. The state is a plain object whose top-level fields are
 * the unit of change tracking and merging.
 */
export interface DraftStore<T extends object = Record<string, unknown>> {
  /**
   * The sequence number of the last journaled record.
   */
  readonly seq: number;
  /**
   * The current recovered state.
   */
  getState(): T;
  /**
   * Journal the fields that changed between the state of the last `save` and
   * `next`, then return the merged state. Fields that were changed through
   * another store since the last `save` are folded in first, so a field that
   * was only changed on one side is kept, and a field that was changed on
   * both sides is decided by the sequence number of its last change.
   */
  save(next: T): T;
  /**
   * Record `next` as a full snapshot with a new sequence number, replacing
   * the journal.
   */
  snapshot(next: T): T;
  /**
   * Fold the journal into a full snapshot without changing the recovered
   * state or its sequence number.
   */
  compact(): void;
}

type Fields = Record<string, unknown>;

interface SnapshotRecord {
  v: 2;
  seq: number;
  type: 'snapshot';
  state: Fields;
}

interface ChangeRecord {
  v: 2;
  seq: number;
  type: 'change';
  set: Fields;
  del: string[];
}

type JournalRecord = SnapshotRecord | ChangeRecord;

const checksumModulus = 4294967291;

// Integrity check over UTF-16 code units, stored as the frame prefix of every
// journal record. It only needs to be deterministic, not interoperable.
function checksum(text: string): number {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 31 + text.charCodeAt(i)) % checksumModulus;
  }
  return hash;
}

function encodeRecord(record: JournalRecord): string {
  const json = JSON.stringify(record);
  return `${checksum(json).toString(16).padStart(8, '0')}:${json}`;
}

function isFields(value: unknown): value is Fields {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isJournalRecord(value: any): value is JournalRecord {
  return (
    isFields(value) &&
    value.v === recordVersion &&
    Number.isSafeInteger(value.seq) &&
    (value.seq as number) >= 0 &&
    ((value.type === 'snapshot' && isFields(value.state)) ||
      (value.type === 'change' &&
        isFields(value.set) &&
        Array.isArray(value.del)))
  );
}

function decodeRecord(line: string): JournalRecord | null {
  const separator = line.indexOf(':');
  if (separator !== 8) return null;
  const crc = parseInt(line.slice(0, separator), 16);
  const json = line.slice(separator + 1);
  if (Number.isNaN(crc) || checksum(json) !== crc) return null;
  try {
    const record = JSON.parse(json);
    return isJournalRecord(record) ? record : null;
  } catch {
    return null;
  }
}

interface Recovered {
  state: Fields;
  seq: number;
  records: JournalRecord[];
  sinceSnapshot: number;
  legacy: boolean;
  torn: boolean;
}

function recover(content: string | null): Recovered {
  const recovered: Recovered = {
    state: {},
    seq: 0,
    records: [],
    sinceSnapshot: 0,
    legacy: false,
    torn: false,
  };
  if (content === null || content === '') return recovered;
  const fieldSeqs = new Map<string, number>();
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === '' && i === lines.length - 1) break;
    const record = decodeRecord(line);
    if (record === null) {
      // A record that is incomplete or fails its integrity check ends the
      // readable log; everything before it is still recovered.
      recovered.torn = true;
      break;
    }
    recovered.records.push(record);
    if (record.type === 'snapshot') {
      if (record.seq >= recovered.seq) {
        recovered.state = { ...record.state };
        fieldSeqs.clear();
        for (const field of Object.keys(record.state)) {
          fieldSeqs.set(field, record.seq);
        }
        recovered.seq = record.seq;
        recovered.sinceSnapshot = 0;
      }
    } else {
      // Apply each field only when the record is newer than the last record
      // that touched it, so replaying a record twice cannot apply it twice.
      for (const field of Object.keys(record.set)) {
        if (record.seq > (fieldSeqs.get(field) ?? -1)) {
          recovered.state[field] = record.set[field];
          fieldSeqs.set(field, record.seq);
        }
      }
      for (const field of record.del) {
        if (record.seq > (fieldSeqs.get(field) ?? -1)) {
          delete recovered.state[field];
          fieldSeqs.set(field, record.seq);
        }
      }
      if (record.seq > recovered.seq) recovered.seq = record.seq;
      recovered.sinceSnapshot += 1;
    }
  }
  if (recovered.torn && recovered.records.length === 0) {
    try {
      const legacy = JSON.parse(content);
      if (isFields(legacy) && legacy.v !== recordVersion) {
        // The old format is a plain JSON serialization of the draft state.
        recovered.state = legacy;
        recovered.legacy = true;
        recovered.torn = false;
      }
    } catch {
      // Not the old format either; start from an empty state.
    }
  }
  return recovered;
}

function snapshotRecord(seq: number, state: Fields): SnapshotRecord {
  return { v: recordVersion, seq, type: 'snapshot', state };
}

/**
 * Open the journaled draft stored under `key`, recovering its state from the
 * last complete records. A draft written in the old format is migrated, and
 * a torn tail left by an interrupted write is cut away.
 */
export function openDraftStore<T extends object = Record<string, unknown>>(
  options: DraftPersistenceOptions
): DraftStore<T> {
  const { storage, key } = options;
  const compactAfter = Math.max(
    1,
    Math.floor(options.compactAfter ?? defaultCompactAfter)
  );
  const writeJournal = (records: JournalRecord[]) => {
    storage.setItem(key, records.map(encodeRecord).join('\n'));
  };
  let recovered = recover(storage.getItem(key));
  if (recovered.legacy || recovered.torn) {
    // Migrate the old format and cut away a torn tail, so that the log only
    // ever holds complete records that later saves can append to.
    const record = snapshotRecord(recovered.seq, recovered.state);
    writeJournal([record]);
    recovered = {
      state: recovered.state,
      seq: recovered.seq,
      records: [record],
      sinceSnapshot: 0,
      legacy: false,
      torn: false,
    };
  }
  let state = recovered.state;
  let seq = recovered.seq;
  return {
    get seq() {
      return seq;
    },
    getState() {
      return state as T;
    },
    save(next: T) {
      const current = recover(storage.getItem(key));
      const nextFields = next as Fields;
      const set: Fields = {};
      const del: string[] = [];
      // Diff against the state of the last save, so that only the fields
      // this side actually changed are journaled.
      for (const field of Object.keys(nextFields)) {
        if (!Object.is(state[field], nextFields[field])) {
          set[field] = nextFields[field];
        }
      }
      for (const field of Object.keys(state)) {
        if (!(field in nextFields)) del.push(field);
      }
      if (Object.keys(set).length === 0 && del.length === 0) {
        state = current.state;
        seq = current.seq;
        return state as T;
      }
      const record: ChangeRecord = {
        v: recordVersion,
        seq: current.seq + 1,
        type: 'change',
        set,
        del,
      };
      const merged: Fields = { ...current.state, ...set };
      for (const field of del) delete merged[field];
      if (current.sinceSnapshot + 1 >= compactAfter) {
        writeJournal([snapshotRecord(record.seq, merged)]);
      } else {
        writeJournal([...current.records, record]);
      }
      state = merged;
      seq = record.seq;
      return state as T;
    },
    snapshot(next: T) {
      const current = recover(storage.getItem(key));
      const record = snapshotRecord(current.seq + 1, {
        ...(next as Fields),
      });
      writeJournal([record]);
      state = record.state;
      seq = record.seq;
      return state as T;
    },
    compact() {
      const current = recover(storage.getItem(key));
      if (current.records.length === 0) return;
      writeJournal([snapshotRecord(current.seq, current.state)]);
      state = current.state;
      seq = current.seq;
    },
  };
}
