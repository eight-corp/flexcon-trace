import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'
import { PDFDocument } from 'pdf-lib'

const root = path.resolve('dist')
const records = Array.from({ length: 160 }, (_, index) => {
  const number = index + 1
  return {
    id: `00000000-0000-0000-0000-${String(number).padStart(12, '0')}`,
    authorization_no: String(number), full_name: `${number % 3 ? 'Producer' : 'Other'} ${number}`,
    authorization_received: number % 2 === 0,
    seed_purchase_slip: number % 4 === 0, farming_plan: false, address: 'Test address',
    prefecture: '青森県', municipality: 'Test town', phone: null,
    crop_type: null, feed_rice_variety: null, notes: number === 1 ? '書類確認が必要' : null,
  }
})
const purchased = records.filter(record => Number(record.authorization_no) % 2 === 0)
const expectedNumbers = purchased.filter(record => record.full_name.startsWith('Producer'))
  .map(record => record.authorization_no).reverse()
const position = el => ({
  top: el.scrollTop, left: el.scrollLeft, pageTop: window.scrollY, pageLeft: window.scrollX,
  mainTop: el.closest('main').scrollTop, mainLeft: el.closest('main').scrollLeft,
})
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' })
    const errors = []
    const currentRecords = [...records]
    const protectedIds = new Set(purchased.map(record => record.id))
    const registrationIds = new Set([records[2].id])
    const fieldAreas = []
    const plannedBrands = []
    let deletionCalls = 0
    try {
      await context.addInitScript(() => {
        localStorage.setItem('business.session.v1', 'mock-session')
        window.printCalls = 0
        window.print = () => { window.printCalls++ }
      })
      await context.route('**/*', route => route.abort())
      await context.route('https://authorization.test/**', route => {
        const pathname = new URL(route.request().url()).pathname
        const file = path.join(root, pathname === '/' ? 'index.html' : pathname)
        const contentType = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' }[path.extname(file)] || 'application/octet-stream'
        return fs.existsSync(file) ? route.fulfill({ path: file, contentType }) : route.fulfill({ status: 404, body: '' })
      })
      // Block production requests; navigation uses only these synthetic records.
      await context.route('**/rest/v1/**', async route => {
        const url = new URL(route.request().url())
        const resource = url.pathname.split('/rest/v1/')[1]
        let body = []
        if (resource === 'rpc/business_session') {
          body = { ok: true, workerId: 'tester', workerName: 'Tester', permissions: { rice_shipping: 'admin' } }
        } else if (['rpc/flexcon_list_inspection_document_print_status', 'rpc/flexcon_inspection_document_print_status'].includes(resource)) {
          assert.equal(route.request().postDataJSON().p_printed_document, undefined)
          body = {}
        } else if (resource === 'rpc/flexcon_list_authorization_annual_receipts') {
          body = route.request().postDataJSON().p_reporting_year === 2026 ? Object.fromEntries(records.map(record => [record.id, { authorization_received: record.authorization_received, seed_purchase_slip: record.seed_purchase_slip, farming_plan: record.farming_plan }])) : {}
        } else if (resource === 'rpc/flexcon_list_standard_yields') {
          body = [{ fiscal_year: 8, tsugaru: 600, nanbu: 540, iwate: 500 }]
        } else if (resource === 'flexcon_inspection_options') {
          body = [{ id: 'brand1', option_type: 'brand_aomori', name: 'まっしぐら', active: true }, { id: 'brand2', option_type: 'brand_aomori', name: 'つがるロマン', active: true }]
        } else if (resource === 'rpc/flexcon_list_authorization_planned_brands') {
          body = plannedBrands.filter(row => row.authorization_id === route.request().postDataJSON().p_authorization_id)
        } else if (resource === 'rpc/flexcon_save_authorization_planned_brands') {
          const args = route.request().postDataJSON()
          assert.deepEqual(args.p_brands.sort(), ['つがるロマン', 'まっしぐら'])
          plannedBrands.push({ authorization_id: args.p_authorization_id, fiscal_year: args.p_fiscal_year, brands: args.p_brands })
          body = null
        } else if (resource === 'rpc/flexcon_list_authorization_field_areas') {
          body = fieldAreas.filter(row => row.authorization_id === route.request().postDataJSON().p_authorization_id).map(row => ({ ...row, fiscal_year: String(row.fiscal_year), area_a: String(row.area_a) }))
        } else if (resource === 'rpc/flexcon_save_authorization_brand_field_area') {
          const args = route.request().postDataJSON()
          assert.equal(args.p_region, 'tsugaru')
          assert.equal(args.p_area_a, args.p_brand === 'まっしぐら' ? 100 : 50)
          fieldAreas.push({ authorization_id: args.p_authorization_id, fiscal_year: args.p_fiscal_year, brand: args.p_brand, region: args.p_region, area_a: args.p_area_a })
          body = null
        } else if (resource === 'flexcon_authorizations') {
          await new Promise(resolve => setTimeout(resolve, 80))
          body = currentRecords
        } else if (resource === 'flexcon_inspection_flexcons' && url.searchParams.get('select') === 'authorization_id,inspection_date,purchase_date') {
          body = [...protectedIds].map(id => ({ authorization_id: id, inspection_date: '2026-10-01', purchase_date: '2026-09-30' }))
        } else if (resource === 'flexcon_inspection_paper_bags' && url.searchParams.get('select') === 'authorization_id,inspection_date,purchase_date') {
          body = [{ authorization_id: records[2].id, inspection_date: null, purchase_date: '2025-10-01' }]
        } else if (resource === 'flexcon_inspection_registrations') {
          body = [...registrationIds].map(id => ({ authorization_id: id }))
        } else if (resource === 'rpc/flexcon_delete_authorization') {
          deletionCalls++
          const args = route.request().postDataJSON()
          assert.equal(args.p_worker_id, 'tester')
          const index = currentRecords.findIndex(record => record.id === args.p_authorization_id)
          assert.ok(index >= 0)
          if (args.p_authorization_id === records[4].id) {
            protectedIds.add(args.p_authorization_id)
            return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ message: '検査記録がある委任状は削除できません。' }) })
          }
          if (args.p_authorization_id === records[6].id) {
            return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: '通信エラー' }) })
          }
          assert.equal(protectedIds.has(args.p_authorization_id) || registrationIds.has(args.p_authorization_id), false)
          currentRecords.splice(index, 1)
          body = null
        } else if (resource.startsWith('rpc/') && resource !== 'rpc/flexcon_list_memos') {
          errors.push(`Unexpected RPC: ${resource}`)
        }
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
      })
      const page = await context.newPage()
      page.on('pageerror', error => errors.push(error.message))
      await page.clock.setFixedTime('2026-10-20T12:00:00+09:00')
      await page.goto('https://authorization.test/')
      await page.getByRole('button', { name: '委任状一覧', exact: true }).click()
      const table = page.locator('.authorization-table')
      const wrap = page.locator('.authorization-table-wrap')
      const dataRows = table.locator('.authorization-data-row')
      await dataRows.first().waitFor()
      const inspectionFilter = page.getByRole('button', { name: '検査記録ありのみ', exact: true })
      const numbers = () => dataRows.locator('.authorization-no').allTextContents()
      const highlightedNumbers = await table.locator('.authorization-inspection-target .authorization-no').allTextContents()
      assert.deepEqual(highlightedNumbers, purchased.map(record => record.authorization_no))
      await inspectionFilter.click()
      assert.equal(await inspectionFilter.getAttribute('aria-pressed'), 'true')
      assert.deepEqual(await numbers(), highlightedNumbers)
      const year = page.getByRole('combobox', { name: '表示年度' })
      await year.selectOption('2025')
      assert.deepEqual(await numbers(), ['3'])
      assert.equal(await dataRows.first().locator('.authorization-purchase-cell').innerText(), 'あり')
      await year.selectOption('all')
      assert.deepEqual(await numbers(), ['2', '3', ...highlightedNumbers.slice(1)])
      await year.selectOption('2026')
      assert.deepEqual(await numbers(), highlightedNumbers)
      await inspectionFilter.click()
      assert.equal(await inspectionFilter.getAttribute('aria-pressed'), 'false')
      assert.equal(await dataRows.count(), records.length)
      const openFilter = async label => {
        const trigger = page.getByRole('button', { name: `${label}を絞り込む`, exact: true })
        await trigger.scrollIntoViewIfNeeded()
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        await trigger.click()
      }
      assert.equal(await dataRows.first().locator('.authorization-notes').textContent(), '書類確認が必要')
      await openFilter('備考')
      await page.getByRole('searchbox', { name: '備考を文字で絞り込む', exact: true }).fill('書類確認')
      await page.keyboard.press('Escape')
      assert.deepEqual(await numbers(), ['1'])
      await page.getByRole('button', { name: '絞り込み解除', exact: true }).click()
      assert.equal(await dataRows.count(), records.length)
      await openFilter('氏名')
      await page.getByRole('searchbox', { name: '氏名を文字で絞り込む', exact: true }).fill('Producer')
      await page.keyboard.press('Escape')
      await inspectionFilter.click()
      const numberSort = table.locator('thead th').first().getByRole('button', { name: '№', exact: true })
      await numberSort.click()
      await numberSort.click()
      assert.deepEqual(await numbers(), expectedNumbers)
      assert.equal(await inspectionFilter.getAttribute('aria-pressed'), 'true')
      const printSheet = page.locator('.authorization-print-sheet')
      assert.equal(await printSheet.isVisible(), false)
      assert.deepEqual(await printSheet.locator('tbody td:first-child').allTextContents(), expectedNumbers)
      assert.deepEqual(await printSheet.locator('thead th').allTextContents(), [
        '№', '氏名', '住所', '電話番号', '農作物の種類', '備考',
      ])
      assert.equal(await printSheet.locator('tbody tr').first().locator('td').count(), 6)
      assert.equal(await printSheet.getByText('操作', { exact: true }).count(), 0)
      assert.equal(await printSheet.locator('input, button').count(), 0)
      await page.getByRole('button', { name: '一覧をA4印刷', exact: true }).click()
      assert.equal(await page.evaluate(() => window.printCalls), 1)
      const receiptsSwitch = page.getByRole('switch', { name: '受領状況も印刷', exact: true })
      assert.equal(await receiptsSwitch.getAttribute('aria-checked'), 'false')
      await receiptsSwitch.click()
      assert.deepEqual(await printSheet.locator('thead th').allTextContents(), [
        '№', '氏名', '委任状受領', '種子購入伝票', '営農計画書', '住所', '電話番号', '農作物の種類', '備考',
      ])
      assert.deepEqual(await printSheet.locator('tbody tr').first().locator('.receipt-status-cell').allTextContents(), ['○', '○', '×'])
      assert.deepEqual(await printSheet.locator('tbody td:first-child').allTextContents(), expectedNumbers)
      await page.getByRole('button', { name: '一覧をA4印刷', exact: true }).click()
      assert.equal(await page.evaluate(() => window.printCalls), 2)
      await receiptsSwitch.click()
      assert.equal(await printSheet.locator('thead th').count(), 6)

      const roundTrip = async () => {
        const cell = dataRows.nth(25).locator('.authorization-name')
        await cell.scrollIntoViewIfNeeded()
        await wrap.evaluate(el => { el.scrollLeft = 80 })
        const saved = await wrap.evaluate(position)
        assert.ok(saved.left > 0)
        assert.ok(width === 1440 ? saved.top > 0 : saved.pageTop > 0)
        const box = await cell.boundingBox()
        await page.mouse.click(Math.max(25, box.x + box.width / 2), box.y + box.height / 2)
        const editor = page.getByRole('dialog', { name: '委任状情報を編集', exact: true })
        await editor.waitFor()
        assert.equal(await page.locator('.producer-inspection-page').count(), 0)
        if (!fieldAreas.length) {
          const history = editor.locator('.annual-yield-section')
          await history.getByRole('heading', { name: '産年別検査実績・収穫見込み' }).waitFor()
          assert.equal(await page.locator('.producer-inspection-page').count(), 0)
          await history.getByRole('button', { name: '圃場面積を設定' }).click()
          const yearInput = history.getByRole('spinbutton', { name: '年度' })
          const isWestern = await yearInput.getAttribute('min') === '2019'
          await yearInput.fill(isWestern ? '2026' : '8')
          await history.getByLabel('銘柄', { exact: true }).selectOption('まっしぐら')
          await history.getByLabel('地域').selectOption('tsugaru')
          await history.getByLabel('圃場面積（a）').fill('100')
          await history.getByRole('button', { name: '圃場面積を保存', exact: true }).click()
          await history.locator('tbody tr td').last().getByText('100', { exact: true }).waitFor()
          await history.getByRole('button', { name: '銘柄を登録' }).click()
          const year = history.getByRole('spinbutton', { name: '年度' })
          await year.fill(isWestern ? '2026' : '8')
          await history.getByRole('checkbox', { name: 'まっしぐら' }).check()
          await history.getByRole('checkbox', { name: 'つがるロマン' }).check()
          await history.getByRole('button', { name: '銘柄を保存' }).click()
          await history.getByRole('cell', { name: 'まっしぐら', exact: true }).waitFor()
          await history.getByRole('cell', { name: 'つがるロマン', exact: true }).waitFor()
          const secondBrand = history.locator('tbody tr').filter({ has: page.getByRole('cell', { name: 'つがるロマン', exact: true }) })
          await history.getByRole('button', { name: '圃場面積を設定' }).click()
          await history.getByLabel('銘柄', { exact: true }).selectOption('つがるロマン')
          await history.getByLabel('地域').selectOption('tsugaru')
          await history.getByLabel('圃場面積（a）').fill('50')
          await history.getByRole('button', { name: '圃場面積を保存', exact: true }).click()
          await secondBrand.locator('td').last().getByText('50', { exact: true }).waitFor()
          assert.equal(await history.locator('tbody tr').filter({ has: page.getByRole('cell', { name: 'まっしぐら', exact: true }) }).locator('td').last().textContent(), '100')
          assert.deepEqual((await history.locator('thead th').allTextContents()).slice(0, 5), ['地域', '産年', '標準単収（kg/10a）', '銘柄', '圃場面積（a）'])
          assert.equal(await history.locator('tbody button').count(), 0)
          assert.equal(await secondBrand.locator('.annual-field-area').textContent(), '50')
          await editor.getByRole('button', { name: '取消', exact: true }).click()
          await page.mouse.click(Math.max(25, box.x + box.width / 2), box.y + box.height / 2)
          await editor.waitFor()
          const savedArea = editor.locator('.annual-yield-section tbody tr').filter({ has: page.getByRole('cell', { name: 'まっしぐら', exact: true }) }).locator('.annual-field-area')
          await savedArea.getByText('100', { exact: true }).waitFor()
        }
        await editor.getByRole('button', { name: '取消', exact: true }).click()
        assert.deepEqual(await wrap.evaluate(position), saved)
        await dataRows.nth(25).getByRole('button', { name: /の検査記録を開く$/ }).click()
        await page.locator('.producer-inspection-page').waitFor()
        assert.equal(await page.locator('.annual-yield-section').count(), 0)
        await page.getByRole('button', { name: '委任状一覧へ戻る', exact: true }).click()
        await dataRows.first().waitFor()
        await page.waitForFunction(saved => {
          const el = document.querySelector('.authorization-table-wrap')
          if (!el) return false
          const current = {
            top: el.scrollTop, left: el.scrollLeft, pageTop: window.scrollY, pageLeft: window.scrollX,
            mainTop: el.closest('main').scrollTop, mainLeft: el.closest('main').scrollLeft,
          }
          return Object.keys(saved).every(key => Math.abs(current[key] - saved[key]) <= 1)
        }, saved)
        assert.deepEqual(await wrap.evaluate(position), saved)
      }
      await roundTrip()
      assert.deepEqual(await numbers(), expectedNumbers)
      assert.equal(await table.locator('thead th').first().getAttribute('aria-sort'), 'descending')
      await openFilter('氏名')
      assert.equal(await page.getByRole('searchbox', { name: '氏名を文字で絞り込む', exact: true }).inputValue(), 'Producer')
      await page.keyboard.press('Escape')
      await openFilter('仕入れ')
      assert.equal(await page.locator('.shipment-filter-menu').getByLabel('なし', { exact: true }).isChecked(), false)
      await page.keyboard.press('Escape')

      await page.getByRole('button', { name: '絞り込み解除', exact: true }).click()
      assert.equal(await inspectionFilter.getAttribute('aria-pressed'), 'false')
      assert.equal(await dataRows.count(), records.length)
      await roundTrip()
      assert.equal(await dataRows.count(), records.length)
      assert.equal(await page.getByRole('button', { name: '絞り込み解除', exact: true }).isDisabled(), true)

      const beforeTabSwitch = await wrap.evaluate(position)
      await page.getByRole('button', { name: 'メモ書き', exact: true }).click()
      await page.locator('.memo-page').waitFor()
      await page.getByRole('button', { name: '委任状一覧', exact: true }).click()
      await dataRows.first().waitFor()
      assert.deepEqual(await wrap.evaluate(position), beforeTabSwitch)
      assert.equal(await table.locator('thead th').first().getAttribute('aria-sort'), 'descending')
      const deleteButton = number => page.getByRole('button', { name: `委任状№${number}を削除`, exact: true })
      await deleteButton(1).waitFor()
      assert.equal(await deleteButton(2).isDisabled(), true)
      assert.equal(await deleteButton(3).isDisabled(), true)
      assert.equal(await deleteButton(2).getAttribute('title'), '検査記録があるため削除できません')
      page.once('dialog', async dialog => {
        assert.match(dialog.message(), /委任状№1「Producer 1」/)
        await dialog.dismiss()
      })
      await deleteButton(1).click()
      assert.equal(deletionCalls, 0)
      assert.equal(await dataRows.count(), records.length)
      assert.equal(await page.locator('.producer-inspection-page').count(), 0)
      page.once('dialog', dialog => dialog.accept())
      await deleteButton(1).click()
      await deleteButton(1).waitFor({ state: 'detached' })
      assert.equal((await page.locator('.operation-log.success').textContent()).trim(), '委任状№1「Producer 1」を削除しました。')
      assert.equal(await dataRows.count(), records.length - 1)
      assert.equal(deletionCalls, 1)
      assert.equal(await table.locator('thead th').first().getAttribute('aria-sort'), 'descending')
      await page.waitForFunction(() => !document.querySelector('button[aria-label="委任状№5を削除"]').disabled)
      page.once('dialog', dialog => dialog.accept())
      await deleteButton(5).click()
      await page.getByRole('alert').filter({ hasText: '検査記録がある委任状は削除できません。' }).waitFor()
      await page.waitForFunction(() => document.querySelector('button[aria-label="委任状№5を削除"]').disabled)
      assert.equal(await dataRows.count(), records.length - 1)
      page.once('dialog', dialog => dialog.accept())
      await deleteButton(7).click()
      await page.getByRole('alert').filter({ hasText: '通信エラー' }).waitFor()
      assert.equal(await dataRows.count(), records.length - 1)
      await page.emulateMedia({ media: "print" })
      assert.equal(await printSheet.isVisible(), true)
      assert.equal(await table.isVisible(), false)
      assert.equal(await printSheet.locator('thead').evaluate(el => getComputedStyle(el).display), 'table-header-group')
      assert.equal(await printSheet.locator('tbody tr').count(), records.length - 1)
      assert.equal(await printSheet.locator('table').evaluate(el => getComputedStyle(el).borderCollapse), 'separate')
      assert.equal(await printSheet.locator('th').last().evaluate(el => getComputedStyle(el).borderTopWidth), '1px')
      assert.equal(await printSheet.locator('tbody td').first().evaluate(el => getComputedStyle(el).borderLeftWidth), '1px')
      for (const landscape of [false, true]) {
        const orientation = landscape ? 'landscape' : 'portrait'
        const pdfBytes = await page.pdf({ format: 'A4', landscape, preferCSSPageSize: true })
        if (process.env.QA_ARTIFACTS) {
          fs.mkdirSync(process.env.QA_ARTIFACTS, { recursive: true })
          fs.writeFileSync(path.join(process.env.QA_ARTIFACTS, 'authorization-' + width + '-' + orientation + '.pdf'), pdfBytes)
        }
        const pdf = await PDFDocument.load(pdfBytes)
        assert.ok(pdf.getPageCount() >= 3)
        const [expectedWidth, expectedHeight] = landscape ? [841.89, 595.28] : [595.28, 841.89]
        for (const [index, pdfPage] of pdf.getPages().entries()) {
          const { width, height } = pdfPage.getSize()
          assert.ok(Math.abs(width - expectedWidth) < 2 && Math.abs(height - expectedHeight) < 2,
            'Page ' + (index + 1) + ' must be A4 ' + orientation + ', got ' + width + ' × ' + height)
        }
      }
      await page.emulateMedia({ media: "screen" })
      await receiptsSwitch.click()
      await page.emulateMedia({ media: "print" })
      const receiptPdf = await PDFDocument.load(await page.pdf({ format: 'A4', preferCSSPageSize: true }))
      assert.ok(receiptPdf.getPageCount() >= 3)
      assert.equal(await printSheet.locator('thead th').count(), 9)
      await page.emulateMedia({ media: "screen" })
      assert.deepEqual(errors, [])
      if (process.env.QA_ARTIFACTS) {
        fs.mkdirSync(process.env.QA_ARTIFACTS, { recursive: true })
        await page.screenshot({ path: path.join(process.env.QA_ARTIFACTS, `authorization-navigation-${width}.png`) })
      }
      console.log(`Authorization navigation and safe deletion passed at ${width}px`)
    } finally {
      await context.close()
    }
  }
} finally {
  await browser.close()
}
