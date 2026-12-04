[**mutative**](../README.md)

***

[mutative](../README.md) / DraftStore

# Interface: DraftStore\<T\>

A journaled draft. The state is a plain object whose top-level fields are
the unit of change tracking and merging.

## Type Parameters

### T

`T` *extends* `object` = `Record`\<`string`, `unknown`\>

## Properties

### seq

> `readonly` **seq**: `number`

The sequence number of the last journaled record.

## Methods

### compact()

> **compact**(): `void`

Fold the journal into a full snapshot without changing the recovered
state or its sequence number.

#### Returns

`void`

***

### getState()

> **getState**(): `T`

The current recovered state.

#### Returns

`T`

***

### save()

> **save**(`next`): `T`

Journal the fields that changed between the state of the last `save` and
`next`, then return the merged state. Fields that were changed through
another store since the last `save` are folded in first, so a field that
was only changed on one side is kept, and a field that was changed on
both sides is decided by the sequence number of its last change.

#### Parameters

##### next

`T`

#### Returns

`T`

***

### snapshot()

> **snapshot**(`next`): `T`

Record `next` as a full snapshot with a new sequence number, replacing
the journal.

#### Parameters

##### next

`T`

#### Returns

`T`
