import assert from 'node:assert/strict'
import test from 'node:test'
import { AUTHORIZATION_COLUMNS, authorizationColumnValue, selectAuthorizations } from '../src/lib/authorizationTable.ts'

const records = [
  { id: 'a', authorization_no: '10', full_name: '佐藤', seed_purchase_slip: false, farming_plan: true, address: null, prefecture: '青森県', municipality: null, phone: null, crop_type: null, feed_rice_variety: null, notes: null },
  { id: 'b', authorization_no: '2', full_name: '山田', seed_purchase_slip: true, farming_plan: false, address: '岩手県盛岡市', prefecture: '岩手県', municipality: '盛岡市', phone: null, crop_type: null, feed_rice_variety: null, notes: null },
  { id: 'c', authorization_no: '3', full_name: '鈴木', seed_purchase_slip: false, farming_plan: false, address: null, prefecture: '青森県', municipality: null, phone: null, crop_type: null, feed_rice_variety: null, notes: null },
]

test('authorization columns cover every displayed data field', () => {
  assert.equal(AUTHORIZATION_COLUMNS.length, 13)
  const keys = AUTHORIZATION_COLUMNS.map(({ key }) => key)
  assert.equal(keys[keys.indexOf('seed_purchase_slip') - 1], 'authorization_received')
  assert.equal(authorizationColumnValue({ ...records[0], authorization_received: false }, 'authorization_received'), '未受領')
  assert.equal(authorizationColumnValue({ ...records[0], authorization_received: true }, 'authorization_received'), '受領済み')
  assert.equal(AUTHORIZATION_COLUMNS[2].key, 'purchase_status')
  assert.equal(AUTHORIZATION_COLUMNS.at(-1).key, 'notes')
  assert.equal(authorizationColumnValue(records[0], 'address'), '')
  assert.equal(authorizationColumnValue(records[0], 'seed_purchase_slip'), 'なし')
  assert.equal(authorizationColumnValue(records[1], 'seed_purchase_slip'), 'あり')
})

test('purchase presence is displayed, filtered, and sorted by linked detail IDs', () => {
  const purchaseIds = new Set(['a', 'c'])
  assert.equal(authorizationColumnValue(records[0], 'purchase_status', purchaseIds), 'あり')
  assert.equal(authorizationColumnValue(records[1], 'purchase_status', purchaseIds), 'なし')
  assert.equal(authorizationColumnValue(records[1], 'purchase_status', null), '確認不可')
  assert.deepEqual(selectAuthorizations(records, { purchase_status: ['あり'] }, null, {}, purchaseIds).map((item) => item.id), ['a', 'c'])
  assert.deepEqual(selectAuthorizations(records, {}, { key: 'purchase_status', direction: 'asc' }, {}, purchaseIds).map((item) => item.id), ['b', 'a', 'c'])
  assert.deepEqual(selectAuthorizations(records, {}, { key: 'purchase_status', direction: 'desc' }, {}, purchaseIds).map((item) => item.id), ['a', 'c', 'b'])
})

test('number sorting is numeric and default order is preserved', () => {
  assert.deepEqual(selectAuthorizations(records, {}, null).map((item) => item.id), ['a', 'b', 'c'])
  assert.deepEqual(selectAuthorizations(records, {}, { key: 'authorization_no', direction: 'asc' }).map((item) => item.id), ['b', 'c', 'a'])
  assert.deepEqual(selectAuthorizations(records, {}, { key: 'authorization_no', direction: 'desc' }).map((item) => item.id), ['a', 'c', 'b'])
})

test('flags and blank values can be filtered together', () => {
  const filtered = selectAuthorizations(records, { seed_purchase_slip: ['なし'], address: [''] }, null)
  assert.deepEqual(filtered.map((item) => item.id), ['a', 'c'])
  assert.deepEqual(selectAuthorizations(records, { prefecture: [] }, null), [])
})

test('text filtering combines with checked values and matches Japanese width variants', () => {
  assert.deepEqual(selectAuthorizations(records, {}, null, { authorization_no: '２' }).map((item) => item.id), ['b'])
  assert.deepEqual(selectAuthorizations(records, { prefecture: ['青森県'] }, null, { full_name: '鈴' }).map((item) => item.id), ['c'])
  assert.deepEqual(selectAuthorizations(records, {}, null, { address: '盛岡' }).map((item) => item.id), ['b'])
  const withNotes = records.map((record) => record.id === 'b' ? { ...record, notes: '書類確認が必要' } : record)
  assert.deepEqual(selectAuthorizations(withNotes, {}, null, { notes: '書類確認' }).map((item) => item.id), ['b'])
  assert.deepEqual(selectAuthorizations(withNotes, { notes: [''] }, null).map((item) => item.id), ['a', 'c'])
})
