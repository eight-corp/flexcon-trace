import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import test from 'node:test'
import ts from 'typescript'
import { purchaseStatementDatabase, applyCurrentPurchaseStatementReviewMigrations, seedStatementWarehouse, statementWarehouseId, validHeader, validItems } from './fixtures/purchaseStatementDatabase.mjs'

test('queue edge saves images before AI, authenticates every action, retries uploads and preserves OCR rules', async () => {
  const { db, rpc, legacyId } = await purchaseStatementDatabase()
  try {
    await db.exec(fs.readFileSync('supabase/migrations/202611140001_purchase_statement_queue.sql', 'utf8'))
    await db.exec(fs.readFileSync('supabase/migrations/202611200003_purchase_statement_reader_name.sql', 'utf8'))
    await db.exec(`create function public.business_login_users(text) returns jsonb language sql as $$
      select coalesce(jsonb_agg(jsonb_build_object('workerName', worker_name)), '[]'::jsonb)
      from public.workers where active and worker_id='reader' and $1 = 'purchase_statements'
    $$`)
    await db.exec("update public.workers set worker_name = 'Reviewer Example' where worker_id = 'reviewer'")
    await db.exec(fs.readFileSync('supabase/migrations/202612150001_purchase_statement_document_recipient.sql', 'utf8'))
    await applyCurrentPurchaseStatementReviewMigrations(db)
    const recipientId = await rpc('admin', 'flexcon_save_purchase_statement_recipient', {
      p_worker_id: 'admin', p_name: 'Reviewer Example', p_recipient_surname: 'Reviewer',
    })
    assert.ok(recipientId)
    const recipientRows = (await rpc('admin', 'flexcon_list_purchase_statement_master', { p_worker_id: 'admin' }))
      .filter(row => row.value_type === 'recipient')
      .map((row, index) => ({ id: row.id, name: row.name, recipient_surname: row.recipient_surname, sort_order: index + 1 }))
    assert.equal(recipientRows.find(row => row.id === recipientId).recipient_surname, 'Reviewer')
    await rpc('admin', 'flexcon_save_purchase_statement_recipient_group', { p_worker_id: 'admin', p_items: recipientRows })
    await assert.rejects(rpc('reviewer', 'flexcon_save_purchase_statement_recipient_group', {
      p_worker_id: 'reviewer', p_items: recipientRows,
    }), /unauthorized/)
    await assert.rejects(rpc('reviewer', 'flexcon_save_purchase_statement_recipient', {
      p_worker_id: 'reviewer', p_name: 'Unauthorized', p_recipient_surname: 'Unauthorized',
    }), /unauthorized/)
    await seedStatementWarehouse(db)
    const legacy = (await rpc('viewer', 'flexcon_list_purchase_statements', { p_worker_id: 'viewer' })).find(row => row.id === legacyId)
    assert.equal(Object.hasOwn(legacy.items[0], 'package_type'), false)
    assert.equal((await db.query('select package_type from public.flexcon_purchase_statement_items where statement_id=$1', [legacyId])).rows[0].package_type, 'フレコン')
    await db.exec("update business_private.users set modern_only=true where worker_id='reviewer'")
    const secret = (await db.query('select secret from flexcon_queue_private.settings')).rows[0].secret
    const objects = new Map(), tasks = [], calls = [], logs = []
    let handler, failPayload = true, providerFailure, failSave = false
    let documentRecipient = ' Ｒｅｖｉｅｗｅｒ '
    let documentInvoiceStatus = 'blank'
    let documentInvoiceNumber = ''
    let documentIssuer = '見本仕入先'
    const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
    const fetchMock = async (input, options = {}) => {
      const url = new URL(input), body = options.body && typeof options.body === 'string' ? JSON.parse(options.body) : null
      calls.push({ url, options, body })
      if (url.hostname === 'generativelanguage.googleapis.com') {
        if (typeof providerFailure === 'number') {
          const status = providerFailure === 402 ? 'RESOURCE_EXHAUSTED' : 'private sentinel'
          return json({ error: { status, message: 'test provider failure; private sentinel', details: [
            { reason: 'private sentinel' },
            { reason: providerFailure === 429 ? 'RATE_LIMIT_EXCEEDED' : 'private sentinel', metadata: { account: 'private sentinel' } },
          ] } }, providerFailure)
        }
        if (providerFailure === 'timeout') throw new DOMException('private sentinel', 'TimeoutError')
        if (providerFailure === 'network') throw new TypeError('private sentinel')
        if (providerFailure === 'invalid') return json({ candidates: [{ content: { parts: [{ text: '<private sentinel>' }] } }] })
        if (providerFailure === 'empty') return json({})
        if (providerFailure === 'blocked') return json({ promptFeedback: { blockReason: 'SAFETY', blockReasonMessage: 'private sentinel' } })
        const taxOnly = !body.generationConfig.responseSchema.properties.lines
        const [item] = validItems()
        const lines = [
          { ...item, product_name: 'にんにくAB2L（13c）' },
          { product_name: '（1c.16k）' },
          { ...item, origin: '', crop_year: '', product_name: '（1c.16k）', quantity: 36, unit: 'kg' },
        ]
        const result = taxOnly ? { tax_treatment: 'inclusive' } : { ...validHeader('EDGE'), invoice_number: documentInvoiceNumber, invoice_number_status: documentInvoiceStatus, document_recipient: documentRecipient,
          document_addressee: '見本宛先株式会社', issuer: documentIssuer,
          exemption_amounts: providerFailure === 'no-lines' ? [] : [30],
          lines: providerFailure === 'no-lines' ? [] : lines, warnings: ['確認事項'] }
        return json({ candidates: [{ content: { parts: [{ text: JSON.stringify(result) }] } }] })
      }
      if (url.pathname.startsWith('/rest/v1/rpc/')) {
        const name = url.pathname.split('/').at(-1)
        if (name === 'business_session') return json({ ok: true, workerId: options.headers['x-business-session'], permissions: { purchase_statements: options.headers['x-business-session'] === 'viewer' ? 'viewer' : 'operator' } })
        if (name === 'flexcon_purchase_queue_complete' && failSave) return json({ message: 'private sentinel' }, 400)
        try { return json(await rpc(options.headers['x-business-session'] || 'reader', name, body)) }
        catch (error) { return json({ message: error.message }, 400) }
      }
      const path = url.pathname.replace('/storage/v1/object/', '')
      if (options.method === 'POST' && !path.startsWith('sign/')) {
        if (path.startsWith('purchase-statement-queue/') && failPayload) { failPayload = false; return json({}, 500) }
        if (objects.has(path)) return json({ statusCode: '409' }, 400)
        assert.equal(options.headers['x-upsert'], 'false')
        objects.set(path, options.body)
        return json({})
      }
      if (path.startsWith('authenticated/')) return objects.has(path.slice(14)) ? new Response(objects.get(path.slice(14))) : json({}, 404)
      if (path.startsWith('sign/')) return json({ signedURL: '/object/sign/test?token=private' })
      throw new Error(`Unexpected fetch: ${input}`)
    }
    const globals = { Request, Response, Uint8Array, atob, Date, Set, Error, crypto, TextEncoder, AbortSignal, DOMException,
      console: { info: (...args) => logs.push(args), warn: (...args) => logs.push(args), error: (...args) => logs.push(args) }, fetch: fetchMock,
      Deno: { env: { get: key => key === 'SUPABASE_URL' ? 'https://supabase.test' : key === 'GEMINI_MODEL' || key === 'GEMINI_FALLBACK_MODEL' ? undefined : 'test-secret' }, serve: callback => { handler = callback } },
      EdgeRuntime: { waitUntil: task => tasks.push(task) } }
    const engineExports = {}
    const transpile = source => ts.transpile(source, { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.CommonJS })
    const warningExports = {}
    vm.runInNewContext(transpile(fs.readFileSync('supabase/functions/_shared/statement-review-warnings.ts', 'utf8')), { ...globals, exports: warningExports })
    const keywordExports = {}
    vm.runInNewContext(transpile(fs.readFileSync('supabase/functions/_shared/purchase-product-keywords.ts', 'utf8')), { ...globals, exports: keywordExports })
    vm.runInNewContext(transpile(fs.readFileSync('supabase/functions/analyze-purchase-statement/index.ts', 'utf8').replace('import.meta.main', 'false')), { ...globals, exports: engineExports, require: name => name.includes('purchase-product-keywords') ? keywordExports : warningExports })
    const keywordExample = { lines: ['特選 青天', 'にんにくＡＢＬ', 'にんにくAL', 'くず米', '免税'].map(product_name => ({ product_name })), warnings: [] }
    keywordExports.applyPurchaseProductKeywords(keywordExample, [
      { name: '青天のへきれき', keywords: ['青天', '特選青天'] },
      { name: 'A規格', keywords: ['AL'] },
      { name: 'AB規格', keywords: ['ABL'] },
      { name: 'くず米Ａ', keywords: ['くず米'] },
      { name: 'くず米Ｂ', keywords: ['くず米'] },
    ])
    assert.deepEqual(keywordExample.lines.map(line => line.product_name), ['青天のへきれき', 'AB規格', 'A規格', 'くず米', '免税'])
    assert.match(keywordExample.warnings[0], /複数の仕入商品/)
    const garlicRows = ['A2L', 'AL', 'B2L', 'BL', 'C2L', 'CL', 'CM', '加工'].map((grade, index) => ({
      crop_year: index === 0 ? '2026' : '', origin: '',
      product_name: index < 2 ? 'にんにくA2L' : 'にんにくAB2L',
      written_product_name: index === 0 ? 'にんにく A2L' : `〃 ${grade}`,
      quantity: index + 1, unit_price: 100, amount: (index + 1) * 100,
    }))
    garlicRows[1].written_product_name = '〃 ＡＬ（10c） 9k'
    const garlic = engineExports.normalizeStatementLines({ lines: garlicRows }, [])
    assert.deepEqual(Array.from(garlic.lines, line => line.product_name), ['にんにくA2L', 'にんにくAL', 'にんにくB2L', 'にんにくBL', 'にんにくC2L', 'にんにくCL', 'にんにくCM', 'にんにく加工'])
    assert.ok(garlic.lines.every(line => line.crop_year === '2026' && !Object.hasOwn(line, 'written_product_name')))
    const gradeOnly = engineExports.normalizeStatementLines({ lines: [garlicRows[0], { ...garlicRows[1], written_product_name: 'ABM' }, { ...garlicRows[1], written_product_name: '〃' }, { ...garlicRows[1], product_name: '青天のへきれき', written_product_name: '青天のへきれき' }] }, [])
    assert.deepEqual(Array.from(gradeOnly.lines, line => line.product_name), ['にんにくA2L', 'にんにくABM', 'にんにくABM', '青天のへきれき'])
    const yearInProduct = engineExports.normalizeStatementLines({ lines: garlicRows.map((row, index) => ({
      ...row, crop_year: '', product_name: `2026年${row.product_name}`,
      written_product_name: index === 0 ? '令和８年産にんにく A2L' : row.written_product_name,
    })) }, [])
    assert.deepEqual(Array.from(yearInProduct.lines, line => line.product_name), ['にんにくA2L', 'にんにくAL', 'にんにくB2L', 'にんにくBL', 'にんにくC2L', 'にんにくCL', 'にんにくCM', 'にんにく加工'])
    assert.ok(yearInProduct.lines.every(line => line.crop_year === '2026'))
    const yearInRice = engineExports.normalizeStatementLines({ lines: [
      { product_name: '２０２５年産 青森 青天のへきれき', quantity: 1, unit_price: 100, amount: 100 },
      { product_name: 'まっしぐら（令和8年産）', quantity: 1, unit_price: 100, amount: 100 },
      { product_name: 'にんにく2L', crop_year: '令和8年', quantity: 1, unit_price: 100, amount: 100 },
    ] }, [])
    assert.deepEqual(Array.from(yearInRice.lines, line => [line.crop_year, line.origin, line.product_name]), [['2025', '青森', '青天のへきれき'], ['2026', '', 'まっしぐら'], ['2026', '', 'にんにく2L']])
    const reviewWarnings = input => Array.from(warningExports.statementReviewWarnings(input))
    const garlicMasterReview = { lines: garlic.lines, invoiceNumber: 'T1234567890123', productMasterNames: ['にんにくA2L', 'にんにくAL', 'にんにくB2L', 'にんにくBL', 'にんにくC2L', 'にんにくCL', 'にんにくCM'] }
    const missingGrade = '8行目の品名「にんにく加工」は品名マスタに登録されていません。'
    assert.deepEqual(reviewWarnings(garlicMasterReview), [missingGrade])
    assert.deepEqual(reviewWarnings({ ...garlicMasterReview, warnings: [missingGrade], productMasterNames: [...garlicMasterReview.productMasterNames, 'にんにく加工'] }), [])
    const informational = [
      '仕入先の登録番号が確認できませんでした。原本を確認してください。',
      '明細8行目の品名が免税のため、指示通りproduct_nameを免税、amountを負数として処理しました。',
      '明細2行目は荷姿のみの記載のため、直上の明細から産年、産地、品名を引き継ぎました。',
      'インボイス登録番号が記載されていません。',
    ]
    const regularLine = { product_name: '見本', quantity: 2, unit_price: 10000, amount: 20000 }
    const exemptionLine = { product_name: '免税', amount: -296 }
    const correctExemption = { warnings: [...informational, '税込合計金額の読取値19,704円が、税区分に基づく明細合計の計算結果（20,000円）と一致しません。原本を確認してください。'], invoiceNumber: '', lines: [regularLine, exemptionLine], totalAmount: 19704, taxTreatment: 'inclusive', taxAmount: 1481 }
    assert.deepEqual(reviewWarnings(correctExemption), [])
    const missingExemption = { ...correctExemption, warnings: informational, lines: [regularLine] }
    assert.deepEqual(reviewWarnings(missingExemption), ['免税の読取情報がありますが免税明細がありません。登録番号が空欄のため、免税額を原本で確認してください。'])
    assert.deepEqual(reviewWarnings({ ...missingExemption, totalAmount: 20000 }), ['インボイス番号が空欄の仕切書は免税額の入力が必須です。原本の免税行を確認してください。'])
    assert.deepEqual(reviewWarnings({ ...missingExemption, warnings: ['インボイス番号が空欄の仕切書は免税額の入力が必須です。原本の免税行を確認してください。'] }), ['インボイス番号が空欄の仕切書は免税額の入力が必須です。原本の免税行を確認してください。'])
    assert.deepEqual(reviewWarnings({ ...correctExemption, invoiceNumber: 'Ｔ１２３４５６７８９０１２' }), ['インボイス番号の数字が12桁です（13桁必要）。原本を確認してください。'])
    assert.deepEqual(reviewWarnings({ ...correctExemption, invoiceNumber: 'T1234567890123' }), ['インボイス番号がある仕切書に免税明細が含まれています。原本を確認してください。'])
    assert.deepEqual(reviewWarnings({ ...missingExemption, warnings: [], invoiceNumber: 'T1234567890123', totalAmount: 20000 }), [])
    const writtenUnreadable = warningExports.invoiceWrittenUnreadable
    const uncertainPresence = warningExports.invoicePresenceUncertain
    assert.deepEqual(reviewWarnings({ ...missingExemption, warnings: [writtenUnreadable], totalAmount: 20000 }), [writtenUnreadable])
    assert.deepEqual(reviewWarnings({ ...missingExemption, warnings: [uncertainPresence], totalAmount: 20000 }), [uncertainPresence])
    assert.deepEqual(reviewWarnings({ ...missingExemption, warnings: [writtenUnreadable], invoiceNumber: 'T1234567890123', totalAmount: 20000 }), [])
    assert.deepEqual(Array.from(warningExports.statementInvoiceExemptionErrors('', [regularLine], [writtenUnreadable])), [writtenUnreadable])
    const invoiceFormatWarning = 'インボイス番号がTと13桁の数字の形式になっていません。原本を確認してください。'
    assert.deepEqual(reviewWarnings({ ...missingExemption, warnings: [], invoiceNumber: 'X1234567890123', totalAmount: 20000 }), [invoiceFormatWarning])
    assert.deepEqual(reviewWarnings({ ...missingExemption, warnings: [], invoiceNumber: 'T１２３O４５６', totalAmount: 20000 }), ['インボイス番号の数字が6桁です（13桁必要）。原本を確認してください。'])
    assert.deepEqual(reviewWarnings({ ...correctExemption, lines: [regularLine, { ...exemptionLine, amount: null }], warnings: [] }), ['2行目の免税額をマイナス金額で入力してください。'])
    assert.deepEqual(reviewWarnings({ ...correctExemption, invoiceNumber: 'T1234567890123', lines: [{ ...regularLine, amount: 19000 }], warnings: [informational[2]] }), ['1行目の金額が数量×単価（20,000円）と一致しません。原本を確認してください。'])
    assert.deepEqual(reviewWarnings({ ...correctExemption, warnings: ['仕入先を特定できません。原本の右上、No.と登録番号の間の手書き行を確認してください。'] }), ['仕入先を特定できません。原本の右上、No.と登録番号の間の手書き行を確認してください。'])
    const separateExemption = { lines: [regularLine], exemption_amounts: [296], warnings: [] }
    engineExports.reconcileExemptionRows(separateExemption)
    assert.equal(separateExemption.lines[1].product_name, '免税')
    assert.equal(separateExemption.lines[1].amount, -296)
    const duplicateExemption = { lines: [regularLine, exemptionLine], exemption_amounts: [296], warnings: [] }
    engineExports.reconcileExemptionRows(duplicateExemption)
    assert.equal(duplicateExemption.lines.length, 2)
    const unresolvedExemption = { lines: [regularLine, { product_name: '免税', amount: 0 }], exemption_amounts: [296], warnings: [] }
    engineExports.reconcileExemptionRows(unresolvedExemption)
    assert.equal(unresolvedExemption.lines[1].amount, -296)
    const carriedOverExemption = { lines: [regularLine, { product_name: '見本', quantity: 0, unit_price: 0, amount: -296 }], exemption_amounts: [296], warnings: [] }
    engineExports.reconcileExemptionRows(carriedOverExemption)
    assert.equal(carriedOverExemption.lines.length, 2)
    assert.equal(carriedOverExemption.lines[1].product_name, '免税')
    const taxExample = (tax_treatment, tax_amount, total_amount, warnings = []) => ({
      tax_treatment, tax_rate: 8, tax_amount, total_amount,
      lines: [{ product_name: '見本', amount: 51000 }], warnings,
    })
    const taxInclusive = taxExample('inclusive', 3778, 51000, [
      '消費税額が明細金額(51000円)の8%計算結果(約4080円)と一致しません。記載値(3778円)を採用しました。品名の記載は画像に合わせました。',
    ])
    engineExports.validateStatementTax(taxInclusive)
    assert.deepEqual(Array.from(taxInclusive.warnings), ['品名の記載は画像に合わせました。'])
    assert.equal(taxInclusive.tax_amount, 3778)
    for (const [treatment, tax, total, expectedWarnings] of [
      ['inclusive', 3777, 51000, 0], ['inclusive', 3778, 51000, 0], ['inclusive', 4080, 51000, 1],
      ['exclusive', 4080, 55080, 0], ['exclusive', 3778, 54778, 1], ['exclusive', 4080, 51000, 1],
      ['', 3778, 51000, 0],
    ]) {
      const statement = taxExample(treatment, tax, total)
      engineExports.validateStatementTax(statement)
      assert.equal(statement.warnings.length, expectedWarnings)
    }
    const exemption = taxExample('inclusive', 100, 50970)
    exemption.lines.push({ product_name: '免税', amount: 30 })
    engineExports.validateStatementTax(exemption)
    assert.equal(exemption.warnings.length, 0)
    const queueExports = {}
    vm.runInNewContext(transpile(fs.readFileSync('supabase/functions/purchase-statement-queue/index.ts', 'utf8')), { ...globals, exports: queueExports, require: name => name.includes('_shared') ? warningExports : engineExports })
    const invoke = (body, actor = 'reader', workerSecret = '') => handler(new Request('https://edge.test', { method: 'POST',
      headers: workerSecret ? { 'x-queue-secret': workerSecret } : { apikey: 'test', authorization: 'Bearer test', 'x-business-session': actor, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }))
    const id = crypto.randomUUID()
    const enqueue = { action: 'enqueue', jobId: id, image: { imageBase64: '/9j/', mimeType: 'image/jpeg', headerRegionBase64: '/9j/', taxRegionBase64: '/9j/', detailRegionBase64: '/9j/', recipientRegionBase64: '/9j/AA==', lowerDetailRegionBase64: '/9j/BB==', productMasterNames: ['青天のへきれき'], originMasterNames: ['青森'] } }
    const denied = await invoke(enqueue, 'viewer')
    assert.equal(denied.status, 400)
    assert.equal((await denied.json()).reason, 'access_denied')
    const missingSession = await invoke(enqueue, '')
    assert.equal(missingSession.status, 400)
    assert.equal((await missingSession.json()).reason, 'session_expired')
    assert.equal(objects.size, 0)
    assert.equal((await invoke({}, 'reader', 'bad-secret')).status, 400)
    const invalidId = crypto.randomUUID()
    const invalid = await invoke({ ...enqueue, jobId: invalidId, image: { imageBase64: 'N0xU', mimeType: 'image/jpeg' } })
    assert.equal((await invalid.json()).reason, 'invalid_image')
    assert.equal((await db.query('select id from flexcon_purchase_statement_jobs where id=$1', [invalidId])).rows.length, 0)
    const uploadFailure = await invoke(enqueue)
    assert.equal(uploadFailure.status, 400)
    assert.equal((await uploadFailure.json()).reason, 'payload_upload')
    assert.equal(objects.size, 1)
    assert.equal((await invoke(enqueue)).status, 200)
    assert.equal((await invoke(enqueue)).status, 200)
    assert.equal(objects.size, 2)
    assert.equal(calls.some(call => call.url.hostname === 'generativelanguage.googleapis.com'), false)
    assert.equal((await invoke({}, 'reader', secret)).status, 200)
    await Promise.all(tasks.splice(0))
    const draft = (await rpc('reviewer', 'flexcon_list_pending_purchase_statements', { p_worker_id: 'reviewer' }))[0]
    assert.equal(draft.id, id)
    assert.equal(draft.created_by_worker_id, 'reader')
    assert.equal(draft.recipient, 'Reader', 'Prefer the authenticated reader registered in the employee master over the other employee read from the form')
    assert.equal((await db.query("select header ?| array['document_recipient','document_addressee'] as stored from flexcon_purchase_statement_drafts where id = $1", [id])).rows[0].stored, false)
    assert.equal(draft.tax_treatment, 'inclusive')
    assert.equal(draft.issuer, '見本仕入先')
    assert.equal(draft.items.length, 3)
    assert.deepEqual(draft.items.map(item => item.product_name), ['にんにくAB2L', 'にんにくAB2L', '免税'])
    assert.equal(Number(draft.items[1].quantity), 36)
    assert.equal(draft.items[1].unit, 'kg')
    assert.equal(draft.items[2].amount, -30)
    assert.equal(draft.items[2].crop_year, null)
    assert.ok(draft.items.every(item => !Object.hasOwn(item, 'package_type')))
    assert.ok(draft.warnings.includes('確認事項'))
    const providerCalls = calls.filter(call => call.url.hostname === 'generativelanguage.googleapis.com')
    const statementRequest = providerCalls.find(call => call.body.generationConfig.responseSchema.properties.lines).body
    const [prompt, , , headerPrompt] = statementRequest.contents[0].parts
    for (const rule of ['数量列', '仕入先', '欄名の印刷がない', '荷姿は出力しない', '品名マスタ候補', '青天のへきれき', '訂正後の数字', '角張った囲み', '和暦',
      '「担当者」と「様」の間', '名字だけを読む', '明細表の下、「消費税額等」', '直前の品名の共通部分']) assert.ok(prompt.text.includes(rule))
    assert.match(headerPrompt.text, /No\..*の下.*登録番号.*の上/)
    const recipientPart = statementRequest.contents[0].parts.findIndex(part => part.text?.includes('左上を拡大した担当者欄'))
    assert.ok(recipientPart >= 0)
    assert.equal(statementRequest.contents[0].parts[recipientPart + 1].inlineData.data, enqueue.image.recipientRegionBase64)
    const lowerPart = statementRequest.contents[0].parts.findIndex(part => part.text?.includes('明細表下半分と合計欄'))
    assert.ok(lowerPart >= 0)
    assert.equal(statementRequest.contents[0].parts[lowerPart + 1].inlineData.data, enqueue.image.lowerDetailRegionBase64)
    const schema = statementRequest.generationConfig.responseSchema
    assert.ok(schema.required.includes('document_recipient'))
    assert.ok(schema.required.includes('exemption_amounts'))
    assert.ok(schema.required.includes('invoice_number_status'))
    assert.ok(schema.properties.lines.items.required.includes('written_product_name'))
    assert.equal(Object.hasOwn(schema.properties.lines.items.properties, 'package_type'), false)
    assert.equal(schema.properties.lines.items.required.includes('package_type'), false)
    assert.equal((await invoke({ action: 'signed-url', jobId: id }, 'viewer')).status, 200)
    const failsWith = async (pattern, changeStored) => {
      const failedId = crypto.randomUUID()
      assert.equal((await invoke({ ...enqueue, jobId: failedId })).status, 200)
      const payloadPath = [...objects.keys()].find(key => key.startsWith(`purchase-statement-queue/${failedId}/`))
      changeStored?.(payloadPath)
      assert.equal((await invoke({}, 'reader', secret)).status, 200)
      await Promise.all(tasks.splice(0))
      const failed = (await db.query('select status,last_error from flexcon_purchase_statement_jobs where id=$1', [failedId])).rows[0]
      assert.equal(failed.status, 'failed')
      assert.match(failed.last_error, pattern)
      assert.doesNotMatch(failed.last_error, /private sentinel|test-secret/)
      const failureLog = logs.find(([event, record]) => event === 'Purchase statement job failed' && record.jobId === failedId)?.[1]
      assert.match(failureLog?.attemptId, /^[\da-f-]{36}$/)
      return logs.filter(([event, record]) => event === 'Gemini request failed' && record.jobId === failedId).map(([, record]) => {
        assert.equal(record.attemptId, failureLog.attemptId)
        assert.equal(record.provider, 'gemini')
        assert.ok(record.elapsedMs >= 0)
        return record
      })
    }
    for (const [failure,pattern] of [
      [503, /一時的に応答できません/], [429, /利用上限/], [403, /認証またはモデル設定/],
      [400, /解析要求を受け付け/], [402, /解析要求を受け付け/],
      ['network', /通信に失敗/], ['timeout', /時間内に完了/], ['no-lines', /明細を1行も/],
      ['invalid', /返された結果を処理できません/], ['empty', /読取結果が返りません/], ['blocked', /制限により結果/],
    ]) {
      providerFailure = failure
      const attempts = await failsWith(pattern)
      if (typeof failure === 'number') {
        assert.ok(attempts.every(attempt => attempt.httpStatus === failure))
        assert.deepEqual(attempts.filter(attempt => attempt.stage === 'statement').map(attempt => attempt.modelAttempt),
          [429, 503].includes(failure) ? [1, 2] : [1])
        assert.ok(attempts.some(attempt => attempt.stage === 'tax_treatment'))
        assert.ok(attempts.every(attempt => attempt.errorStatus === (failure === 402 ? 'RESOURCE_EXHAUSTED' : undefined)))
        assert.ok(attempts.every(attempt => attempt.errorReason === (failure === 429 ? 'RATE_LIMIT_EXCEEDED' : undefined)))
      }
    }
    assert.ok(logs.some(([event, record]) => event === 'Purchase statement job completed' && record.jobId === id))
    assert.doesNotMatch(JSON.stringify(logs), /private sentinel|test-secret|Bearer test|\/9j\/|青天のへきれき|"EDGE"/)
    providerFailure = undefined
    await failsWith(/保存画像が見つかりません/, key => objects.delete(key))
    await failsWith(/保存されたデータを開けません/, key => objects.set(key, 'invalid JSON; private sentinel'))
    failSave = true
    await failsWith(/確認待ちに保存できません/)
    assert.equal((await rpc('reviewer', 'flexcon_list_pending_purchase_statements', { p_worker_id: 'reviewer' })).length, 1)
    failSave = false
    await db.exec(`insert into public.workers(worker_id, worker_name) values ('duplicate-reviewer', 'Reviewer Another'), ('sample', '見本太郎'), ('kubo', '久保英雄'), ('kubota', '久保田智博'), ('disabled', '久保田一郎');
      insert into business_private.users(worker_id,enabled) values ('duplicate-reviewer',true),('sample',true),('kubo',true),('kubota',true),('disabled',false);
      insert into public.flexcon_purchase_statement_master_values(value_type,name,recipient_surname,active) values
        ('recipient','Reviewer Another','Reviewer',true),('recipient','見本太郎','見本',true),
        ('recipient','久保田智博','久保田',true),('recipient','久保田一郎','久保田',false);`)
    for (const surname of ['', '久保']) {
      documentRecipient = surname
      documentIssuer = '見本仕入先'
      const preferredId = crypto.randomUUID()
      assert.equal((await invoke({ ...enqueue, jobId: preferredId })).status, 200)
      assert.equal((await invoke({}, 'reader', secret)).status, 200)
      await Promise.all(tasks.splice(0))
      const preferred = (await rpc('reviewer', 'flexcon_list_pending_purchase_statements', { p_worker_id: 'reviewer' })).find(statement => statement.id === preferredId)
      assert.equal(preferred.recipient, 'Reader')
      assert.equal(preferred.warnings.some(warning => warning.includes('担当者の名字を担当者マスタで特定できません')), false)
    }
    await db.exec("update public.flexcon_purchase_statement_master_values set active=false where value_type='recipient' and name='Reader'")
    for (const [surname, expectedRecipient, wrongIssuer] of [
      ['', '', '見本宛先 株式会社'],
      ['未登録', '', 'T1234567890123'],
      ['Reviewer', '', 'Reviewer'],
      ['見本', '見本太郎', '１８１４０'],
      ['久保田', '久保田智博', '１８１４０'],
      ['久保', '', '１８１４０'],
    ]) {
      documentRecipient = surname
      documentIssuer = wrongIssuer
      const fallbackId = crypto.randomUUID()
      assert.equal((await invoke({ ...enqueue, jobId: fallbackId })).status, 200)
      assert.equal((await invoke({}, 'reader', secret)).status, 200)
      await Promise.all(tasks.splice(0))
      const fallback = (await rpc('reviewer', 'flexcon_list_pending_purchase_statements', { p_worker_id: 'reviewer' })).find(statement => statement.id === fallbackId)
      assert.equal(fallback.recipient, expectedRecipient)
      assert.equal(fallback.created_by_worker_id, 'reader')
      assert.equal(fallback.issuer, '')
      assert.ok(fallback.warnings.some(warning => warning.includes('No.と登録番号の間')))
      assert.equal(fallback.warnings.some(warning => warning.includes('担当者の名字を担当者マスタで特定できません')), ['', '未登録', 'Reviewer', '久保'].includes(surname))
      const readValue = surname ? `AI読取値：「${surname}」` : 'AI読取値：判読不能（空欄）'
      assert.equal(fallback.warnings.some(warning => warning.includes(readValue)), ['', '未登録', 'Reviewer', '久保'].includes(surname))
    }

    const manualId = crypto.randomUUID()
    const manualHeader = { ...validHeader('OLD-CLIENT'), storage_location_id: statementWarehouseId }
    const oldClientSubmission = { p_worker_id: 'reader', p_draft_id: manualId, p_source_type: 'manual', p_header: manualHeader, p_items: validItems(), p_warnings: [] }
    assert.equal(await rpc('reader', 'flexcon_submit_purchase_statement', oldClientSubmission), manualId)
    assert.equal(await rpc('reader', 'flexcon_submit_purchase_statement', oldClientSubmission), manualId)
    const oldClientDraft = (await db.query('select items,updated_at::text from public.flexcon_purchase_statement_drafts where id=$1', [manualId])).rows[0]
    assert.equal(Object.hasOwn(oldClientDraft.items[0], 'package_type'), false)
    const correctedItems = validItems().map(item => ({ ...item, product_name: '修正品名' }))
    await rpc('reader', 'flexcon_save_pending_purchase_statement', { p_worker_id: 'reader', p_draft_id: manualId, p_expected_updated_at: oldClientDraft.updated_at, p_header: manualHeader, p_items: correctedItems })
    const updatedDraft = (await db.query('select items,updated_at::text from public.flexcon_purchase_statement_drafts where id=$1', [manualId])).rows[0]
    assert.equal(Object.hasOwn(updatedDraft.items[0], 'package_type'), false)
    const confirmation = { p_worker_id: 'reviewer', p_draft_id: manualId, p_header: manualHeader, p_items: correctedItems, p_replace_statement_id: null, p_expected_updated_at: updatedDraft.updated_at }
    const statementId = await rpc('reviewer', 'flexcon_confirm_purchase_statement', confirmation)
    assert.equal(await rpc('reviewer', 'flexcon_confirm_purchase_statement', confirmation), statementId)
    assert.equal((await db.query('select package_type from public.flexcon_purchase_statement_items where statement_id=$1', [statementId])).rows[0].package_type, '')
    for (const [status, warning] of [['written', writtenUnreadable], ['uncertain', uncertainPresence]]) {
      documentInvoiceStatus = status
      const analysis = await engineExports.analyzePurchaseStatement(enqueue.image)
      assert.ok(analysis.statement.warnings.includes(warning))
      assert.equal(analysis.statement.invoice_number, '')
    }
    documentInvoiceStatus = 'written'
    for (const [number, warning] of [['T12O34', 'インボイス番号の数字が4桁です（13桁必要）。原本を確認してください。'], ['X1234567890123', invoiceFormatWarning]]) {
      documentInvoiceNumber = number
      const analysis = await engineExports.analyzePurchaseStatement(enqueue.image)
      assert.equal(analysis.statement.invoice_number, number)
      assert.ok(analysis.statement.warnings.includes(warning))
      const payload = queueExports.reviewPayload(analysis.statement)
      assert.equal(payload.header.invoice_number, number)
      assert.ok(payload.warnings.includes(warning))
    }
  } finally { await db.close() }
})
