[**mutative**](../README.md)

***

[mutative](../README.md) / DraftPersistenceOptions

# Interface: DraftPersistenceOptions

Options of `openDraftStore`.

## Properties

### compactAfter?

> `optional` **compactAfter**: `number`

Fold the journal into a full snapshot once this many change records have
accumulated since the last snapshot. Defaults to `64`.

***

### key

> **key**: `string`

The storage key of the draft.

***

### storage

> **storage**: [`PersistenceStorage`](PersistenceStorage.md)

The storage that holds the journal, e.g. `window.localStorage`.
