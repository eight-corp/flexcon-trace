import assert from 'node:assert/strict'
import test from 'node:test'
import { annualInspectionHistory, expectedHarvestBales } from '../src/lib/authorizationAnnualYield.ts'

test('all years, brands and grades sum actual weights and 30kg paper bags', () => {
  const inspected = { purchase_date: '2026-10-01', inspection_date: '2026-10-02', inspector_name: '検査員', inspection_location: '倉庫', moisture: 15, reason: '形質' }
  const rows = annualInspectionHistory([
    { ...inspected, fiscal_year: 8, brand: 'まっしぐら', grade: '1等', quantity_kg: 1020 },
    { ...inspected, fiscal_year: 8, brand: 'まっしぐら', grade: '2等', quantity_kg: 300 },
    { ...inspected, fiscal_year: 8, brand: '飼料用玄米', grade: '合格', quantity_kg: 1000 },
    { fiscal_year: 7, brand: 'まっしぐら', grade: null, quantity_kg: 60 },
  ], [{ ...inspected, fiscal_year: 8, brand: 'まっしぐら', grade: '1等', bag_count: 2 }])
  assert.equal(rows.get(8).get('まっしぐら').quantities['1等'] / 60, 18)
  assert.equal(rows.get(8).get('まっしぐら').total / 60, 23)
  assert.equal(rows.get(8).get('飼料用玄米').quantities['合格'], 1000)
  assert.equal(rows.get(7).get('まっしぐら').quantities['未検査'], 60)
})

test('harvest estimate uses the selected region and area, and missing settings do not imply zero', () => {
  const area = { region: 'nanbu', area_a: 120 }
  const standard = { tsugaru: 600, nanbu: 550, iwate: null }
  assert.equal(expectedHarvestBales(area, standard), 110)
  assert.equal(expectedHarvestBales({ ...area, region: 'iwate' }, standard), null)
  assert.equal(expectedHarvestBales(undefined, standard), null)
})
