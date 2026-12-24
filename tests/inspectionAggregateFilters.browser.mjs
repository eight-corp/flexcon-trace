import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'

const base = { fiscal_year: 8, purchase_date: '2026-10-19', inspection_date: '2026-10-19', inspection_location: 'Test Place', inspector_name: 'Tester', moisture: 13, reason: null, grade: '合格', brand: '飼料用玄米', authorization_id: 'a', registration_id: 'ra' }
const records = {
  flexcon_authorizations: [
    { id: 'a', authorization_no: '1', full_name: 'Feed Producer', prefecture: '青森県' },
    { id: 'b', authorization_no: '2', full_name: 'Rice Producer', prefecture: '青森県' },
    { id: 'c', authorization_no: '3', full_name: 'Iwate Producer', prefecture: '岩手県' },
  ],
  flexcon_inspection_registrations: ['a', 'b', 'c'].map((id, i) => ({ id: `r${id}`, authorization_id: id, registration_no: i + 1, settlement_no: 'TEST' })),
  flexcon_inspection_flexcons: [
    { ...base, id: 'f1', record_kind: 'standard', flexcon_no: 1, quantity_kg: 1000 },
    { ...base, id: 'f2', record_kind: 'bulk', flexcon_no: 2, quantity_kg: 50, moisture: null },
    { ...base, id: 'f3', record_kind: 'standard', flexcon_no: 1, quantity_kg: 1020, brand: 'まっしぐら', grade: '1等', authorization_id: 'b', registration_id: 'rb' },
    { ...base, id: 'f4', record_kind: 'standard', flexcon_no: 1, quantity_kg: 500, brand: 'ひとめぼれ', grade: '2等', reason: '整粒', authorization_id: 'c', registration_id: 'rc', fiscal_year: 7 },
    { ...base, id: 'f5', record_kind: 'standard', flexcon_no: 3, quantity_kg: 1000, inspection_date: '2026-10-18' },
  ],
  flexcon_inspection_paper_bags: [
    { ...base, id: 'p1', bag_count: 10 },
    { ...base, id: 'p2', bag_count: 5, brand: 'まっしぐら', grade: '1等', moisture: null, authorization_id: 'b', registration_id: 'rb' },
    { ...base, id: 'p3', bag_count: 2, brand: 'ひとめぼれ', grade: '2等', reason: '整粒', authorization_id: 'c', registration_id: 'rc', fiscal_year: 7 },
  ],
  flexcon_inspection_options: [
    ...['1等', '2等', '合格'].map(name => ({ id: name, option_type: 'grade', name, active: true })),
    { id: 'origin-iwate', option_type: 'origin', name: '岩手県', active: true, sort_order: 1 },
    { id: 'origin-aomori', option_type: 'origin', name: '青森県', active: true, sort_order: 2 },
    { id: 'brand-a', option_type: 'brand_aomori', name: '飼料用玄米', active: true },
    { id: 'brand-b', option_type: 'brand_aomori', name: 'まっしぐら', active: true },
    { id: 'brand-c', option_type: 'brand_iwate', name: 'ひとめぼれ', active: true },
    { id: 'inspector', option_type: 'inspector', name: 'Tester', active: true },
    { id: 'place', option_type: 'location', name: 'Test Place', active: true },
    { id: 'reason-shape', option_type: 'grade_reason', name: '形質', active: true },
    { id: 'reason-perfect', option_type: 'grade_reason', name: '整粒', active: true },
  ],
}
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' })
    const errors = []
    try {
      await context.addInitScript(() => localStorage.setItem('business.session.v1', 'mock-session'))
      await context.route('**/*', route => route.abort())
      await context.route('https://aggregate-filters.test/**', route => {
        const pathname = new URL(route.request().url()).pathname
        const file = path.resolve('dist', pathname === '/' ? 'index.html' : `.${pathname}`)
        const contentType = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream'
        return fs.existsSync(file) ? route.fulfill({ path: file, contentType }) : route.fulfill({ status: 404, body: '' })
      })
      await context.route('**/rest/v1/**', route => {
        const resource = new URL(route.request().url()).pathname.split('/rest/v1/')[1]
        assert.ok(resource === 'rpc/business_session' || route.request().method() === 'GET', 'filters never write business data')
        const body = resource === 'rpc/business_session'
          ? { ok: true, workerId: 'tester', workerName: 'Tester', permissions: { rice_shipping: 'operator' } }
          : records[resource] ?? []
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
      })
      const page = await context.newPage()
      page.on('pageerror', error => errors.push(error.message))
      await page.clock.setFixedTime('2026-10-20T12:00:00+09:00')
      await page.goto('https://aggregate-filters.test/')
      const nav = page.getByRole('navigation', { name: 'メインメニュー' })
      await nav.getByRole('button', { name: '検査記録', exact: true }).click()
      await page.locator('.inspection-summary-table tbody tr').first().waitFor()
      const openFilter = async (scope, label) => {
        const trigger = scope.getByRole('button', { name: `${label}を絞り込む`, exact: true })
        await trigger.scrollIntoViewIfNeeded()
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        await trigger.click()
      }
      const search = async (scope, label, value) => {
        await openFilter(scope, label)
        await page.getByRole('searchbox', { name: `${label}を文字で絞り込む`, exact: true }).fill(value)
        await page.keyboard.press('Escape')
      }
      await search(page.locator('.inspection-summary-table'), '氏名', 'Feed Producer')
      await page.getByRole('tab', { name: '集計', exact: true }).click()
      const flexcon = page.getByRole('region', { name: /青森県の集計$/ })
      const paper = page.getByRole('region', { name: /岩手県の集計$/ })
      const clear = page.getByRole('button', { name: '絞り込み解除', exact: true })
      const waitTotals = expected => page.waitForFunction(values => {
        const actual = Array.from(document.querySelectorAll('.inspection-summary-aggregate > .section-title .inspection-progress-totals strong')).map(el => Number(el.textContent.replace(/[^0-9]/g, '')))
        return JSON.stringify(actual) === JSON.stringify(values)
      }, expected)
      await waitTotals([3880, 200])
      assert.deepEqual(await flexcon.locator('tfoot tr').nth(0).locator('td').allTextContents(), ['3,520kg', '1,020kg', '0kg', '2,300kg', '3,320kg', '200kg'])
      assert.deepEqual(await flexcon.locator('tfoot tr').nth(1).locator('td').allTextContents(), ['1,170kg', '1,020kg', '0kg', '0kg', '1,020kg', '150kg'])
      assert.deepEqual(await paper.locator('tfoot tr').nth(0).locator('td').allTextContents(), ['560kg', '0kg', '560kg', '0kg', '560kg', '0kg'])
      assert.deepEqual(await paper.locator('tfoot tr').nth(1).locator('td').allTextContents(), ['560kg', '0kg', '560kg', '0kg', '560kg', '0kg'])
      assert.deepEqual(await flexcon.locator('tbody .inspection-progress-total').allTextContents(), ['2,050kg', '300kg', '1,020kg', '150kg'])
      assert.deepEqual(await page.locator('.inspection-aggregate-pair h3').allTextContents(), ['令和7年産　岩手県', '令和7年産　岩手県　等級・理由別数量', '令和8年産　青森県', '令和8年産　青森県　等級・理由別数量'])
      assert.deepEqual(await flexcon.locator('tbody tr[data-kind="flexcon"] td:first-child').allTextContents(), ['飼料用玄米', 'まっしぐら'])
      assert.deepEqual((await flexcon.locator('thead th').allTextContents()).slice(0, 3), ['銘柄', '種別', '総合計'])
      const aomoriReasons = page.getByRole('region', { name: /青森県の等級・理由別集計$/ })
      const iwateReasons = page.getByRole('region', { name: /岩手県の等級・理由別集計$/ })
      assert.deepEqual(await iwateReasons.locator('thead th').allTextContents(), ['等級', '合計', '理由なし', '形質', '整粒'])
      assert.deepEqual(await iwateReasons.locator('tbody tr td:first-child').allTextContents(), ['1等', '2等', '3等', '等外', '規格外'])
      assert.deepEqual(await iwateReasons.locator('tbody tr').nth(1).locator('td').allTextContents(), ['2等', '560kg', '0kg', '0kg', '560kg'])
      assert.deepEqual(await aomoriReasons.locator('tbody tr').first().locator('td').allTextContents(), ['1等', '1,020kg', '1,020kg', '0kg', '0kg'])
      const unit = page.getByRole('combobox', { name: '期間の指定単位' })
      const periodDisplay = page.locator('.inspection-aggregate-period-display strong')
      assert.equal(await periodDisplay.innerText(), '令和8年9月1日 ～ 令和9年8月31日')
      assert.equal(await unit.inputValue(), 'month')
      const startMonth = page.getByRole('combobox', { name: '期間の開始月' })
      const endMonth = page.getByRole('combobox', { name: '期間の終了月' })
      await startMonth.selectOption('2026-09')
      await endMonth.selectOption('2026-09')
      await waitTotals([0, 0])
      assert.equal(await page.getByRole('region', { name: /産地未登録の等級・理由別集計$/ }).locator('tfoot .inspection-progress-total').innerText(), '0kg')
      await endMonth.selectOption('2026-10')
      await waitTotals([3880, 200])
      assert.equal(await periodDisplay.innerText(), '令和8年9月1日 ～ 令和8年10月31日')
      await startMonth.selectOption('2026-10')
      await waitTotals([3880, 200])
      await unit.selectOption('day')
      assert.equal(await page.getByRole('textbox', { name: '期間の開始日', exact: true }).inputValue(), '令和8年10月1日')
      assert.equal(await page.getByRole('textbox', { name: '期間の終了日', exact: true }).inputValue(), '令和8年10月31日')
      await page.getByRole('button', { name: '期間をクリア' }).click()
      assert.equal(await clear.isDisabled(), true, 'list filters are independent of aggregate filters')
      assert.equal(await flexcon.locator('thead .shipment-column-filter-trigger').count(), 7)
      for (const label of ['期間の開始日', '期間の終了日']) {
        await page.getByRole('textbox', { name: label, exact: true }).fill('令和8年10月19日')
        await page.getByRole('textbox', { name: label, exact: true }).press('Tab')
      }
      await waitTotals([2880, 200])
      assert.equal(await periodDisplay.innerText(), '令和8年10月19日 ～ 令和8年10月19日')
      await search(flexcon, '銘柄', '飼料用')
      await waitTotals([1300, 50])
      assert.equal(await aomoriReasons.locator('tfoot .inspection-progress-total').innerText(), '0kg')
      assert.deepEqual(await flexcon.locator('tfoot tr').nth(0).locator('td').allTextContents(), ['1,350kg', '0kg', '0kg', '1,300kg', '1,300kg', '50kg'])
      assert.deepEqual(await flexcon.locator('tfoot tr').nth(1).locator('td').allTextContents(), ['0kg', '0kg', '0kg', '0kg', '0kg', '0kg'])
      assert.deepEqual(await paper.locator('tfoot .inspection-progress-total').allTextContents(), ['0kg', '0kg'])
      assert.equal(await paper.getByRole('button', { name: '銘柄を絞り込む', exact: true }).evaluate(el => el.parentElement.classList.contains('active')), true)
      assert.deepEqual(await flexcon.locator('tbody tr').evaluateAll(rows => rows.map(row => row.dataset.kind)), ['flexcon', 'paper'])
      assert.equal(await flexcon.locator('tbody tr[data-kind="flexcon"] .inspection-progress-inspected').textContent(), '1,000kg')
      assert.equal(await flexcon.locator('tbody tr[data-kind="paper"] .inspection-progress-inspected').textContent(), '300kg')
      assert.equal(await page.locator('.inspection-record-detail-list').count(), 0)
      await search(page.locator('.inspection-aggregate-scope-filters'), '産地', '岩手')
      await waitTotals([0, 0])
      assert.equal(await flexcon.locator('.inspection-progress-table .empty-state').count(), 1)
      assert.equal(await paper.locator('.inspection-progress-table .empty-state').count(), 1)
      await clear.click()
      await waitTotals([2880, 200])
      assert.equal(await page.getByRole('textbox', { name: '期間の開始日', exact: true }).inputValue(), '令和8年10月19日')
      await openFilter(page.locator('.inspection-aggregate-scope-filters'), '産年')
      await page.getByRole('checkbox', { name: 'すべて', exact: true }).uncheck()
      await page.getByRole('checkbox', { name: '令和7年産', exact: true }).check()
      await page.keyboard.press('Escape')
      await waitTotals([560, 0])
      await page.getByRole('switch', { name: '西暦表示' }).click()
      await waitTotals([2880, 200])
      assert.equal(await clear.isDisabled(), true, 'year display changes clear only presentation-dependent year filters')
      await search(flexcon, '合格', '1,000')
      await waitTotals([1000, 50])
      assert.equal(await paper.locator('.inspection-progress-table .empty-state').count(), 1)
      assert.equal(await flexcon.locator('tbody tr[data-kind="paper"] .inspection-progress-inspected').textContent(), '—')
      await page.getByRole('tab', { name: '一覧', exact: true }).click()
      await page.getByRole('tab', { name: '集計', exact: true }).click()
      await waitTotals([1000, 50])
      await page.getByRole('switch', { name: '入出庫・在庫メニューを表示' }).click()
      await nav.getByRole('button', { name: '在庫', exact: true }).click()
      await nav.getByRole('button', { name: '検査記録', exact: true }).click()
      await waitTotals([1000, 50])
      await clear.click()
      await waitTotals([2880, 200])
      await openFilter(flexcon, '合格')
      await page.getByRole('checkbox', { name: 'すべて', exact: true }).uncheck()
      await page.getByRole('checkbox', { name: '（空白）', exact: true }).check()
      await page.keyboard.press('Escape')
      await waitTotals([1580, 150])
      await clear.click()
      await search(flexcon, '銘柄', '飼料用')
      await waitTotals([1300, 50])
      await openFilter(paper, '銘柄')
      assert.equal(await page.getByRole('searchbox', { name: '銘柄を文字で絞り込む', exact: true }).inputValue(), '飼料用')
      const menu = page.locator('.shipment-filter-menu-floating')
      const menuBox = await menu.boundingBox()
      assert.ok(menuBox.x >= 0 && menuBox.x + menuBox.width <= width && menuBox.y >= 0 && menuBox.y + menuBox.height <= 900)
      if (process.env.QA_ARTIFACTS) await page.screenshot({ path: path.join(process.env.QA_ARTIFACTS, `aggregate-filters-${width}.png`) })
      await page.keyboard.press('Escape')
      await page.getByRole('tab', { name: '一覧', exact: true }).click()
      assert.ok((await page.locator('.inspection-summary-table tbody tr').allTextContents()).every(text => text.includes('Feed Producer')))
      await page.getByRole('tab', { name: '集計', exact: true }).click()
      await waitTotals([1300, 50])
      assert.deepEqual(errors, [])
      console.log(`PASS aggregate filters: shared columns, periods, totals/details, empty values, calendar, navigation, reset ${width}px`)
    } finally { await context.close() }
  }
} finally { await browser.close() }
