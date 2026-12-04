[**mutative**](../README.md)

***

[mutative](../README.md) / openDraftStore

# Function: openDraftStore()

> **openDraftStore**\<`T`\>(`options`): [`DraftStore`](../interfaces/DraftStore.md)\<`T`\>

Open the journaled draft stored under `key`, recovering its state from the
last complete records. A draft written in the old format is migrated, and
a torn tail left by an interrupted write is cut away.

## Type Parameters

### T

`T` *extends* `object` = `Record`\<`string`, `unknown`\>

## Parameters

### options

[`DraftPersistenceOptions`](../interfaces/DraftPersistenceOptions.md)

## Returns

[`DraftStore`](../interfaces/DraftStore.md)\<`T`\>
