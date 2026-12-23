import assert from 'node:assert/strict'
import test from 'node:test'
import { changeInspectionPeriodUnit, inspectionMonthOptions, matchesInspectionPeriod } from '../src/lib/inspectionPeriod.ts'

const rows = [
  { id: 'earlier', inspection_date: '2026-09-28', purchase_date: '2026-09-03' },
  { id: 'start', inspection_date: '2026-09-29', purchase_date: '2026-09-04' },
  { id: 'end', inspection_date: '2026-10-01', purchase_date: '2026-09-03' },
  { id: 'undated', inspection_date: null, purchase_date: '2026-09-03' },
]
const selected = period => rows.filter(row => matchesInspectionPeriod(row, period)).map(row => row.id)

test('inspection date boundaries are inclusive and open ended', () => {
  assert.deepEqual(selected({ start: '2026-09-29', end: '2026-10-01' }), ['start', 'end'])
  assert.deepEqual(selected({ start: '2026-10-01', end: '' }), ['end'])
  assert.deepEqual(selected({ start: '', end: '2026-09-29' }), ['earlier', 'start'])
})

test('undated records remain in unrestricted totals but never match a date range', () => {
  assert.deepEqual(selected({ start: '', end: '' }), ['earlier', 'start', 'end', 'undated'])
  assert.deepEqual(selected({ start: '2026-09-03', end: '2026-09-03' }), [])
})

test('reversed periods yield no records', () => {
  assert.deepEqual(selected({ start: '2026-10-01', end: '2026-09-29' }), [])
})

test('month ranges include the entire first and last months', () => {
  assert.deepEqual(selected({ unit: 'month', start: '2026-09', end: '2026-09' }), ['earlier', 'start'])
  assert.deepEqual(selected({ unit: 'month', start: '2026-09', end: '2026-10' }), ['earlier', 'start', 'end'])
  assert.deepEqual(selected({ unit: 'month', start: '2026-10', end: '2026-09' }), [])
  assert.deepEqual(inspectionMonthOptions('2026-11-01', '2027-02-28'), ['2026-11', '2026-12', '2027-01', '2027-02'])
  assert.deepEqual(changeInspectionPeriodUnit({ unit: 'month', start: '2028-02', end: '2028-02' }, 'day'), { unit: 'day', start: '2028-02-01', end: '2028-02-29' })
})
