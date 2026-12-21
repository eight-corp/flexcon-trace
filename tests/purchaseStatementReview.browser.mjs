import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'
import { purchaseStatementDatabase, applyCurrentPurchaseStatementReviewMigrations, seedStatementWarehouse, statementWarehouseId, statementWarehouseName, validHeader, validItems } from './fixtures/purchaseStatementDatabase.mjs'

const root = path.resolve('dist')
const longProductName = '追加品目（乾燥にんにく規格別まとめ商品）'

async function checkConfirmationError(page, message) {
  const popup = page.getByRole('alertdialog', { name: '仕切書を確定できませんでした' })
  await popup.getByText(message, { exact: true }).waitFor()
  assert.equal(await popup.evaluate(element => element.open), true)
  await popup.getByRole('button', { name: '閉じる', exact: true }).click()
  await popup.waitFor({ state: 'detached' })
}

async function checkCompactStatementDetails(page, panel, label) {
  const originalViewport = page.viewportSize()
  const tableWrap = panel.locator('.purchase-statement-details .purchase-statement-table-wrap')
  let naturalWidth = 0
  try {
    for (const width of [1440, 1024, 768, 640, 500]) {
      await page.setViewportSize({ width, height: originalViewport.height })
      const layout = await tableWrap.evaluate(wrap => {
        const table = wrap.querySelector('table')
        return {
          tableWidth: table.getBoundingClientRect().width,
          visibleWidth: wrap.clientWidth,
          scrollWidth: wrap.scrollWidth,
          scrollStyle: getComputedStyle(wrap).overflowX,
          pageWidth: document.documentElement.scrollWidth,
          noWrap: Array.from(table.querySelectorAll('th, td')).every(cell => getComputedStyle(cell).whiteSpace === 'nowrap'),
        }
      })
      assert.ok(layout.noWrap, `${label} ${width}px: columns do not wrap`)
      assert.equal(layout.scrollStyle, 'auto')
      assert.ok(layout.pageWidth <= width + 1, JSON.stringify(layout))
      if (width === 1440) {
        naturalWidth = layout.tableWidth
        assert.ok(naturalWidth < layout.visibleWidth, 'table only uses the width its columns require')
        assert.equal(layout.scrollWidth, layout.visibleWidth)
      } else {
        assert.ok(Math.abs(layout.tableWidth - naturalWidth) <= 2, JSON.stringify(layout))
        if (layout.tableWidth > layout.visibleWidth) {
          assert.ok(layout.scrollWidth > layout.visibleWidth, JSON.stringify(layout))
          assert.ok(await tableWrap.evaluate(wrap => { wrap.scrollLeft = wrap.scrollWidth; const reached = wrap.scrollLeft; wrap.scrollLeft = 0; return reached }) > 0)
        }
      }
      if (width === 768) assert.ok(layout.scrollWidth > layout.visibleWidth, 'a long detail table scrolls inside its own container on a tablet')
      if (width === 768 && process.env.QA_ARTIFACTS) await tableWrap.screenshot({ path: path.join(process.env.QA_ARTIFACTS, `compact-${label}-tablet.png`) })
    }
  } finally {
    await page.setViewportSize(originalViewport)
  }
}

async function showStatementNavigation(page) {
  await page.locator('.statement-navigation-toggle').waitFor({ state: 'attached' })
  const toggle = page.getByRole('button', { name: 'メニューを開く', exact: true })
  if (await toggle.isVisible()) await toggle.click()
  const navigation = page.getByRole('navigation', { name: 'メインメニュー' })
  await navigation.waitFor()
  return navigation
}

async function selectStatementTab(page, name) {
  const navigation = await showStatementNavigation(page)
  if (name === '仕切書一覧') {
    const parent = navigation.getByRole('button', { name: '仕入情報', exact: true })
    if (await parent.getAttribute('aria-expanded') !== 'true') await parent.click()
    await navigation.getByRole('tab', { name: '一覧', exact: true }).click()
  } else await navigation.getByRole('button', { name, exact: true }).click()
  if (await page.locator('.statement-navigation-toggle').isVisible()) {
    if (name === 'マスタ管理') await navigation.getByRole('tablist', { name: 'マスタ管理' }).waitFor()
    else await navigation.waitFor({ state: 'hidden' })
  }
}

async function selectMasterSubtab(page, name) {
  const navigation = await showStatementNavigation(page)
  await navigation.getByRole('tab', { name, exact: true }).click()
  if (await page.locator('.statement-navigation-toggle').isVisible()) await navigation.waitFor({ state: 'hidden' })
}

async function openStatementImageTab(page, link) {
  const [tab] = await Promise.all([page.context().waitForEvent('page'), link.click()])
  await tab.waitForURL(/statement-image\.html/)
  const image = tab.locator('#statement')
  await image.waitFor({ state: 'visible' })
  const dimensions = await image.evaluate(element => ({
    width: element.getBoundingClientRect().width,
    height: element.getBoundingClientRect().height,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    naturalWidth: element.naturalWidth,
    fit: getComputedStyle(element).objectFit,
    hasOpener: window.opener !== null,
  }))
  assert.ok(dimensions.naturalWidth > 0)
  assert.equal(dimensions.fit, 'contain')
  assert.equal(dimensions.width, dimensions.viewportWidth)
  assert.equal(dimensions.height, dimensions.viewportHeight)
  assert.equal(dimensions.hasOpener, false)
  assert.equal(await page.getByRole('dialog', { name: '保存した仕切書画像', exact: true }).count(), 0)
  return tab
}

async function checkTouchImageZoom(page, popup) {
  const viewport = popup.getByRole('region', { name: '仕切書画像の表示範囲' })
  const image = popup.getByRole('img', { name: '保存した仕切書' })
  await image.evaluate((element) => element.decode())
  const bounds = await viewport.boundingBox()
  const heading = await popup.getByRole('heading').boundingBox()
  const fitWidth = (await image.boundingBox()).width
  const x = Math.round(bounds.x + bounds.width / 2)
  const y = Math.round(bounds.y + bounds.height / 2)
  const cdp = await page.context().newCDPSession(page)
  const touch = (type, offsets, offsetY = 0) => cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: offsets.map((offset, id) => ({ x: x + offset, y: y + offsetY, id })),
  })
  try {
    assert.equal(await popup.getByRole('button', { name: '画像を拡大', exact: true }).count(), 0)
    await touch('touchStart', [-22, 22])
    await touch('touchMove', [-38, 38])
    await touch('touchMove', [-62, 62])
    await touch('touchEnd', [])
    assert.ok((await image.boundingBox()).width > fitWidth * 2)
    assert.deepEqual(await popup.getByRole('heading').boundingBox(), heading)
    assert.equal(await page.evaluate(() => window.visualViewport.scale), 1)

    const getScroll = () => viewport.evaluate((element) => ({ x: element.scrollLeft, y: element.scrollTop }))
    const scrollBefore = await getScroll()
    await touch('touchStart', [0])
    await touch('touchMove', [-30], -18)
    await touch('touchMove', [-68], -48)
    await touch('touchEnd', [])
    const scrollAfter = await getScroll()
    assert.ok(scrollAfter.x > scrollBefore.x && scrollAfter.y > scrollBefore.y)

    await touch('touchStart', [-62, 62])
    await touch('touchMove', [-38, 38])
    await touch('touchMove', [-20, 20])
    await touch('touchEnd', [])
    assert.ok(Math.abs((await image.boundingBox()).width - fitWidth) < 2)
  } finally {
    await cdp.detach()
  }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  for (const width of process.env.QA_WIDTH ? [Number(process.env.QA_WIDTH)] : [1440, 390]) {
    const { db, rpc, legacyId } = await purchaseStatementDatabase()
    await db.exec(fs.readFileSync('supabase/migrations/202611140001_purchase_statement_queue.sql', 'utf8'))
    await db.exec(fs.readFileSync('supabase/migrations/202611200003_purchase_statement_reader_name.sql', 'utf8'))
    await applyCurrentPurchaseStatementReviewMigrations(db)
    await seedStatementWarehouse(db)
    await db.query("insert into public.flexcon_purchase_statement_items(statement_id,line_no,product_name,amount) values ($1,2,'免税',-100)", [legacyId])
    const queueSecret = (await db.query('select secret from flexcon_queue_private.settings')).rows[0].secret
    const contexts = []
    const errors = []
    let reads = 0
    let payloadFailuresRemaining = 0
    let rejectLargeUpload = false
    let rejectConfirmation = false
    let loseUploadResponse = false
    const enqueueAttempts = []
    let imageUrl = ''
    let imageRequests = 0
    const dismissedJobs = new Set()
    let onPendingRefresh
    let resumePendingRefresh
    const jobNumbers = new Map()
    const finishQueue = async () => {
      for (;;) {
        const job = await rpc('reader', 'flexcon_purchase_queue_claim', { p_secret: queueSecret })
        if (!job) break
        const number = jobNumbers.get(job.id)
        const date = { 100: '2024-10-07', 101: '2025-10-07', 102: '2027-10-07' }[number]
        const exempt = { product_name: '免税', amount: -100 }
        const halfItem = { ...validItems()[0], quantity: 0.5, amount: 500 }
        const items = Number(number) === 101 ? [exempt, { ...halfItem }, { ...halfItem }] : Number(number) === 102 ? [exempt] : validItems()
        await rpc('reader', 'flexcon_purchase_queue_complete', { p_job_id: job.id, p_lease_token: job.leaseToken,
          p_header: { ...validHeader(number), invoice_number: '', statement_date: date, document_recipient: 'Reader' }, p_items: items,
          p_warnings: ['元画像で数量を確認してください', 'インボイス登録番号が記載されていません。', '荷姿のみの記載のため、直上の明細から品名を引き継ぎました。'] })
      }
    }
    const createPage = async actor => {
      const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width === 390, isMobile: width === 390, serviceWorkers: 'block' })
      contexts.push(context)
      await context.addInitScript(() => localStorage.setItem('business.session.v1', 'test-session'))
      await context.route('**/*', route => route.abort())
      await context.route('https://purchase-review.test/**', route => {
        const pathname = new URL(route.request().url()).pathname
        if (pathname === '/fixture-image.jpg') return route.fulfill({ body: Buffer.from(imageUrl.split(',')[1], 'base64'), contentType: 'image/jpeg' })
        const file = path.join(root, pathname === '/' ? 'index.html' : pathname)
        return fs.existsSync(file) ? route.fulfill({ path: file, contentType: { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' }[path.extname(file)] || 'application/octet-stream' }) : route.fulfill({ status: 404, body: '' })
      })
      await context.route('**/rest/v1/rpc/*', async route => {
        const name = new URL(route.request().url()).pathname.split('/').at(-1)
        const args = route.request().postDataJSON()
        try {
          let body
          if (name === 'business_session') body = { ok: true, workerId: actor, workerName: actor, permissions: { purchase_statements: actor === 'viewer' || actor === 'admin' ? actor : 'operator' } }
          else if (name === 'flexcon_list_purchase_inventory_master') body = await rpc(actor, name, args)
          else if (name === 'flexcon_confirm_purchase_statement' && rejectConfirmation) {
            rejectConfirmation = false
            return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ message: '一時的に確定できませんでした。' }) })
          }
          else if (name === 'flexcon_list_purchase_statement_jobs') body = (await rpc(actor, name, args)).filter(job => !dismissedJobs.has(job.id))
          else if (name === 'flexcon_dismiss_failed_purchase_statement_job') {
            assert.equal(actor, 'reviewer')
            assert.equal((await db.query('select status from flexcon_purchase_statement_jobs where id=$1', [args.p_job_id])).rows[0].status, 'failed')
            dismissedJobs.add(args.p_job_id)
            body = null
          } else if (['flexcon_retry_purchase_statement_job', 'flexcon_list_purchase_statement_master', 'flexcon_save_purchase_statement_master_group', 'flexcon_save_purchase_statement_product', 'flexcon_save_purchase_statement_product_group', 'flexcon_save_purchase_inventory_item', 'flexcon_reorder_purchase_inventory_items', 'flexcon_delete_purchase_inventory_master', 'flexcon_list_purchase_statements', 'flexcon_list_pending_purchase_statements', 'flexcon_submit_purchase_statement', 'flexcon_find_purchase_statement_by_number', 'flexcon_confirm_purchase_statement', 'flexcon_save_purchase_statement', 'flexcon_save_pending_purchase_statement', 'flexcon_delete_pending_purchase_statement'].includes(name)) {
            if (name === 'flexcon_list_pending_purchase_statements' && actor === 'reviewer' && onPendingRefresh) {
              await new Promise(resolve => {
                resumePendingRefresh = resolve
                onPendingRefresh()
                onPendingRefresh = undefined
              })
            }
            body = await rpc(actor, name, args)
          }
          else throw new Error(`Unexpected RPC: ${name}`)
          await route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) })
        } catch (error) {
          errors.push(error.message)
          await route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ message: error.message }) })
        }
      })
      await context.route('**/functions/v1/*', async route => {
        const name = new URL(route.request().url()).pathname.split('/').at(-1)
        const args = route.request().postDataJSON()
        let body
        if (name === 'purchase-statement-queue' && args.action === 'enqueue') {
          enqueueAttempts.push(args)
          if (rejectLargeUpload) {
            rejectLargeUpload = false
            return route.fulfill({ status: 413, contentType: 'text/plain', body: 'Payload too large' })
          }
          if (!jobNumbers.has(args.jobId)) { reads++; jobNumbers.set(args.jobId, String(99 + reads)) }
          await rpc(actor, 'flexcon_purchase_queue_reserve', { p_worker_id: actor, p_job_id: args.jobId, p_fingerprint: 'a'.repeat(64) })
          if (payloadFailuresRemaining > 0) {
            payloadFailuresRemaining--
            return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ reason: 'payload_upload', error: '解析用画像を保存先に書き込めませんでした。「画像保存を再試行」でお試しください。' }) })
          }
          await rpc(actor, 'flexcon_purchase_queue_ready', { p_worker_id: actor, p_job_id: args.jobId })
          if (loseUploadResponse) {
            loseUploadResponse = false
            return route.abort('connectionreset')
          }
          body = { jobId: args.jobId, status: 'queued' }
        } else if (name === 'purchase-statement-queue' && args.action === 'signed-url') {
          body = { signedUrl: imageUrl }
        } else if (name === 'purchase-statement-image' && args.action === 'upload') {
          assert.equal(actor, 'reader')
          await db.query("update flexcon_purchase_statement_drafts set image_path=id::text||'/original.jpg' where id=$1", [args.statementId])
          body = { imagePath: `${args.statementId}/original.jpg` }
        } else if (name === 'purchase-statement-image' && args.action === 'signed-url') {
          imageRequests++
          body = { signedUrl: 'https://purchase-review.test/fixture-image.jpg' }
        }
        else { errors.push(`Unexpected function: ${name}`); body = {} }
        await route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) })
      })
      const page = await context.newPage()
      await page.clock.setFixedTime(new Date('2026-11-20T12:00:00+09:00'))
      page.on('pageerror', error => errors.push(error.message))
      await page.goto('https://purchase-review.test/?app=statements')
      return page
    }
    try {
      const reader = await createPage('reader')
      await reader.getByRole('button', { name: '撮影・画像を選択', exact: true }).waitFor()
      await reader.locator('input[type=file]').setInputFiles({ name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not an image') })
      await reader.getByRole('alert').filter({ hasText: '原因：選択したファイルを画像として開けません' }).waitFor()
      assert.equal(await reader.getByRole('button', { name: '撮影・画像を選択', exact: true }).isEnabled(), true)
      imageUrl = await reader.evaluate(() => {
        const canvas = document.createElement('canvas')
        canvas.width = 3600; canvas.height = 1500
        const ctx = canvas.getContext('2d')
        ctx.scale(5, 5)
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 720, 300)
        ctx.fillStyle = '#222'; ctx.font = '28px sans-serif'
        ctx.fillText('TEST STATEMENT 100', 40, 70)
        ctx.fillText('2026-10-07    1 x 1,000    TOTAL 1,100', 40, 160)
        return canvas.toDataURL('image/jpeg')
      })
      const photo = { name: 'test.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(imageUrl.split(',')[1], 'base64') }
      rejectLargeUpload = true
      await reader.locator('input[type=file]').setInputFiles(photo)
      await reader.getByRole('alert').filter({ hasText: '画像データが大きすぎます' }).waitFor()
      assert.equal(enqueueAttempts.length, 1)
      assert.equal(await reader.getByRole('button', { name: '画像保存を再試行', exact: true }).count(), 0)
      payloadFailuresRemaining = 1
      await reader.locator('input[type=file]').setInputFiles(photo)
      await reader.getByRole('status').filter({ hasText: '画像を保存し、解析待ちに追加しました。' }).waitFor()
      assert.equal(enqueueAttempts.length, 3)
      assert.deepEqual(enqueueAttempts[1], enqueueAttempts[2])
      const imageDimensions = await reader.evaluate(async input => {
        const decode = async value => {
          const image = new Image()
          image.src = `data:image/jpeg;base64,${value}`
          await image.decode()
          return [image.naturalWidth, image.naturalHeight]
        }
        return { full: await decode(input.imageBase64), recipient: await decode(input.recipientRegionBase64), header: await decode(input.headerRegionBase64) }
      }, enqueueAttempts[1].image)
      assert.deepEqual(imageDimensions.full, [3200, 1333])
      assert.equal(imageDimensions.recipient[0], 2000)
      assert.deepEqual(imageDimensions.header, [1800, 545])
      assert.equal(await reader.getByText('今回の受付：1件', { exact: true }).count(), 1)
      assert.equal(await reader.locator('.purchase-statement-editor').count(), 0)
      assert.equal((await db.query('select count(*)::int as n from flexcon_purchase_statements')).rows[0].n, 1)
      const nav = await reader.locator('nav button').allTextContents()
      assert.equal(nav.indexOf('仕入情報'), nav.indexOf('仕切書読込') + 1)
      assert.equal(nav.includes('確認待ち'), false)
      assert.equal(await reader.locator('.bottom-nav').count(), 0)
      const navigation = reader.getByRole('navigation', { name: 'メインメニュー' })
      const toggle = reader.locator('.statement-navigation-toggle')
      if (width === 390) {
        assert.equal(await navigation.isVisible(), false)
        await showStatementNavigation(reader)
        await reader.waitForFunction(() => Math.abs(document.querySelector('.statement-navigation').getBoundingClientRect().left) < 1)
        assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
      } else {
        assert.equal(await toggle.isVisible(), false)
        const navigationBox = await navigation.boundingBox()
        const mainBox = await reader.locator('main').boundingBox()
        assert.ok(navigationBox.x + navigationBox.width <= mainBox.x)
      }
      const readerTab = navigation.getByRole('button', { name: '仕切書読込', exact: true })
      const listTab = navigation.getByRole('button', { name: '仕入情報', exact: true })
      assert.equal(await readerTab.getAttribute('aria-current'), 'page')
      assert.ok((await readerTab.boundingBox()).y < (await listTab.boundingBox()).y)
      if (process.env.QA_ARTIFACTS) {
        fs.mkdirSync(process.env.QA_ARTIFACTS, { recursive: true })
        await reader.screenshot({ path: path.join(process.env.QA_ARTIFACTS, `statement-navigation-${width}.png`) })
      }
      if (width === 390) {
        await reader.keyboard.press('Escape')
        await navigation.waitFor({ state: 'hidden' })
        assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
        assert.equal(await toggle.evaluate(element => document.activeElement === element), true)
      }
      if (process.env.QA_ARTIFACTS) {
        fs.mkdirSync(process.env.QA_ARTIFACTS, { recursive: true })
        await reader.screenshot({ path: path.join(process.env.QA_ARTIFACTS, `statement-reader-${width}.png`) })
      }
      assert.equal(await reader.getByRole('button', { name: '次の仕切書を読み取る', exact: true }).isEnabled(), true)
      await reader.getByRole('button', { name: 'Readerの保存画像を表示', exact: true }).click()
      const queuePopup = reader.getByRole('dialog', { name: '保存した仕切書画像', exact: true })
      const queueImage = queuePopup.getByRole('img', { name: '保存した仕切書', exact: true })
      await queueImage.waitFor()
      if (width === 390) {
        await checkTouchImageZoom(reader, queuePopup)
      } else {
        const queueFitWidth = (await queueImage.boundingBox()).width
        await queuePopup.getByRole('button', { name: '画像を拡大', exact: true }).click()
        assert.ok((await queueImage.boundingBox()).width > queueFitWidth * 1.4)
      }
      await queuePopup.getByRole('button', { name: '画像を閉じる', exact: true }).click()
      await queuePopup.waitFor({ state: 'detached' })
      payloadFailuresRemaining = 2
      await reader.locator('input[type=file]').setInputFiles(photo)
      await reader.getByRole('button', { name: '画像保存を再試行', exact: true }).waitFor()
      await reader.getByRole('alert').filter({ hasText: '原因：解析用画像を保存先に書き込めませんでした' }).waitFor()
      const pendingNavigation = await showStatementNavigation(reader)
      assert.equal(await pendingNavigation.getByRole('button', { name: '仕入情報', exact: true }).isEnabled(), false)
      if (width === 390) {
        await reader.getByRole('button', { name: 'メニューを閉じる', exact: true }).click()
        await pendingNavigation.waitFor({ state: 'hidden' })
      }
      assert.equal(await reader.getByRole('button', { name: '直前の操作を取り消す', exact: true }).isEnabled(), false)
      assert.equal(await reader.getByRole('status').filter({ hasText: '読み取り成功。' }).count(), 0)
      assert.equal(enqueueAttempts.length, 5)
      assert.deepEqual(enqueueAttempts[3], enqueueAttempts[4])
      await reader.getByRole('button', { name: '画像保存を再試行', exact: true }).click()
      await reader.getByRole('status').filter({ hasText: '画像を保存し、解析待ちに追加しました。' }).waitFor()
      assert.equal(enqueueAttempts.length, 6)
      assert.deepEqual(enqueueAttempts[3], enqueueAttempts[5])
      assert.equal(reads, 2)
      assert.equal((await rpc('reader', 'flexcon_list_pending_purchase_statements', { p_worker_id: 'reader' })).length, 0)
      assert.equal((await db.query("select count(*)::int n from flexcon_purchase_statement_jobs where status='queued'")).rows[0].n, 2)
      const anotherReader = await createPage('reviewer')
      loseUploadResponse = true
      await anotherReader.locator('input[type=file]').setInputFiles(photo)
      await anotherReader.getByRole('status').filter({ hasText: '画像を保存し、解析待ちに追加しました。' }).waitFor()
      assert.equal(enqueueAttempts.length, 8)
      assert.deepEqual(enqueueAttempts[6], enqueueAttempts[7])
      await reader.reload()
      await reader.locator('.purchase-queue-table tbody tr').nth(2).waitFor()
      assert.match(await reader.locator('.purchase-queue-table').innerText(), /Reviewer/)
      assert.equal(await reader.getByRole('button', { name: '撮影・画像を選択', exact: true }).isEnabled(), true)
      if (process.env.QA_ARTIFACTS) await reader.screenshot({ path: path.join(process.env.QA_ARTIFACTS, `statement-shared-queue-${width}.png`) })
      const cancelledJobId = crypto.randomUUID()
      await rpc('reader', 'flexcon_purchase_queue_reserve', { p_worker_id: 'reader', p_job_id: cancelledJobId, p_fingerprint: 'c'.repeat(64) })
      await db.query("update flexcon_purchase_statement_jobs set status='cancelled' where id=$1", [cancelledJobId])
      await finishQueue()
      assert.equal((await db.query('select count(*)::int as n from flexcon_purchase_statement_drafts')).rows[0].n, 3)
      const savedJobs = await rpc('reader', 'flexcon_list_purchase_statement_jobs', { p_worker_id: 'reader' })
      assert.equal(savedJobs.filter(job => job.status === 'succeeded').length, 3)
      assert.ok(savedJobs.some(job => job.id === cancelledJobId && job.status === 'cancelled'))
      await reader.getByRole('button', { name: '解析状況を再読込' }).click()
      const readerQueue = reader.getByRole('region', { name: '画像解析の待ち行列' })
      await readerQueue.getByText('待ち行列に画像はありません').waitFor()
      assert.equal(await readerQueue.locator('tr[data-status]').count(), 0)
      await selectStatementTab(reader, '仕切書一覧')
      const combinedTable = reader.locator('.purchase-statement-overview')
      const pendingRow = (number) => combinedTable.locator('tbody').filter({ has: reader.getByRole('button', { name: number, exact: true }) })
      await pendingRow('100').waitFor()
      assert.equal(await combinedTable.locator('th').first().textContent(), '状態')
      assert.equal(await combinedTable.locator('th').last().textContent(), '№')
      const recordId101 = [...jobNumbers.entries()].find(([, number]) => number === '101')[0]
      const numberCell101 = pendingRow('101').locator('tr').first().locator('td').last()
      assert.equal(await numberCell101.textContent(), recordId101)
      assert.equal(await numberCell101.getAttribute('rowspan'), '2')
      assert.equal(await pendingRow('LEGACY').locator('tr').first().locator('td').last().textContent(), legacyId)
      assert.equal(await pendingRow('100').locator('td').first().textContent(), '確認待ち')
      assert.equal(await pendingRow('LEGACY').locator('td').first().textContent(), '')
      assert.equal(await combinedTable.getByText('免税', { exact: true }).count(), 0)
      assert.equal(await pendingRow('LEGACY').locator('tr').count(), 1)
      assert.equal(await pendingRow('101').locator('tr').count(), 2)
      assert.equal(await pendingRow('101').locator('td').nth(2).textContent(), '令和8年産 青森 青天のへきれき')
      assert.equal(await pendingRow('102').locator('td').nth(2).textContent(), '')
      assert.equal(await reader.locator('.purchase-statement-list-count').textContent(), '4仕切書・4明細')
      const rowLayout = await combinedTable.evaluate(table => {
        const groups = Array.from(table.tBodies, body => Array.from(body.rows, row => row.getBoundingClientRect()))
        return {
          rowHeights: groups.flatMap(rows => rows.map(row => row.height)),
          innerGaps: groups.flatMap(rows => rows.slice(1).map((row, index) => row.top - rows[index].bottom)),
          groupGaps: groups.slice(1).map((rows, index) => rows[0].top - groups[index].at(-1).bottom),
        }
      })
      assert.ok(rowLayout.rowHeights.every(height => height <= 23), JSON.stringify(rowLayout))
      assert.ok(rowLayout.innerGaps.every(gap => gap === 0), JSON.stringify(rowLayout))
      assert.ok(rowLayout.groupGaps.every(gap => gap >= 6), JSON.stringify(rowLayout))
      if (process.env.QA_ARTIFACTS) await reader.screenshot({ path: path.join(process.env.QA_ARTIFACTS, `statement-list-${width}.png`) })
      await pendingRow('LEGACY').locator('td').nth(2).click()
      await reader.getByText('免税', { exact: true }).waitFor()
      await reader.getByRole('button', { name: '一覧に戻る' }).click()
      const filterForm = reader.getByRole('form', { name: '仕切書の検索条件' })
      const searchButton = filterForm.getByRole('button', { name: '検索', exact: true })
      const runSearch = async () => { await searchButton.click(); await searchButton.waitFor() }
      await filterForm.getByLabel('産地・品名', { exact: true }).fill('免税')
      await runSearch()
      assert.equal(await combinedTable.locator('tbody').count(), 0)
      await filterForm.getByLabel('産地・品名', { exact: true }).clear()
      await runSearch()
      await filterForm.getByLabel('状態', { exact: true }).selectOption('pending')
      assert.equal(await pendingRow('LEGACY').count(), 1)
      await runSearch()
      assert.equal(await pendingRow('LEGACY').count(), 0)
      assert.equal(await pendingRow('100').count(), 1)
      await filterForm.getByLabel('状態', { exact: true }).selectOption('all')
      await filterForm.getByLabel('担当者', { exact: true }).selectOption('Reader')
      await filterForm.getByLabel('仕入先', { exact: true }).fill('仕入')
      await filterForm.getByLabel('産地・品名', { exact: true }).fill('青森 青天')
      await filterForm.getByLabel('仕切書No', { exact: true }).fill('１００')
      await runSearch()
      assert.equal(await pendingRow('100').count(), 1)
      assert.equal(await pendingRow('101').count(), 0)
      assert.equal(await pendingRow('LEGACY').count(), 0)
      await filterForm.getByLabel('担当者', { exact: true }).selectOption('')
      await filterForm.getByLabel('仕入先', { exact: true }).clear()
      await filterForm.getByLabel('産地・品名', { exact: true }).clear()
      await filterForm.getByLabel('仕切書No', { exact: true }).clear()
      const startDate = filterForm.getByLabel('開始日をカレンダーから選択', { exact: true })
      const endDate = filterForm.getByLabel('終了日をカレンダーから選択', { exact: true })
      await startDate.evaluate(input => { input.dataset.pickerCalls = '0'; input.showPicker = () => { input.dataset.pickerCalls = String(Number(input.dataset.pickerCalls) + 1) } })
      await startDate.scrollIntoViewIfNeeded()
      const dateBounds = await startDate.locator('xpath=../..').boundingBox()
      for (const x of [dateBounds.x + 5, dateBounds.x + dateBounds.width / 2, dateBounds.x + dateBounds.width - 5]) {
        if (width === 390) await reader.touchscreen.tap(x, dateBounds.y + dateBounds.height / 2)
        else await reader.mouse.click(x, dateBounds.y + dateBounds.height / 2)
      }
      assert.equal(await startDate.getAttribute('data-picker-calls'), '3')
      await startDate.evaluate(input => { delete input.showPicker })
      await startDate.fill('2024-10-07')
      await endDate.fill('2024-10-07')
      await runSearch()
      assert.equal(await pendingRow('100').count(), 1)
      assert.equal(await pendingRow('101').count(), 0)
      await startDate.fill('2025-10-07')
      await searchButton.click()
      await filterForm.getByRole('alert').filter({ hasText: '開始日が終了日より後' }).waitFor()
      assert.equal(await pendingRow('100').count(), 1)
      await startDate.fill('')
      await endDate.fill('')
      await runSearch()
      await pendingRow('LEGACY').waitFor()
      if (process.env.QA_ARTIFACTS) await filterForm.screenshot({ path: path.join(process.env.QA_ARTIFACTS, `statement-filters-${width}.png`) })
      await reader.getByRole('button', { name: '100', exact: true }).click()
      await reader.getByRole('status').filter({ hasText: '読取者本人は確認できません' }).waitFor()
      assert.equal(await reader.getByRole('button', { name: '確認して確定', exact: true }).count(), 0)
      const readerEditor = reader.getByRole('region', { name: '仕切書を確認', exact: true })
      assert.equal(await readerEditor.locator('td[data-label="数量"] input').first().evaluate(input => getComputedStyle(input).appearance), 'textfield')
      assert.equal(await readerEditor.getByText('荷姿', { exact: true }).count(), 0)
      assert.equal(await readerEditor.getByText('インボイス登録番号が記載されていません。', { exact: true }).count(), 0)
      assert.equal(await readerEditor.getByText('荷姿のみの記載のため、直上の明細から品名を引き継ぎました。', { exact: true }).count(), 0)
      const detailImage = readerEditor.locator('button.purchase-statement-file-link')
      assert.match(await detailImage.textContent(), /\.jpg$/)
      await readerEditor.getByRole('img', { name: '仕切書の原画像', exact: true }).waitFor()
      assert.equal(imageRequests, 1)
      assert.equal(await reader.getByRole('dialog', { name: '保存した仕切書画像', exact: true }).count(), 0)
      const readerImageTab = await openStatementImageTab(reader, detailImage)
      assert.equal(imageRequests, 2)
      await readerImageTab.close()
      reader.once('dialog', prompt => prompt.dismiss())
      await readerEditor.getByRole('button', { name: '削除', exact: true }).click()
      await readerEditor.getByLabel('仕入先', { exact: true }).fill('撮影者が修正した仕入先')
      const readerTotal = readerEditor.locator('.purchase-statement-common label').filter({ hasText: '税込合計金額' }).locator('input')
      const saveChanges = readerEditor.getByRole('button', { name: '修正を保存', exact: true })
      await saveChanges.click()
      await readerEditor.getByRole('alert').filter({ hasText: '免税額の入力が必須' }).waitFor()
      await readerEditor.getByRole('button', { name: '明細を追加', exact: true }).click()
      const added = readerEditor.locator('.purchase-statement-details tbody tr').last()
      await added.locator('td[data-label="品名"] input').fill(longProductName)
      await added.locator('td[data-label="単価"] input').fill('150.25')
      await added.locator('td[data-label="数量"] input').fill('2')
      const addedAmount = added.locator('td[data-label="金額"] input')
      assert.equal(await addedAmount.inputValue(), '300.5')
      assert.equal(await readerTotal.inputValue(), '1,400.5')
      await addedAmount.fill('301')
      await saveChanges.click()
      await readerEditor.getByText('2行目の金額が数量×単価（300.5円）と一致しません。', { exact: true }).waitFor()
      await added.locator('td[data-label="数量"] input').fill('3')
      await added.locator('td[data-label="数量"] input').fill('2')
      await readerTotal.fill('1401')
      await saveChanges.click()
      await readerEditor.getByText('税込合計金額が明細と消費税区分に基づく計算結果（1,400.5円）と一致しません。', { exact: true }).waitFor()
      await readerEditor.getByLabel('消費税区分', { exact: true }).selectOption('inclusive')
      assert.equal(await readerTotal.inputValue(), '1,300.5')
      await readerEditor.getByLabel('消費税区分', { exact: true }).selectOption('exclusive')
      await readerEditor.getByRole('button', { name: '明細を追加', exact: true }).click()
      const exemption = readerEditor.locator('.purchase-statement-details tbody tr').last()
      await exemption.locator('td[data-label="品名"] input').fill('免税')
      await exemption.locator('td[data-label="金額"] input').fill('-50')
      assert.equal(await readerTotal.inputValue(), '1,350.5')
      await saveChanges.click()
      await readerEditor.waitFor({ state: 'detached' })
      await reader.getByRole('status').filter({ hasText: '修正を保存しました。仕切書は確認待ちです。' }).waitFor()
      const savedDraft = (await rpc('reader', 'flexcon_list_pending_purchase_statements', { p_worker_id: 'reader' })).find(statement => statement.document_number === '100')
      assert.equal(Number(savedDraft.total_amount), 1350.5)
      assert.equal(Number(savedDraft.items[1].amount), 300.5)
      assert.equal(Number(savedDraft.items[2].amount), -50)

      const reviewer = await createPage('reviewer')
      await selectStatementTab(reviewer, '仕切書一覧')
      const row = reviewer.locator('.purchase-statement-pending-rows').filter({ has: reviewer.getByRole('button', { name: '100', exact: true }) })
      await row.locator('.purchase-statement-date-warning').waitFor()
      assert.equal(await reviewer.locator('.purchase-statement-pending-rows .purchase-statement-date-warning').count(), 1)
      await reviewer.bringToFront()
      const pendingRefresh = new Promise(resolve => { onPendingRefresh = resolve })
      const nextPendingRequest = reviewer.waitForRequest('**/rest/v1/rpc/flexcon_list_pending_purchase_statements', { timeout: 10000 })
      await reviewer.evaluate(() => window.dispatchEvent(new Event('focus')))
      await nextPendingRequest
      await pendingRefresh
      try {
        assert.equal(await reviewer.getByRole('button', { name: '検索', exact: true }).isEnabled(), true)
        assert.equal(await reviewer.getByText('一覧を読み込んでいます').count(), 0)
      } finally { resumePendingRefresh() }
      await row.locator('td').first().click()
      const dialog = reviewer.getByRole('region', { name: '仕切書を確認', exact: true })
      await dialog.waitFor()
      const warehouseSelect = dialog.getByLabel('保管先倉庫', { exact: true })
      assert.equal(await warehouseSelect.inputValue(), '')
      assert.equal(await warehouseSelect.getAttribute('aria-invalid'), 'true')
      assert.equal(await warehouseSelect.evaluate(element => getComputedStyle(element).color), 'rgb(185, 28, 28)')
      await dialog.locator('.purchase-statement-date-warning input[type=text]').waitFor()
      assert.equal(await dialog.getByLabel('担当者', { exact: true }).inputValue(), 'Reader')
      assert.equal(await dialog.getByText('荷姿', { exact: true }).count(), 0)
      assert.equal(await dialog.getByLabel('仕入先', { exact: true }).inputValue(), '撮影者が修正した仕入先')
      assert.equal(await dialog.getByRole('button', { name: '削除', exact: true }).count(), 0)
      assert.equal(await dialog.getByText('元画像で数量を確認してください', { exact: true }).count(), 1)
      const items = dialog.locator('.purchase-statement-details tbody tr').first()
      const quantity = items.locator('td[data-label="数量"] input')
      await quantity.fill('2')
      assert.equal(await items.locator('td[data-label="金額"] input').inputValue(), '2,000')
      const editorImage = dialog.locator('button.purchase-statement-file-link')
      const inlineImage = dialog.getByRole('img', { name: '仕切書の原画像', exact: true })
      await inlineImage.waitFor()
      assert.equal(imageRequests, 3)
      const fields = await dialog.locator('.purchase-statement-common-grid').boundingBox()
      const preview = await dialog.locator('.purchase-statement-preview').boundingBox()
      const lines = await dialog.locator('.purchase-statement-details').boundingBox()
      if (width === 1440) assert.ok(preview.x + preview.width <= fields.x, 'image is left of statement information')
      else assert.ok(preview.y + preview.height <= fields.y, 'mobile preview is above statement information')
      assert.ok(lines.y >= Math.max(fields.y + fields.height, preview.y + preview.height), 'item table is below image and information')
      if (width === 1440) await checkCompactStatementDetails(reviewer, dialog, 'editor')
      if (process.env.QA_ARTIFACTS) await dialog.screenshot({ path: path.join(process.env.QA_ARTIFACTS, `statement-detail-layout-${width}.png`) })
      const reviewImageTab = await openStatementImageTab(reviewer, editorImage)
      assert.equal(imageRequests, 4)
      const originalImage = reviewImageTab.locator('#statement')
      await originalImage.click()
      assert.equal(await originalImage.evaluate(element => element.getBoundingClientRect().width), await originalImage.evaluate(element => element.naturalWidth))
      await originalImage.press('Enter')
      assert.equal(await originalImage.evaluate(element => element.getBoundingClientRect().width), await reviewImageTab.evaluate(() => window.innerWidth))
      await reviewer.bringToFront()
      await dialog.waitFor()
      assert.equal(await quantity.inputValue(), '2')
      const supplier = dialog.getByLabel('仕入先', { exact: true })
      await supplier.click()
      await supplier.fill('画像を見ながら修正した仕入先')
      assert.equal(await supplier.inputValue(), '画像を見ながら修正した仕入先')
      assert.equal(reviewImageTab.isClosed(), false)
      const amount = items.locator('td[data-label="金額"] input')
      assert.equal(await amount.inputValue(), '2,000')
      const tax = dialog.getByLabel('消費税額', { exact: true })
      await tax.click(); await tax.fill('200')
      const total = dialog.locator('.purchase-statement-common label').filter({ hasText: '税込合計金額' }).locator('input')
      assert.equal(await total.inputValue(), '2,450.5')
      await total.fill('2200')
      await dialog.getByRole('button', { name: '確認して確定', exact: true }).click()
      await checkConfirmationError(reviewer, '税込合計金額が明細と消費税区分に基づく計算結果（2,450.5円）と一致しません。')
      await dialog.getByText('税込合計金額が明細と消費税区分に基づく計算結果（2,450.5円）と一致しません。', { exact: true }).waitFor()
      await total.click(); await total.fill('2450.5')
      assert.equal(await total.inputValue(), '2450.5')
      if (process.env.QA_ARTIFACTS) await reviewer.screenshot({ path: path.join(process.env.QA_ARTIFACTS, `statement-review-${width}.png`) })
      await dialog.getByRole('button', { name: '確認して確定', exact: true }).click()
      await checkConfirmationError(reviewer, '保管先倉庫を選択してください。')
      assert.equal((await dialog.getByRole('alert').allTextContents()).join(' '), '保管先倉庫を選択してください。')
      await dialog.getByRole('alert').filter({ hasText: '保管先倉庫を選択してください。' }).waitFor()
      await warehouseSelect.selectOption(statementWarehouseId)
      assert.equal(await warehouseSelect.getAttribute('aria-invalid'), null)
      assert.notEqual(await warehouseSelect.evaluate(element => getComputedStyle(element).color), 'rgb(185, 28, 28)')
      const confirmButton = dialog.getByRole('button', { name: '確認して確定', exact: true })
      rejectConfirmation = true
      await confirmButton.click()
      await checkConfirmationError(reviewer, '一時的に確定できませんでした。')
      assert.equal(await warehouseSelect.inputValue(), statementWarehouseId)
      assert.equal((await total.inputValue()).replaceAll(',', ''), '2450.5')
      await confirmButton.click()
      await dialog.waitFor({ state: 'detached' })
      assert.equal(reviewImageTab.isClosed(), false)
      await reviewImageTab.close()
      await reviewer.getByRole('status').filter({ hasText: '仕切書を確認し、確定しました' }).waitFor()
      await reviewer.getByRole('button', { name: '101', exact: true }).waitFor()
      const confirmedRow = reviewer.locator('.purchase-statement-overview tbody:not(.purchase-statement-pending-rows)').filter({ has: reviewer.getByRole('button', { name: '100', exact: true }) })
      await confirmedRow.waitFor()
      assert.equal(await confirmedRow.locator('td').first().textContent(), '')
      assert.equal(await reviewer.getByRole('button', { name: '100', exact: true }).count(), 1)
      const result = (await db.query("select s.*, d.confirmed_by_worker_id from flexcon_purchase_statements s join flexcon_purchase_statement_drafts d on d.confirmed_statement_id=s.id where s.document_number='100'")).rows[0]
      assert.equal(await confirmedRow.locator('tr').first().locator('td').last().textContent(), result.id)
      assert.equal(result.created_by_worker_id, 'reader')
      assert.equal(result.confirmed_by_worker_id, 'reviewer')
      assert.equal(Number(result.total_amount), 2450.5)
      const confirmedItems = await db.query('select product_name,amount from public.flexcon_purchase_statement_items where statement_id=$1 order by line_no', [result.id])
      assert.deepEqual(confirmedItems.rows.map(item => [item.product_name, Number(item.amount)]), [['青天のへきれき', 2000], [longProductName, 300.5], ['免税', -50]])
      assert.equal(result.storage_location_name, statementWarehouseName)
      assert.equal((await db.query('select package_type from public.flexcon_purchase_statement_items where statement_id=$1', [result.id])).rows[0].package_type, '')
      assert.equal(await reviewer.getByRole('button', { name: '101', exact: true }).count(), 1)
      await confirmedRow.locator('tr').nth(1).locator('td').first().click()
      await reviewer.getByText(statementWarehouseName, { exact: true }).waitFor()
      const confirmedDetail = reviewer.getByRole('region', { name: '仕切書の詳細', exact: true })
      await confirmedDetail.getByRole('img', { name: '仕切書の原画像', exact: true }).waitFor()
      assert.equal(await confirmedDetail.getByText('確認済み', { exact: true }).count(), 1)
      assert.match(await confirmedDetail.locator('.purchase-statement-confirmation-info').textContent(), /確認者 Reviewer/i)
      const confirmedFields = await confirmedDetail.locator('.purchase-statement-detail-summary').boundingBox()
      const confirmedPreview = await confirmedDetail.locator('.purchase-statement-preview').boundingBox()
      if (width === 1440) assert.ok(confirmedPreview.x + confirmedPreview.width <= confirmedFields.x)
      else assert.ok(confirmedPreview.y + confirmedPreview.height <= confirmedFields.y)
      if (width === 1440) await checkCompactStatementDetails(reviewer, confirmedDetail, 'confirmed')
      if (process.env.QA_ARTIFACTS) await confirmedDetail.screenshot({ path: path.join(process.env.QA_ARTIFACTS, `statement-confirmed-layout-${width}.png`) })
      const confirmedImageTab = await openStatementImageTab(reviewer, confirmedDetail.locator('button.purchase-statement-file-link'))
      await confirmedImageTab.close()
      assert.equal(await confirmedDetail.getByRole('button', { name: '編集', exact: true }).count(), 0)
      assert.equal(await confirmedDetail.getByRole('button', { name: '削除', exact: true }).count(), 0)
      const admin = await createPage('admin')
      const orderNames = ['にんにくC2L', 'にんにくAL', 'にんにくB2L', 'あきたこまち', 'にんにくA2L']
      const categories = []
      for (const name of ['か種別', 'あ種別']) categories.push(await rpc('admin', 'flexcon_save_purchase_statement_master', {
        p_worker_id: 'admin', p_value_id: null, p_value_type: 'category', p_name: name,
        p_product_category_id: null, p_is_variety_rice: false,
      }))
      const [laterCategory, earlierCategory] = categories
      for (const [index, name] of orderNames.entries()) await rpc('admin', 'flexcon_save_purchase_statement_master', {
        p_worker_id: 'admin', p_value_id: null, p_value_type: 'product', p_name: name,
        p_product_category_id: index === 4 ? null : index === 3 ? laterCategory : earlierCategory, p_is_variety_rice: index === 3,
      })
      await selectStatementTab(admin, 'マスタ管理')
      const masterTabList = admin.getByRole('tablist', { name: 'マスタ管理', exact: true })
      const masterPanel = admin.getByRole('tabpanel')
      const masterTabLabels = ['社員管理', '在庫商品管理', '仕入商品管理', '保管場所管理', '販売先管理', '産地']
      await masterTabList.waitFor()
      assert.equal(await masterTabList.getAttribute('aria-orientation'), 'vertical')
      assert.equal(await masterTabList.evaluate(element => Boolean(element.closest('.statement-navigation'))), true)
      assert.deepEqual(await masterTabList.getByRole('tab').allTextContents(), masterTabLabels)
      const subtabBoxes = await Promise.all((await masterTabList.getByRole('tab').all()).map(tab => tab.boundingBox()))
      assert.ok(subtabBoxes.every((box, index) => index === 0 || (box.x === subtabBoxes[0].x && box.y > subtabBoxes[index - 1].y)))
      assert.equal(await masterTabList.getByRole('tab', { name: '社員管理', exact: true }).getAttribute('aria-selected'), 'true')
      assert.deepEqual(await masterPanel.getByRole('heading').allTextContents(), ['社員管理'])
      await selectMasterSubtab(admin, '社員管理')
      const employeeDraft = masterPanel.getByRole('textbox', { name: '社員名', exact: true })
      await employeeDraft.fill('切替確認用')
      for (const name of ['仕入商品管理', '保管場所管理', '販売先管理', '産地']) {
        await selectMasterSubtab(admin, name)
        assert.deepEqual(await masterPanel.getByRole('heading').allTextContents(), [name])
      }
      await selectMasterSubtab(admin, '社員管理')
      assert.equal(await employeeDraft.inputValue(), '切替確認用')
      await employeeDraft.clear()
      await selectMasterSubtab(admin, '在庫商品管理')
      assert.deepEqual(await masterPanel.getByRole('heading').allTextContents(), ['種別', '在庫商品管理'])
      if (process.env.QA_ARTIFACTS) {
        await admin.screenshot({ path: path.join(process.env.QA_ARTIFACTS, `statement-master-tabs-${width}.png`) })
        if (width === 390) {
          await showStatementNavigation(admin)
          await admin.waitForFunction(() => Math.abs(document.querySelector('.statement-navigation').getBoundingClientRect().left) < 1)
          await admin.screenshot({ path: path.join(process.env.QA_ARTIFACTS, 'statement-master-sidebar-390.png') })
          await selectMasterSubtab(admin, '在庫商品管理')
        }
      }
      const productMaster = admin.locator('.purchase-statement-product-master')
      const sourceHandle = productMaster.getByRole('button', { name: `${orderNames[0]}をドラッグして並び替え`, exact: true })
      const targetHandle = productMaster.getByRole('button', { name: `${orderNames[4]}をドラッグして並び替え`, exact: true })
      await sourceHandle.waitFor()
      await targetHandle.scrollIntoViewIfNeeded()
      await sourceHandle.scrollIntoViewIfNeeded()
      const sourceBox = await sourceHandle.boundingBox()
      const targetBox = await targetHandle.boundingBox()
      const start = { x: sourceBox.x + sourceBox.width / 2, y: sourceBox.y + sourceBox.height / 2 }
      const end = { x: targetBox.x + targetBox.width / 2, y: targetBox.y + targetBox.height - 2 }
      if (width === 390) {
        const cdp = await admin.context().newCDPSession(admin)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] })
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [end] })
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await cdp.detach()
      } else {
        await admin.mouse.move(start.x, start.y)
        await admin.mouse.down()
        await admin.mouse.move(end.x, end.y, { steps: 12 })
        await admin.mouse.up()
      }
      const names = async () => (await productMaster.locator('tbody tr td:nth-child(2) input').evaluateAll(inputs => inputs.map(input => input.value))).filter(name => orderNames.includes(name))
      assert.deepEqual(await names(), [...orderNames.slice(1), orderNames[0]])
      const saveProductOrder = productMaster.getByRole('button', { name: '変更を保存', exact: true })
      await productMaster.getByLabel('あきたこまちの単位', { exact: true }).fill('kg')
      await productMaster.getByLabel('にんにくALの単位', { exact: true }).fill('箱')
      const clickMasterControl = async control => {
        if (width !== 390) return control.click()
        await control.scrollIntoViewIfNeeded()
        assert.ok(await control.evaluate(element => {
          const bounds = element.getBoundingClientRect()
          const x = bounds.x + bounds.width / 2
          const y = bounds.y + bounds.height / 2
          return element.contains(document.elementFromPoint(x, y))
            && y >= visualViewport.offsetTop && y < visualViewport.offsetTop + visualViewport.height
        }))
        // Chromium's emulated mobile visual viewport can be panned separately from its layout viewport.
        await control.press('Enter')
      }
      await clickMasterControl(saveProductOrder)
      await admin.getByRole('status').filter({ hasText: '変更をまとめて保存しました' }).waitFor()
      await admin.waitForFunction(() => !document.querySelector('.purchase-statement-product-master .primary-button')?.disabled)
      const savedNames = async () => (await db.query("select name from flexcon_purchase_statement_master_values where value_type='product' order by sort_order")).rows.map(row => row.name).filter(name => orderNames.includes(name))
      assert.deepEqual(await savedNames(), [...orderNames.slice(1), orderNames[0]])
      assert.equal((await db.query("select unit from flexcon_purchase_statement_master_values where name='あきたこまち'")).rows[0].unit, 'kg')
      await productMaster.getByLabel(`${orderNames[1]}の種別`, { exact: true }).selectOption(laterCategory)
      await clickMasterControl(productMaster.getByRole('button', { name: '五十音順で並べ替え' }))
      const sortedNames = [orderNames[2], orderNames[0], orderNames[3], orderNames[1], orderNames[4]]
      assert.deepEqual(await names(), sortedNames)
      await clickMasterControl(saveProductOrder)
      await admin.waitForFunction(() => !document.querySelector('.purchase-statement-product-master .primary-button')?.disabled)
      assert.deepEqual(await savedNames(), sortedNames)
      if (width === 1440) {
        const extraNames = Array.from({ length: 24 }, (_, index) => `移動確認商品${index + 1}`)
        for (const name of extraNames) await rpc('admin', 'flexcon_save_purchase_statement_master', {
          p_worker_id: 'admin', p_value_id: null, p_value_type: 'product', p_name: name,
          p_product_category_id: null, p_is_variety_rice: false,
        })
        await selectStatementTab(admin, '仕切書一覧')
        await selectStatementTab(admin, 'マスタ管理')
        await selectMasterSubtab(admin, '在庫商品管理')
        const lastHandle = productMaster.getByRole('button', { name: `${extraNames.at(-1)}をドラッグして並び替え`, exact: true })
        await lastHandle.waitFor()
        await sourceHandle.scrollIntoViewIfNeeded()
        const box = await sourceHandle.boundingBox()
        await admin.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await admin.mouse.down()
        await admin.mouse.move(box.x + box.width / 2, 889, { steps: 10 })
        await admin.waitForFunction(name => {
          const button = Array.from(document.querySelectorAll('.product-master-drag-handle')).find(element => element.getAttribute('aria-label') === name)
          return button && button.getBoundingClientRect().bottom < innerHeight
        }, `${extraNames.at(-1)}をドラッグして並び替え`)
        const lastBox = await lastHandle.boundingBox()
        await admin.mouse.move(lastBox.x + lastBox.width / 2, lastBox.y + lastBox.height - 2)
        await admin.mouse.up()
        const lastProduct = productMaster.locator('tbody tr td:nth-child(2) input').last()
        assert.equal(await lastProduct.inputValue(), orderNames[0])
        await saveProductOrder.click()
        await admin.waitForFunction(() => !document.querySelector('.purchase-statement-product-master .primary-button')?.disabled)
        assert.equal((await db.query("select name from flexcon_purchase_statement_master_values where value_type='product' order by sort_order desc limit 1")).rows[0].name, orderNames[0])
      }
      const masterNavigation = await showStatementNavigation(admin)
      const masterParent = masterNavigation.getByRole('button', { name: 'マスタ管理', exact: true })
      await masterParent.press('Enter')
      await masterNavigation.getByRole('button', { name: 'マスタ管理', expanded: false }).waitFor()
      await masterParent.press('Enter')
      await masterNavigation.getByRole('button', { name: 'マスタ管理', expanded: true }).waitFor()
      await masterNavigation.getByRole('tab', { name: '仕入商品管理', exact: true }).press('Enter')
      const purchaseMaster = admin.locator('.purchase-inventory-master')
      await purchaseMaster.locator('thead').waitFor()
      assert.deepEqual(await purchaseMaster.locator('thead th').allTextContents(), ['種別', '品名', '単位', 'くず米種別'])
      for (const name of ['仕入米A', '仕入米B']) {
        await purchaseMaster.getByRole('button', { name: '新規作成', exact: true }).click()
        await purchaseMaster.getByLabel('品名', { exact: true }).fill(name)
        await purchaseMaster.getByLabel('在庫商品を検索').fill('あきた')
        const destination = purchaseMaster.getByLabel('在庫計上先', { exact: true })
        assert.equal(await destination.locator('option').count(), 2)
        await destination.selectOption({ label: 'か種別 / あきたこまち' })
        assert.equal(await purchaseMaster.getByLabel('在庫計上先の単位').textContent(), 'kg')
        assert.equal(await purchaseMaster.getByLabel('在庫計上先のくず米種別').textContent(), 'ON')
        assert.equal(await purchaseMaster.getByRole('switch', { name: 'くず米種別' }).count(), 0)
        await purchaseMaster.getByLabel('仕切書キーワード').fill('米A、米B')
        await purchaseMaster.getByRole('button', { name: '登録', exact: true }).click()
        await purchaseMaster.getByRole('button', { name, exact: true }).waitFor()
        assert.deepEqual(await purchaseMaster.locator('tbody tr').filter({ hasText: name }).locator('td').allTextContents(), ['か種別', name, 'kg', 'ON'])
      }
      await purchaseMaster.getByRole('button', { name: '仕入米A', exact: true }).click()
      assert.equal(await purchaseMaster.getByLabel('在庫計上先のくず米種別').textContent(), 'ON')
      await purchaseMaster.getByLabel('品名', { exact: true }).fill('未保存')
      await purchaseMaster.getByRole('button', { name: 'キャンセル' }).click()
      await purchaseMaster.getByRole('button', { name: '仕入米A', exact: true }).waitFor()
      const purchaseHandles = purchaseMaster.locator('.product-master-drag-handle')
      const firstBox = await purchaseHandles.first().boundingBox()
      const lastBox = await purchaseHandles.last().boundingBox()
      const dragStart = { x: firstBox.x + firstBox.width / 2, y: firstBox.y + firstBox.height / 2 }
      const dragEnd = { x: lastBox.x + lastBox.width / 2, y: lastBox.y + lastBox.height - 2 }
      if (width === 390) {
        const cdp = await admin.context().newCDPSession(admin)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [dragStart] })
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [dragEnd] })
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await cdp.detach()
      } else {
        await admin.mouse.move(dragStart.x, dragStart.y)
        await admin.mouse.down()
        await admin.mouse.move(dragEnd.x, dragEnd.y, { steps: 8 })
        await admin.mouse.up()
      }
      await admin.getByRole('status').filter({ hasText: '並び順を保存しました' }).waitFor()
      assert.deepEqual((await db.query('select name from flexcon_purchase_inventory_master order by sort_order')).rows.map(row => row.name), ['仕入米B', '仕入米A'])
      await purchaseMaster.getByRole('button', { name: '仕入米B', exact: true }).click()
      await purchaseMaster.getByLabel('在庫商品を検索').fill('にんにくAL')
      await purchaseMaster.getByLabel('在庫計上先', { exact: true }).selectOption({ label: 'か種別 / にんにくAL' })
      assert.equal(await purchaseMaster.getByLabel('在庫計上先の単位').textContent(), '箱')
      assert.equal(await purchaseMaster.getByLabel('在庫計上先のくず米種別').textContent(), 'OFF')
      await clickMasterControl(purchaseMaster.getByRole('button', { name: '更新', exact: true }))
      await purchaseMaster.getByRole('button', { name: '仕入米B', exact: true }).waitFor()
      assert.deepEqual(await purchaseMaster.locator('tbody tr').filter({ hasText: '仕入米B' }).locator('td').allTextContents(), ['か種別', '仕入米B', '箱', 'OFF'])
      const linkedPurchaseMasters = await rpc('admin', 'flexcon_list_purchase_inventory_master', { p_worker_id: 'admin' })
      assert.equal(linkedPurchaseMasters.find(item => item.name === '仕入米B').is_scrap_rice, false)
      await db.query("update flexcon_purchase_statement_master_values set is_variety_rice=true, unit='袋' where name='にんにくAL'")
      const refreshedPurchaseMasters = await rpc('admin', 'flexcon_list_purchase_inventory_master', { p_worker_id: 'admin' })
      assert.equal(refreshedPurchaseMasters.find(item => item.name === '仕入米B').is_scrap_rice, true)
      assert.equal(refreshedPurchaseMasters.find(item => item.name === '仕入米B').unit, '袋')
      await purchaseMaster.getByRole('button', { name: '仕入米B', exact: true }).click()
      admin.once('dialog', dialog => dialog.accept())
      await clickMasterControl(purchaseMaster.getByRole('button', { name: '削除' }))
      await purchaseMaster.getByRole('button', { name: '仕入米B', exact: true }).waitFor({ state: 'detached' })
      if (width === 390) {
        await admin.evaluate(() => window.scrollTo(0, 0))
        const navigation = await showStatementNavigation(admin)
        await navigation.getByRole('button', { name: '仕入情報', exact: true }).press('Enter')
        await navigation.getByRole('tab', { name: '一覧', exact: true }).press('Enter')
        await navigation.waitFor({ state: 'hidden' })
      } else await selectStatementTab(admin, '仕切書一覧')
      await admin.getByRole('button', { name: '100', exact: true }).click()
      await admin.getByRole('button', { name: '編集', exact: true }).click()
      const confirmedEditor = admin.getByRole('region', { name: '仕切書を編集', exact: true })
      const confirmedTotal = confirmedEditor.locator('.purchase-statement-common label').filter({ hasText: '税込合計金額' }).locator('input')
      await confirmedEditor.getByRole('button', { name: '明細を追加', exact: true }).click()
      const confirmedAdded = confirmedEditor.locator('.purchase-statement-details tbody tr').last()
      await confirmedAdded.locator('td[data-label="品名"] input').fill('確定後追加')
      await confirmedAdded.locator('td[data-label="数量"] input').fill('2')
      await confirmedAdded.locator('td[data-label="単価"] input').fill('250')
      assert.equal(await confirmedAdded.locator('td[data-label="金額"] input').inputValue(), '500')
      assert.equal(await confirmedTotal.inputValue(), '2,950.5')
      await confirmedEditor.getByRole('button', { name: '4行目を削除', exact: true }).click()
      assert.equal(await confirmedTotal.inputValue(), '2,450.5')
      const confirmedSecond = confirmedEditor.locator('.purchase-statement-details tbody tr').nth(1)
      await confirmedSecond.locator('td[data-label="単価"] input').fill('200')
      assert.equal(await confirmedSecond.locator('td[data-label="金額"] input').inputValue(), '400')
      assert.equal(await confirmedTotal.inputValue(), '2,550')
      await confirmedEditor.getByRole('button', { name: '仕切書を保存', exact: true }).click()
      await confirmedEditor.waitFor({ state: 'detached' })
      await admin.getByRole('status').filter({ hasText: '仕切書を保存しました。' }).waitFor()
      assert.equal(Number((await db.query('select total_amount from flexcon_purchase_statements where id=$1', [result.id])).rows[0].total_amount), 2550)
      assert.equal((await db.query('select count(*)::int as n from flexcon_purchase_statements')).rows[0].n, 2)
      const viewer = await createPage('viewer')
      await selectStatementTab(viewer, '仕切書一覧')
      await viewer.getByRole('button', { name: '100', exact: true }).click()
      const viewerConfirmed = viewer.getByRole('region', { name: '仕切書の詳細', exact: true })
      assert.equal(await viewerConfirmed.getByRole('button', { name: '編集', exact: true }).count(), 0)
      assert.equal(await viewerConfirmed.getByRole('button', { name: '削除', exact: true }).count(), 0)
      await viewerConfirmed.getByRole('button', { name: '一覧に戻る', exact: true }).click()
      await viewer.locator('.purchase-statement-overview tbody').filter({ has: viewer.getByRole('button', { name: '101', exact: true }) }).locator('td').nth(2).click()
      assert.equal(await viewer.getByRole('button', { name: '確認・修正', exact: true }).count(), 0)
      assert.equal(await viewer.getByRole('button', { name: '削除', exact: true }).count(), 0)
      await reader.getByRole('button', { name: '101', exact: true }).click()
      const exemptInput = reader.getByRole('region', { name: '仕切書を確認', exact: true }).locator('input[value="免税"]')
      await exemptInput.waitFor()
      assert.equal(await exemptInput.count(), 1)
      await reader.getByRole('region', { name: '仕切書を確認', exact: true }).getByRole('button', { name: '一覧に戻る', exact: true }).click()
      await reader.getByRole('button', { name: '101', exact: true }).waitFor()
      await reader.getByRole('button', { name: '101', exact: true }).click()
      await exemptInput.waitFor()
      reader.once('dialog', prompt => prompt.accept())
      await reader.getByRole('region', { name: '仕切書を確認', exact: true }).getByRole('button', { name: '削除', exact: true }).click()
      await reader.getByRole('status').filter({ hasText: '仕切書を削除しました。' }).waitFor()
      await admin.getByRole('button', { name: '102', exact: true }).click()
      admin.once('dialog', prompt => prompt.accept())
      await admin.getByRole('region', { name: '仕切書を確認', exact: true }).getByRole('button', { name: '削除', exact: true }).click()
      await admin.getByRole('status').filter({ hasText: '仕切書を削除しました。' }).waitFor()
      await admin.getByRole('button', { name: '102', exact: true }).waitFor({ state: 'detached' })
      for (const error of ['AI画像読取りサービスの利用上限に達しました。時間をおいて再試行してください。', '解析を完了できませんでした。時間をおいて再試行してください。']) {
        await anotherReader.locator('input[type=file]').setInputFiles(photo)
        await anotherReader.getByRole('button', { name: '次の仕切書を読み取る', exact: true }).waitFor({ state: 'visible' })
        await anotherReader.waitForFunction(() => !document.querySelector('.purchase-statement-actions .primary-button')?.disabled)
        const job = await rpc('reader', 'flexcon_purchase_queue_claim', { p_secret: queueSecret })
        await rpc('reader', 'flexcon_purchase_queue_fail', { p_job_id: job.id, p_lease_token: job.leaseToken, p_error: error })
      }
      await anotherReader.getByRole('button', { name: '解析状況を再読込' }).click()
      const reasons = anotherReader.locator('.purchase-queue-failure')
      await reasons.filter({ hasText: '失敗原因：AI画像読取りサービスの利用上限' }).waitFor()
      await reasons.filter({ hasText: '失敗原因：この解析では詳しい原因が記録されていません' }).waitFor()
      await reader.getByRole('button', { name: '解析状況を再読込' }).click()
      const otherReaderJob = reader.locator('tr[data-status="failed"]').filter({ hasText: '利用上限' })
      await otherReaderJob.getByRole('button', { name: '再試行', exact: true }).waitFor()
      assert.equal(await otherReaderJob.getByRole('button', { name: '待ち行列から外す', exact: true }).count(), 0)
      const failedRow = anotherReader.locator('tr[data-status="failed"]').filter({ hasText: '利用上限' })
      const dismiss = failedRow.getByRole('button', { name: '待ち行列から外す', exact: true })
      if (process.env.QA_ARTIFACTS) {
        await dismiss.scrollIntoViewIfNeeded()
        await anotherReader.screenshot({ path: path.join(process.env.QA_ARTIFACTS, `statement-failure-cause-${width}.png`) })
      }
      anotherReader.once('dialog', dialog => dialog.dismiss())
      await dismiss.click()
      assert.equal(dismissedJobs.size, 0)
      await dismiss.waitFor()
      anotherReader.once('dialog', dialog => dialog.accept())
      await dismiss.click()
      await anotherReader.getByRole('status').filter({ hasText: '失敗画像を待ち行列から外しました' }).waitFor()
      await failedRow.waitFor({ state: 'detached' })
      assert.equal(dismissedJobs.size, 1)
      await reasons.filter({ hasText: '詳しい原因が記録されていません' }).waitFor()
      await reader.getByRole('button', { name: '解析状況を再読込' }).click()
      await otherReaderJob.waitFor({ state: 'detached' })
      const riceCategory = await rpc('admin', 'flexcon_save_purchase_statement_master', {
        p_worker_id: 'admin', p_value_id: null, p_value_type: 'category', p_name: '米',
        p_product_category_id: null, p_is_variety_rice: false,
      })
      for (const name of ['青天のへきれき', '仕入実績なし']) {
        await rpc('admin', 'flexcon_save_purchase_statement_master', {
          p_worker_id: 'admin', p_value_id: null, p_value_type: 'product', p_name: name,
          p_product_category_id: riceCategory, p_is_variety_rice: true,
        })
      }
      const purchaseNavigation = await showStatementNavigation(reader)
      const purchaseParent = purchaseNavigation.getByRole('button', { name: '仕入情報', exact: true })
      if (await purchaseParent.getAttribute('aria-expanded') !== 'true') await purchaseParent.click()
      const purchaseTabs = purchaseNavigation.getByRole('tablist', { name: '仕入情報' })
      assert.deepEqual(await purchaseTabs.getByRole('tab').allTextContents(), ['一覧', '新規作成', '合計(米)'])
      await purchaseTabs.getByRole('tab', { name: '新規作成', exact: true }).click()
      const manual = reader.locator('.purchase-statement-editor')
      await manual.waitFor()
      assert.equal(await reader.locator('input[type=file]').count(), 0)
      await manual.getByLabel('仕切書№').fill('77777')
      await manual.getByLabel('担当者').fill('手入力担当者')
      await manual.getByLabel('仕入先').fill('手入力仕入先')
      await manual.getByLabel('登録番号（インボイス番号）').fill('T1234567890123')
      await manual.getByLabel('消費税区分').selectOption('inclusive')
      const line = manual.locator('tbody tr').first()
      await line.locator('td[data-label="品名"] input').fill('青天のへきれき')
      await line.locator('td[data-label="数量"] input').fill('999')
      await line.locator('td[data-label="単位"] input').fill('本')
      await line.locator('td[data-label="単価"] input').fill('1000')
      await manual.getByRole('button', { name: '確認待ちに保存' }).click()
      await reader.getByRole('status').filter({ hasText: '確認待ちに保存しました' }).waitFor()
      const summaryNav = await showStatementNavigation(reader)
      await summaryNav.getByRole('tab', { name: '合計(米)', exact: true }).click()
      const summary = reader.locator('.rice-purchase-summary')
      await summary.waitFor()
      assert.match(await summary.textContent(), /青天のへきれき/)
      assert.match(await summary.textContent(), /数量.*金額.*単価/s)
      assert.doesNotMatch(await summary.textContent(), /手入力担当者|999|仕入実績なし|確定後追加/)
      const viewerNav = await showStatementNavigation(viewer)
      assert.equal(await viewerNav.getByRole('tab', { name: '新規作成', exact: true }).count(), 0)
      await viewerNav.getByRole('tab', { name: '合計(米)', exact: true }).click()
      await viewer.locator('.rice-purchase-summary').waitFor()
      assert.deepEqual(errors, [])
      console.log(`Purchase review workflow passed at ${width}px`)
    } finally {
      for (const context of contexts) await context.close()
      await db.close()
    }
  }
} finally { await browser.close() }
