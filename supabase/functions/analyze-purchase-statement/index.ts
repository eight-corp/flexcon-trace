import { invoicePresenceUncertain, invoiceWrittenUnreadable, statementReviewWarnings } from '../_shared/statement-review-warnings.ts'
import { applyPurchaseProductKeywords, type PurchaseProductKeyword } from '../_shared/purchase-product-keywords.ts'

const allowedOrigins = new Set([
  'https://eight-corp.github.io',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
])

function corsHeaders(request: Request) {
  const origin = request.headers.get('origin') ?? ''
  return {
    'Access-Control-Allow-Origin': allowedOrigins.has(origin) ? origin : 'https://eight-corp.github.io',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-business-session',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  }
}

function jsonResponse(request: Request, body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(request), 'Content-Type': 'application/json; charset=utf-8' },
  })
}

const retryableGeminiStatuses = new Set([429, 500, 502, 503, 504])

const statementFailureMessages = {
  missing_image: '画像データがありません。仕切書を撮影し直してください。',
  invalid_format: '対応していない画像形式です。画像を選び直すか撮影し直してください。',
  invalid_image: '画像データが壊れているか、JPEGとして開けません。撮影し直してください。',
  image_too_large: '画像データが大きすぎます。小さめの画像を選び直してください。',
  service_configuration: '仕切書の保存・解析サービスの設定に問題があります。管理者に連絡してください。',
  session_expired: 'ログイン情報を確認できません。再ログイン後にお試しください。',
  session_unavailable: 'ログイン状態の確認サービスに接続できませんでした。時間をおいて再試行してください。',
  access_denied: '仕切書を読み取る権限がありません。管理者に確認してください。',
  queue_update: '画像解析の受付を登録・更新できませんでした。「画像保存を再試行」でお試しください。',
  image_upload: '元画像を保存先に書き込めませんでした。「画像保存を再試行」でお試しください。',
  payload_upload: '解析用画像を保存先に書き込めませんでした。「画像保存を再試行」でお試しください。',
  image_open: '保存画像の表示リンクを取得できませんでした。時間をおいてお試しください。',
  stored_input_missing: '解析用の保存画像が見つかりません。元の仕切書を撮影し直してください。',
  stored_input_unavailable: '保存先から解析用画像を取得できませんでした。時間をおいて再試行してください。',
  stored_input_invalid: '解析用に保存されたデータを開けません。元の仕切書を撮影し直してください。',
  provider_configuration: 'AI画像読取りサービスの認証またはモデル設定に問題があります。管理者に連絡してください。',
  provider_timeout: 'AI画像読取りが時間内に完了しませんでした。時間をおいて再試行してください。',
  provider_rate_limit: 'AI画像読取りサービスの利用上限に達しました。時間をおいて再試行してください。',
  provider_unavailable: 'AI画像読取りサービスが一時的に応答できません。時間をおいて再試行してください。',
  provider_network: 'AI画像読取りサービスとの通信に失敗しました。時間をおいて再試行してください。',
  provider_rejected: 'AI画像読取りサービスが解析要求を受け付けませんでした。再試行しても直らない場合は管理者に連絡してください。',
  provider_blocked: 'AI画像読取りサービスの制限により結果が返されませんでした。原本を確認し、必要に応じて手入力してください。',
  no_result: 'AI画像読取りサービスから読取結果が返りませんでした。再試行し、改善しない場合は撮影し直してください。',
  invalid_result: 'AI画像読取りサービスから返された結果を処理できませんでした。再試行してください。',
  no_lines: '仕切書の明細を1行も読み取れませんでした。明細欄全体が写っているか確認し、撮影し直すか手入力してください。',
  result_save: '画像の解析後、読み取った結果を確認待ちに保存できませんでした。再試行してください。',
  unknown_failure: '失敗原因を特定できませんでした。再試行しても直らない場合は管理者に連絡してください。',
} as const

export class StatementReadError extends Error {
  constructor(readonly reason: keyof typeof statementFailureMessages) {
    super(statementFailureMessages[reason])
  }
}

type GeminiResponse = {
  error?: { status?: unknown; details?: Array<{ reason?: unknown }> }
  promptFeedback?: { blockReason?: string }
  candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ text?: string }> } }>
}

const geminiErrorStatuses = new Set<unknown>([
  'INVALID_ARGUMENT', 'FAILED_PRECONDITION', 'UNAUTHENTICATED', 'PERMISSION_DENIED',
  'NOT_FOUND', 'RESOURCE_EXHAUSTED', 'INTERNAL', 'UNAVAILABLE', 'DEADLINE_EXCEEDED',
])
const geminiErrorReasons = new Set<unknown>([
  'API_KEY_INVALID', 'API_KEY_EXPIRED', 'API_KEY_SERVICE_BLOCKED', 'SERVICE_DISABLED',
  'RATE_LIMIT_EXCEEDED', 'QUOTA_EXCEEDED', 'BILLING_DISABLED', 'BILLING_NOT_ENABLED',
])

export type AnalysisTrace = { attemptId: string; jobId?: string }
type GeminiAttempt = AnalysisTrace & { stage: 'statement' | 'tax_treatment'; model: string; modelAttempt: number }

async function requestGemini(attempt: GeminiAttempt, apiKey: string, timeoutMs: number, requestBody: object) {
  const started = Date.now()
  // Use operational metadata only. Upstream messages and request data can contain secrets or document text.
  const metadata = {
    attemptId: attempt.attemptId,
    jobId: attempt.jobId,
    provider: 'gemini',
    stage: attempt.stage,
    model: /^gemini-[a-z0-9][a-z0-9.-]{0,62}$/.test(attempt.model) && attempt.model === attempt.model.trim() ? attempt.model : 'unrecognized',
    modelAttempt: attempt.modelAttempt,
  }
  let response: Response
  try {
    response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(attempt.model)}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify(requestBody),
    })
  } catch (error) {
    const timedOut = error instanceof DOMException && ['TimeoutError', 'AbortError'].includes(error.name)
    const reason = timedOut ? 'provider_timeout' : 'provider_network'
    console.warn('Gemini request failed', { ...metadata, reason, elapsedMs: Date.now() - started })
    throw new StatementReadError(reason)
  }

  const data = await response.json().catch(() => null) as GeminiResponse | null
  if (!response.ok) {
    const errorStatus = data?.error?.status
    const details = data?.error?.details
    const errorReason = Array.isArray(details) ? details.find(detail => geminiErrorReasons.has(detail?.reason))?.reason : undefined
    console.warn('Gemini request failed', {
      ...metadata,
      httpStatus: response.status,
      errorStatus: geminiErrorStatuses.has(errorStatus) ? errorStatus : undefined,
      errorReason,
      elapsedMs: Date.now() - started,
    })
  } else if (attempt.stage === 'statement') {
    console.info('Gemini statement response received', { ...metadata, httpStatus: response.status, elapsedMs: Date.now() - started })
  }
  return { response, data }
}

async function classifyTaxTreatment(trace: AnalysisTrace, model: string, apiKey: string, mimeType: string, taxRegionBase64: string) {
  if (!taxRegionBase64) return ''
  const { response, data } = await requestGemini({ ...trace, stage: 'tax_treatment', model, modelAttempt: 1 }, apiKey, 15_000, {
    contents: [{ role: 'user', parts: [
      { text: `これは仕切書右上の金額列見出しを拡大・高コントラスト化した画像です。「金額（税抜・税込）」のうち、手書きの丸で囲まれた文字だけを判定してください。税込が囲まれていればinclusive、税抜が囲まれていればexclusive、判断不能なら空文字を返してください。印刷された括弧ではなく、文字に重なる手書きの楕円、途切れた楕円、下線につながる囲みを確認してください。金額計算から推測しないでください。` },
      { inlineData: { mimeType, data: taxRegionBase64 } },
    ] }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: { tax_treatment: { type: 'STRING' } },
        required: ['tax_treatment'],
      },
      thinkingConfig: { thinkingLevel: 'LOW' },
    },
  })
  if (!response.ok) return ''
  const text = data?.candidates?.[0]?.content?.parts?.find((part) => part.text)?.text
  if (!text) return ''
  const value = (JSON.parse(text) as { tax_treatment?: unknown }).tax_treatment
  return value === 'inclusive' || value === 'exclusive' ? value : ''
}

async function generateStatement(
  trace: AnalysisTrace,
  models: string[],
  apiKey: string,
  mimeType: string,
  imageBase64: string,
  headerRegionBase64: string,
  taxRegionBase64: string,
  paymentRegionBase64: string,
  detailRegionBase64: string,
  recipientRegionBase64: string,
  lowerDetailRegionBase64: string,
  productMasterNames: string[],
  originMasterNames: string[],
) {
  const otherProductNames = productMasterNames.filter(name => !garlicBase(name)).slice(0, 100)
  const productMasterPrompt = otherProductNames.length > 0
    ? `\n品名マスタ候補: ${otherProductNames.map((name) => JSON.stringify(name)).join('、')}\n画像の筆跡と一致する候補がある場合だけ、その候補の正式表記をproduct_nameへ使う。似た別銘柄へ置き換えず、一致しない場合は画像どおりに読む。にんにくの規格は候補に関係なく、各行の手書き文字をそのまま使う。`
    : ''
  const originMasterPrompt = originMasterNames.length > 0
    ? `\n産地マスタ候補: ${originMasterNames.map((name) => JSON.stringify(name)).join('、')}\n画像に一致する産地がある場合は正式表記をoriginへ使う。`
    : ''
  for (const [modelIndex, model] of models.entries()) {
    const thinkingLevel = model === 'gemini-3.1-flash-lite' ? 'MINIMAL' : 'LOW'
    let result: Awaited<ReturnType<typeof requestGemini>>
    try {
      result = await requestGemini({ ...trace, stage: 'statement', model, modelAttempt: modelIndex + 1 },
        apiKey, modelIndex === 0 ? 20_000 : 30_000, {
          contents: [{ role: 'user', parts: [
            { text: `${prompt}${productMasterPrompt}${originMasterPrompt}` },
            { text: '仕切書全体の画像:' },
            { inlineData: { mimeType, data: imageBase64 } },
            ...(headerRegionBase64 ? [
              { text: '右上を拡大した補助画像。No.（№）の下、「登録番号」の印刷文字とTで始まる番号の上にある、下線に沿った手書きの横一行が仕入先。欄名の印刷がなくても、その行の氏名・会社名だけを一文字ずつ確認する。登録番号の数字が近接・重複していても氏名に連結しない。登録番号の記載の有無と数字も、罫線に重なる筆跡を含めて最後の桁まで確認する。欄全体が写っていなければ全体画像や金額見出しの拡大画像を参照する:' },
              { inlineData: { mimeType, data: headerRegionBase64 } },
            ] : []),
            ...(taxRegionBase64 ? [
              { text: '同じ画像の右上側を拡大した補助画像。金額列見出しの「税抜・税込」の囲みは、この画像を優先して判定する:' },
              { inlineData: { mimeType, data: taxRegionBase64 } },
            ] : []),
            ...(paymentRegionBase64 ? [
              { text: '同じ画像の左下側を拡大した補助画像。「現金払い・振込払い」のどちらを囲む筆跡か、この画像を優先して見比べる。文字が見切れている場合は全体画像で補う:' },
              { inlineData: { mimeType, data: paymentRegionBase64 } },
            ] : []),
            ...(detailRegionBase64 ? [
              { text: '同じ画像の明細表を拡大した補助画像。品名、数量、単価、金額はこの画像を優先し、筆跡を一文字ずつ確認する:' },
              { inlineData: { mimeType, data: detailRegionBase64 } },
            ] : []),
            ...(lowerDetailRegionBase64 ? [
              { text: '同じ画像の明細表下半分と合計欄の補助画像。最終の明細行、特に「合計」の直上にある手書きの「免税」と右端の対応金額を確認する。明細表下の消費税額とは別である。免税行が写っていれば独立した明細とexemption_amountsの両方に記録し、金額を合計差から推測しない:' },
              { inlineData: { mimeType, data: lowerDetailRegionBase64 } },
            ] : []),
            ...(recipientRegionBase64 ? [
              { text: '同じ原画像の左上を拡大した担当者欄の補助画像。印刷された「担当者」の直後から「様」の直前まで、手書きの名字を最後の一文字まで確認する。文字数を仮定せず、途中で省略しない。欄が見切れていたら全体画像で補う:' },
              { inlineData: { mimeType, data: recipientRegionBase64 } },
            ] : []),
          ] }],
          generationConfig: {
            responseMimeType: 'application/json',
            responseSchema,
            thinkingConfig: { thinkingLevel },
          },
        })
    } catch (error) {
      if (models[modelIndex + 1] && error instanceof StatementReadError && error.reason === 'provider_timeout') continue
      throw error
    }
    const { response, data } = result
    if (response.ok) {
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new StatementReadError('invalid_result')
      return data
    }

    const retryable = retryableGeminiStatuses.has(response.status)
    if (!retryable) {
      const invalidKey = Array.isArray(data?.error?.details) && data.error.details.some(detail => detail?.reason === 'API_KEY_INVALID')
      throw new StatementReadError([401, 403, 404].includes(response.status) || invalidKey ? 'provider_configuration' : 'provider_rejected')
    }

    if (models[modelIndex + 1]) continue
    throw new StatementReadError(response.status === 429 ? 'provider_rate_limit' : 'provider_unavailable')
  }

  throw new StatementReadError('provider_unavailable')
}

type BusinessSession = {
  ok?: boolean
  workerId?: string
  permissions?: Record<string, string>
  error?: string
}

async function requireRiceShippingOperator(request: Request) {
  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const apiKey = request.headers.get('apikey')
  const authorization = request.headers.get('authorization')
  const businessSession = request.headers.get('x-business-session')
  if (!supabaseUrl) throw new StatementReadError('service_configuration')
  if (!apiKey || !authorization || !businessSession) throw new StatementReadError('session_expired')

  const response = await fetch(`${supabaseUrl}/rest/v1/rpc/business_session`, {
    method: 'POST',
    headers: {
      apikey: apiKey,
      authorization,
      'x-business-session': businessSession,
      'Content-Type': 'application/json',
    },
    body: '{}',
  }).catch(() => { throw new StatementReadError('session_unavailable') })
  const session = await response.json().catch(() => null) as BusinessSession | null
  if (!response.ok || !session) throw new StatementReadError('session_unavailable')
  const role = session.permissions?.purchase_statements
  if (session.ok === false || !session.workerId) throw new StatementReadError('session_expired')
  if (!['admin', 'operator'].includes(role ?? '')) throw new StatementReadError('access_denied')
}

const responseSchema = {
  type: 'OBJECT',
  properties: {
    statement_date: { type: 'STRING' },
    document_number: { type: 'STRING' },
    document_recipient: { type: 'STRING' },
    document_addressee: { type: 'STRING' },
    issuer: { type: 'STRING' },
    payment_method: { type: 'STRING' },
    tax_treatment: { type: 'STRING' },
    tax_rate: { type: 'NUMBER' },
    tax_amount: { type: 'NUMBER' },
    total_amount: { type: 'NUMBER' },
    invoice_number: { type: 'STRING' },
    invoice_number_status: { type: 'STRING' },
    exemption_amounts: { type: 'ARRAY', items: { type: 'NUMBER' } },
    lines: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          crop_year: { type: 'STRING' },
          origin: { type: 'STRING' },
          product_name: { type: 'STRING' },
          written_product_name: { type: 'STRING' },
          quantity: { type: 'NUMBER' },
          unit: { type: 'STRING' },
          unit_price: { type: 'NUMBER' },
          amount: { type: 'NUMBER' },
        },
        required: ['crop_year', 'origin', 'product_name', 'written_product_name', 'quantity', 'unit', 'unit_price', 'amount'],
      },
    },
    warnings: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['statement_date', 'document_number', 'document_recipient', 'document_addressee', 'issuer', 'payment_method', 'tax_treatment', 'tax_rate', 'tax_amount', 'total_amount', 'invoice_number', 'invoice_number_status', 'exemption_amounts', 'lines', 'warnings'],
}

function validateStatementIssuer(statement: Record<string, unknown>) {
  const compare = (value: unknown) => typeof value === 'string' ? value.normalize('NFKC').replace(/\s/g, '') : ''
  const issuer = compare(statement.issuer)
  const otherFields = [statement.document_addressee, statement.document_recipient, statement.document_number, statement.invoice_number]
  delete statement.document_addressee
  if (!issuer) return
  if (/^(?:No\.?|登録番号|T)?[\d-]+$/i.test(issuer) || otherFields.some(value => compare(value) === issuer)) {
    statement.issuer = ''
    const warnings = Array.isArray(statement.warnings) ? statement.warnings : []
    statement.warnings = [...warnings, '仕入先を特定できません。原本の右上、No.と登録番号の間の手書き行を確認してください。']
  }
}

function looksLikePackageDescription(value: string) {
  const compact = value.normalize('NFKC').replace(/\s/g, '')
  const packagePart = /^(?:\d+(?:\.\d+)?(?:kg|k|c|俵|袋|本|箱|ケース|フレコン|紙袋)|フレコン|紙袋)$/i
  return compact.replace(/([a-z])\.(?=\d)/gi, '$1,').split(/[×x+,、・]/i).every(part => packagePart.test(part))
}

function garlicBase(value: string) {
  return value.match(/^.*?(?:にんにく|ニンニク|大蒜)/)?.[0] ?? ''
}

function stripProductPackaging(value: string) {
  const name = value.replace(/[（(]([^()（）]+)[)）]/g, (match, description: string) =>
    looksLikePackageDescription(description) ? '' : match).trim()
  return looksLikePackageDescription(name) ? '' : name
}

function normalizeCropYear(value: unknown) {
  const text = String(value ?? '').normalize('NFKC').replace(/\s/g, '').replace(/年産$|年$|産$/, '')
  if (/^\d{4}$/.test(text)) {
    const year = Number(text)
    return year >= 1900 && year <= 2100 ? String(year) : ''
  }
  const match = text.match(/^(令和|平成|昭和|大正|明治|[RHSTM])(?<year>元|\d{1,2})$/i)
  if (!match?.groups) return ''
  const eraStart: Record<string, number> = { 令和: 2019, R: 2019, 平成: 1989, H: 1989, 昭和: 1926, S: 1926, 大正: 1912, T: 1912, 明治: 1868, M: 1868 }
  const eraYear = match.groups.year === '元' ? 1 : Number(match.groups.year)
  const year = eraStart[match[1].toUpperCase()] + eraYear - 1
  return eraYear > 0 && year >= 1900 && year <= 2100 ? String(year) : ''
}

function extractProductCropYear(value: string) {
  let year = ''
  const takeYear = (match: string) => {
    const parsedYear = normalizeCropYear(match)
    if (!parsedYear) return match
    if (!year) year = parsedYear
    return ''
  }
  // Strip explicit agricultural year labels from both the model's product name and its literal transcription.
  let name = value.replace(/(?:[0-9０-９]{4}|(?:令和|平成|昭和|大正|明治|[RrHhSsTtMmＲｒＨｈＳｓＴｔＭｍ])\s*(?:元|[0-9０-９]{1,2}))\s*(?:年\s*産?|産)/g, takeYear)
  // A leading four-digit year can also be written without 年, before the actual product name.
  if (!year) name = name.replace(/^\s*[0-9０-９]{4}(?=\s|[ぁ-んァ-ヶ一-龯])/, takeYear)
  return { year, name: year ? name.replace(/[（(]\s*[)）]/g, '').replace(/^[\s　・:：-]+|[\s　・:：-]+$/g, '') : value }
}

const dittoMark = /^(?:〃|同上|["“”″]+)\s*/

function resolveGarlicProduct(productName: string, writtenName: string, previousName: string) {
  const words = writtenName.split(/\s+/)
  while (words.length > 1 && looksLikePackageDescription(words[words.length - 1])) words.pop()
  writtenName = words.join(' ')
  const previousBase = garlicBase(previousName)
  const writtenBase = garlicBase(writtenName)
  const productBase = garlicBase(productName)
  if (writtenBase) return `${writtenBase.trim()}${writtenName.slice(writtenBase.length).replace(/\s+/g, '').normalize('NFKC')}`

  if (previousBase && dittoMark.test(writtenName)) {
    const grade = writtenName.replace(dittoMark, '').trim()
    return grade ? `${previousBase}${grade.replace(/\s+/g, '').normalize('NFKC')}` : previousName
  }

  // A short grade such as AL, B2L, CM or 加工 is the current row's specification.
  const standaloneGrade = /^(?:[A-Za-z0-9]+(?:根付(?:き)?)?|加工|バラ|ばら)$/
  if (previousBase && standaloneGrade.test(writtenName.normalize('NFKC'))
    && (!productName || productBase || standaloneGrade.test(productName.normalize('NFKC')))) {
    return `${previousBase}${writtenName.normalize('NFKC')}`
  }

  return productName
}

const prefectureOrigins = [
  '北海道', '青森', '岩手', '宮城', '秋田', '山形', '福島', '茨城', '栃木', '群馬', '埼玉', '千葉', '東京', '神奈川',
  '新潟', '富山', '石川', '福井', '山梨', '長野', '岐阜', '静岡', '愛知', '三重', '滋賀', '京都', '大阪', '兵庫',
  '奈良', '和歌山', '鳥取', '島根', '岡山', '広島', '山口', '徳島', '香川', '愛媛', '高知', '福岡', '佐賀', '長崎',
  '熊本', '大分', '宮崎', '鹿児島', '沖縄',
]

export function normalizeStatementLines(statement: Record<string, unknown>, originMasterNames: string[], preserveKeywordText = false) {
  if (!Array.isArray(statement.lines)) return statement
  const normalized: Array<Record<string, unknown>> = []
  const originCandidates = [...new Set([...originMasterNames, ...prefectureOrigins])].sort((left, right) => right.length - left.length)
  let previousProductName = ''
  let previousOrigin = ''
  let previousCropYear = ''

  for (const rawLine of statement.lines) {
    if (!rawLine || typeof rawLine !== 'object') continue
    const line = { ...(rawLine as Record<string, unknown>) }
    delete line.package_type
    const product = extractProductCropYear(stripProductPackaging(typeof line.product_name === 'string' ? line.product_name : ''))
    const writtenProduct = extractProductCropYear(stripProductPackaging(typeof line.written_product_name === 'string' ? line.written_product_name : ''))
    let rawProductName = product.name
    let writtenProductName = typeof line.written_product_name === 'string' ? writtenProduct.name : rawProductName
    delete line.written_product_name
    let rawOrigin = typeof line.origin === 'string' ? line.origin.trim() : ''
    const rawCropYear = writtenProduct.year || product.year || normalizeCropYear(line.crop_year)
    if (!rawOrigin && rawProductName) {
      const matchedOrigin = originCandidates.find((origin) => rawProductName.startsWith(origin) && rawProductName.slice(origin.length).replace(/^[\s　・:：-]+/, '').trim())
      if (matchedOrigin) {
        rawOrigin = matchedOrigin
        rawProductName = rawProductName.slice(matchedOrigin.length).replace(/^[\s　・:：-]+/, '').trim()
      }
    }
    if (rawOrigin && writtenProductName.startsWith(rawOrigin)) {
      writtenProductName = writtenProductName.slice(rawOrigin.length).replace(/^[\s　・:：-]+/, '').trim()
    }
    if (preserveKeywordText && writtenProductName) line.keyword_read_text = writtenProductName
    rawProductName = resolveGarlicProduct(rawProductName, writtenProductName, previousProductName)
    const isDitto = dittoMark.test(writtenProductName)
    line.origin = rawOrigin || (isDitto ? previousOrigin : '')
    line.crop_year = rawCropYear || previousCropYear
    const quantity = Number(line.quantity) || 0
    const unitPrice = Number(line.unit_price) || 0
    const amount = Number(line.amount) || 0
    const hasNumbers = quantity !== 0 || unitPrice !== 0 || amount !== 0
    const hasQuantityAndUnitPrice = quantity !== 0 && unitPrice !== 0

    if (rawProductName === '免税') {
      line.product_name = '免税'
      line.amount = amount === 0 ? 0 : -Math.abs(amount)
      normalized.push(line)
      continue
    }

    if (!hasNumbers) {
      if (rawProductName && rawProductName !== '免税') previousProductName = rawProductName
      if (rawOrigin) previousOrigin = rawOrigin
      if (/^\d{4}$/.test(rawCropYear)) previousCropYear = rawCropYear
      continue
    }

    if (hasQuantityAndUnitPrice && !rawProductName && previousProductName) {
      line.product_name = previousProductName
      line.origin = rawOrigin || previousOrigin
      line.crop_year = rawCropYear || previousCropYear
    } else {
      line.product_name = rawProductName
    }

    if (rawProductName && rawProductName !== '免税') previousProductName = rawProductName
    if (rawOrigin) previousOrigin = rawOrigin
    if (/^\d{4}$/.test(rawCropYear)) previousCropYear = rawCropYear
    normalized.push(line)
  }

  statement.lines = normalized
  return statement
}

export function reconcileExemptionRows(statement: Record<string, unknown>) {
  const evidence = Array.isArray(statement.exemption_amounts)
    ? statement.exemption_amounts.filter((amount): amount is number => typeof amount === 'number' && Number.isFinite(amount)).map(amount => Math.abs(amount))
    : []
  delete statement.exemption_amounts
  if (!Array.isArray(statement.lines) || evidence.length === 0) return
  const lines = statement.lines as Record<string, unknown>[]
  const remaining = lines.filter(line => line.product_name === '免税')
  const unmatched: number[] = []
  for (const amount of evidence) {
    const index = remaining.findIndex(line => Math.abs(Number(line.amount) || 0) === amount)
    if (index >= 0) remaining.splice(index, 1)
    else unmatched.push(amount)
  }
  for (const amount of unmatched) {
    const line = remaining.shift()
    if (!line) {
      // If the separate read identifies a negative amount that was assigned
      // a carried-over product name, correct that single matching row.
      const candidates = amount > 0 ? lines.filter(item => item.product_name !== '免税'
        && Number(item.amount) === -amount && !Number(item.quantity) && !Number(item.unit_price)) : []
      const exemption = { crop_year: '', origin: '', product_name: '免税', quantity: 0, unit: '', unit_price: 0, amount: -amount }
      if (candidates.length === 1) Object.assign(candidates[0], exemption)
      else lines.push(exemption)
    } else if (!Number(line.amount)) {
      line.amount = -amount
    } else if (amount > 0) {
      const warnings = Array.isArray(statement.warnings) ? statement.warnings : []
      statement.warnings = [...warnings, '免税金額の読取結果が不一致です。原本の免税行を確認してください。']
    }
  }
}

export function validateStatementTax(statement: Record<string, unknown>) {
  // Arithmetic is based on the final tax classification, not the AI's preliminary answer.
  const warnings = Array.isArray(statement.warnings) ? statement.warnings.filter((warning): warning is string => typeof warning === 'string') : []
  statement.warnings = warnings.flatMap(warning => {
    let removedTaxCalculation = false
    return warning.split(/(?<=。)/).filter(sentence => {
      const taxCalculation = /消費税(?:額)?|税額|税込合計金額/.test(sentence)
        && /計算|算出|一致|差額|差異|合いません|端数/.test(sentence)
        && !/判読|不鮮明|読み取れ|読めない|見えない|記載がない/.test(sentence)
      if (taxCalculation) {
        removedTaxCalculation = true
        return false
      }
      if (removedTaxCalculation && /^\s*記載値.*採用しました。?\s*$/.test(sentence)) return false
      removedTaxCalculation = false
      return true
    }).join('').trim() || []
  })

  const treatment = statement.tax_treatment
  if (treatment !== 'inclusive' && treatment !== 'exclusive') return
  if (!Array.isArray(statement.lines) || !statement.lines.length) return
  const lines = statement.lines as Record<string, unknown>[]
  if (lines.some(line => typeof line.amount !== 'number' || !Number.isFinite(line.amount) || line.amount === 0)) return
  const taxRate = statement.tax_rate
  const taxAmount = statement.tax_amount
  if (typeof taxAmount !== 'number' || !Number.isFinite(taxAmount) || taxAmount < 0) return
  const yen = (value: number) => `${value.toLocaleString('ja-JP')}円`
  const detailTotal = lines.reduce((sum, line) => sum + (line.product_name === '免税' ? -Math.abs(Number(line.amount)) : Number(line.amount)), 0)
  const newWarnings = statement.warnings as string[]

  // Exemption/adjustment rows require separate accounting treatment; do not assume the taxable base.
  if (typeof taxRate === 'number' && Number.isFinite(taxRate) && taxRate > 0 && detailTotal > 0
    && lines.every(line => line.product_name !== '免税' && Number(line.amount) > 0)) {
    const expected = detailTotal * taxRate / (treatment === 'inclusive' ? 100 + taxRate : 100)
    const minimum = Math.floor(expected)
    const maximum = Math.ceil(expected)
    if (taxAmount !== minimum && taxAmount !== maximum) {
      const expectedText = minimum === maximum ? yen(minimum) : `${yen(minimum)}〜${yen(maximum)}`
      newWarnings.push(`消費税額の読取値${yen(taxAmount)}が、${treatment === 'inclusive' ? '税込' : '税抜'}明細合計${yen(detailTotal)}・税率${taxRate}%の計算結果（${expectedText}）と一致しません。原本を確認してください。`)
    }
  }

  const totalAmount = statement.total_amount
  const expectedTotal = detailTotal + (treatment === 'exclusive' ? taxAmount : 0)
  if (typeof totalAmount === 'number' && Number.isFinite(totalAmount) && totalAmount > 0 && Math.abs(totalAmount - expectedTotal) >= 0.5) {
    newWarnings.push(`税込合計金額の読取値${yen(totalAmount)}が、税区分に基づく明細合計の計算結果（${yen(expectedTotal)}）と一致しません。原本を確認してください。`)
  }
}

const prompt = `
この画像は日本の仕切書です。画像に書かれている情報だけを読み取り、指定されたJSON形式で返してください。

位置を使う項目は、文字列だけでなく罫線で区切られた列と手書きの囲みを拡大して確認する。薄い、途切れている、下線とつながっている手書きの楕円も丸印として扱う。
補助画像は対象の印刷ラベルと欄の両方が見えるときに使い、切れている場合や欄外が写っている場合は全体画像上で該当欄を探す。
日付、番号、産年、数量、単価、金額などの数字に手書きの横線・二重線が重なって取り消されている場合、その数字は無視する。同じ欄の上・下・横に直し書きされた数字があれば、取り消されていない直近の訂正後の数字だけを採用する。訂正後の値が判別できなければ空欄扱いにしてwarningsに記載する。罫線、単なる下線、日付の区切り、負号は訂正線として扱わない。明細の訂正値はその行・列に対応するものだけを使う。

共通項目:
- statement_date: 仕入日は表の上、タイトルと右上のNo.の間に記入された「年・月・日」欄から読み、YYYY-MM-DD形式で返す。令和・平成などの和暦は対応する西暦へ正確に変換する。明細の品名欄の産年は仕入日に使わない。見えなければ空文字。
- document_number: 右上の「No.」「№」に続く仕切書番号。登録番号とは別の欄。見えなければ空文字。
- document_recipient: 全体画像の左上、宛先の会社名に続く印刷文字「担当者」と「様」の間に書かれた担当者の名字だけを読む。担当者欄の拡大画像が見える場合は優先し、「様」の直前まで一文字ずつ確認する。名字を一文字でも省略せず、文字数を仮定しない。名やフルネームは推測しない。「担当者」「様」と会社名は含めない。右上の仕入先名を補わない。名字の一部でも判読できなければ空文字にし、名字をwarningsに書かない。
- document_addressee: 仕入先との照合用に、全体画像の左上に印刷された宛先の会社名だけを返す。担当者名と右上の仕入先は含めない。確認できなければ空文字。
- issuer: 仕入先は右上の「No.」「№」などの伝票番号の下、「登録番号」の印刷文字とTで始まる番号の上にある、下線に沿った手書きの横一行。欄名の印刷がない用紙でも、この行の会社名または氏名だけを一文字ずつ確認する。左上の宛先や担当者、欄外の社名や印影、登録番号の文字や数字は含めない。氏名の一部しか判読できないときは似た名前で補わず、空文字にしてwarningsに仕入先の原本確認を記載する。
- payment_method: 仕切書の左下に印刷された「（現金払い・振込払い）」の二択を確認する。どちらの語の周りに手書きの筆跡が回り込んでいるか見比べる。丸の形は問わない。いびつな楕円、角張った囲み、途切れた線、文字に重なる線、下線から回り込む線でも、片方を囲んでいると判断できれば選択する。現金払いならcash、振込払いならtransfer。印刷の括弧、税抜・税込の印、囲みを伴わない単なる下線は対象外。両方・印なし・判別不能なら空文字にしてwarningsへ確認事項を追加する。
- tax_treatment: 明細表の最上段右端にある金額列の見出し「金額（税抜・税込）」だけを拡大して確認する。「税抜」「税込」の文字そのものを囲む手書きの楕円を探す。税込を囲んでいればinclusive（内税）、税抜を囲んでいればexclusive（外税）を返す。下部の「税込合計金額」という印刷文字は判定に使わない。括弧や印刷文字を丸印と誤認せず、金額計算から推測しない。両方・丸なし・判別不能なら空文字にしてwarningsへ確認事項を追加する。
- tax_rate: 明細表の下にある「税率」欄の記入値をパーセントの数値で返す（10%なら10）。見えなければ0。
- tax_amount: 明細表の下、「消費税額等」の右に記入された税額を数値で返す。税込合計金額の欄や計算による推定値は使わない。見えなければ0。
- total_amount: 明細表の下、右側の「税込合計金額」欄に記入された最終金額を返す。直上の「合計」行や消費税額等の欄とは別に読む。見えなければ0。
- invoice_number: 右上の仕入先名の下、「登録番号」欄に実際に記入されている文字・数字を、その順序のまま読み取る。Tから始まらない、13桁に足りない、余分な文字がある場合も、読めた文字列をそのまま返す。形式を整えるために文字や数字を補ったり、読めた情報を空文字にしたりしない。右上のNo.は使わない。筆跡が罫線や金額列の見出しに重なる場合も確認する。欄が明らかに空欄、または一文字も判読できない場合だけ空文字とする。桁数と形式の不正はシステムで確認する。
- invoice_number_status: 登録番号欄に文字や数字の筆跡が実際にあれば、番号を判読できない場合もwrittenを返す。欄全体が見えており明らかに空欄の場合だけblank。欄が切れている、光や画質の影響で記載の有無を確認できない場合はuncertain。番号を読み取れないことを、記載がないことと同一視しない。

明細項目:
- 基本は、印刷された表の1行を1明細として上から順番に返す。
- 数量・単価・金額がすべて空欄の行は、独立した明細としてlinesへ入れない。その行の品名、産地、産年は次の数値入り行へ引き継ぐための情報として使う。荷姿だけの補足行は読み飛ばす。ただし「免税」と明記された行は金額が判読できなくても独立した明細として返す。
- 数量列と単価列の両方に値がある行は必ず独立した明細にする。その行の品名欄が「18俵×2フレコン＋203kg」や「（1c.16k）」のような荷姿だけの場合は、直近の上の明細にある産年、産地、品名をそれぞれcrop_year、origin、product_nameへ引き継ぐ。
- 荷姿は出力しない。品名に併記された「（13c）」「（1c.16k）」などの容器・内訳表記も品名から除く。AB2LやCMなどの等級・サイズは品名の一部として残す。
- crop_year: その明細に明記された産年を西暦4桁で返す。和暦は西暦へ変換する。品名欄の「2026年」「2026年産」「令和8年産」などは産年の欄だけに使い、product_nameとwritten_product_nameから必ず除く。例えば「2026年にんにくA2L」はcrop_yearを2026、品名を「にんにくA2L」とする。省略されている行は推測せず空文字。
- origin: 品名欄に書かれた都道府県名や地域名などの産地だけを返す（例: 「青森 青天のへきれき」なら「青森」）。記載がなければ空文字。産地をproduct_nameへ含めない。
- written_product_name: 各行の品名欄に実際に書かれた商品名と規格を、文字ごとにそのまま転記する。産年、産地、容器数・荷姿・内訳は除き、同上記号（〃、手書きの二本線、同上）は「〃」として残す。例: 「2026年にんにく A2L」は「にんにくA2L」、「〃 AL 10c 9k」は「〃 AL」、「〃 加工」は「〃 加工」。直前の行から展開した品名やマスタ候補による置換はこの項目に入れない。規格の文字が不鮮明なら該当する行をwarningsに記載する。
- product_name: 産地を除いた品名だけを返す（例: 「青森 青天のへきれき」なら「青天のへきれき」）。産年と荷姿も除く。手書きの一文字ずつを確認し、特に米の銘柄を字形が似た別銘柄へ勝手に置き換えない。「青天のへきれき」は一つの正式な銘柄名であり、「萩のきらめき」と読み替えない。品名マスタ候補が提示され、画像の筆跡と一致する候補がある場合はその正式表記を使う。
- にんにくの品名欄で「〃」や手書きの二本線に規格が続く場合、その記号は産年・産地・「にんにく」までの共通部分を表す。現在の行の規格は必ずその行から一文字ずつ読み、前の行の規格を繰り返さない。規格は英数字の組合せや「加工」などで、マスタに存在しない規格もそのまま品名に付ける。例えば最初の行が「2026年にんにく A2L」、続く行が「〃 AL」「〃 B2L」「〃 BL」「〃 C2L」「〃 CL」「〃 CM」「〃 加工」なら、産年は全行2026、品名は順に「にんにくA2L」「にんにくAL」「にんにくB2L」「にんにくBL」「にんにくC2L」「にんにくCL」「にんにくCM」「にんにく加工」とする。A・AB・B・C、2L・L・Mの違いを確認し、既存の規格に置き換えない。規格だけが書かれた行も同じにんにくの明細として扱う。産地の記載がなければ仕入先住所などから推測しない。
- その他の品名欄でも同上記号に現在の行固有の等級・サイズが続く場合は、直前の品名の共通部分を引き継いでその行固有の値を使う。
- 品名が「免税」の行は商品名ではなく、インボイス登録番号のない仕入元に対する金額を表す明細である。「免税」をproduct_nameへそのまま入れ、対応する金額の絶対値に必ずマイナス符号を付けてamountへ返し、他の商品明細へ合算しない。画像上ですでにマイナスならそのまま負数にする。数量が記載されていなければquantityは0とし、架空の数量を補わない。
- exemption_amounts: 明細表の最終行まで再確認し、画像に実際に「免税」と書かれた行の右端の金額を、行の順に配列へ入れる。特に合計欄の直上を見落とさない。金額が判読できない免税行は0を入れる。免税行がなければ空配列。登録番号がないことや合計との金額差だけで免税行を推測しない。同じ免税行はlinesにも必ず含める。
- この仕切書ではインボイス番号が未記載の場合、免税額の明細が必須である。番号が空欄なら必ず明細の下部と合計欄の直上を再確認し、実際に記載された免税額を漏らさず読む。金額が見つからない、または判読できない場合は確認事項とし、差額から金額を補わない。インボイス番号の数字13桁が記載されているのに免税行も見える場合は、両方の読取内容を保持して確認事項にする。
- quantity: 印刷されたタイトル行「数量」の真下にある数量列の同じ行のセルだけから数値を返す。品名列や荷姿の括弧内にある「18俵×4フレコン」「50kg×6本」などの数値は、絶対にquantityへ使わない。数量列が空欄なら0。
- unit: 数量列の同じセルに数量と一緒に書かれた単位だけを返す（例: 本、袋、俵、kg）。品名列や括弧内の単位を使わない。見えなければ空文字。
- unit_price: 「単価」見出し直下の同じ行の数値を返す。見えなければ0。
- amount: 右端「金額」見出し直下の同じ行に記入された金額を返す。表下の合計や数量×単価から補った値は使わない。見えなければ0。

明細ごとに数量×単価と金額を照合する。消費税額・税込合計金額は画像の記載値をそのまま返し、税額や合計の計算・不一致の判定はシステムで実施するためwarningsに記載しない。明細ごとの不一致、読めない必要項目、確信の低い箇所だけをwarningsへ日本語で記載する。免税の通常処理や数量・単価の空欄、荷姿のみの記載や上の行からの引き継ぎ、登録番号が未記載であることは確認事項にしない。免税金額が不明、必要な品名・数量・単価・金額が判読できない、または計算上の不整合がある場合のみ、該当する箇所を具体的に記載する。
`

export type AnalysisInput = { imageBase64?: string; headerRegionBase64?: string; taxRegionBase64?: string; paymentRegionBase64?: string; detailRegionBase64?: string; recipientRegionBase64?: string; lowerDetailRegionBase64?: string; productMasterNames?: unknown; originMasterNames?: unknown; mimeType?: string }

export async function analyzePurchaseStatement(body: AnalysisInput, trace: AnalysisTrace = { attemptId: crypto.randomUUID() }, purchaseKeywords: PurchaseProductKeyword[] = []) {
    validateAnalysisInput(body)
    const geminiApiKey = Deno.env.get('GEMINI_API_KEY')
    if (!geminiApiKey) throw new StatementReadError('provider_configuration')
    const imageBase64 = body.imageBase64 ?? ''
    const headerRegionBase64 = body.headerRegionBase64 ?? ''
    const taxRegionBase64 = body.taxRegionBase64 ?? ''
    const paymentRegionBase64 = body.paymentRegionBase64 ?? ''
    const detailRegionBase64 = body.detailRegionBase64 ?? ''
    const recipientRegionBase64 = body.recipientRegionBase64 ?? ''
    const lowerDetailRegionBase64 = body.lowerDetailRegionBase64 ?? ''
    const names = (value: unknown) => Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string').map(name => name.trim()).filter(Boolean) : []
    const productMasterNames = [...new Set([...names(body.productMasterNames), ...purchaseKeywords.map(rule => rule.name)])]
    const productReadCandidates = [...new Set([...purchaseKeywords.flatMap(rule => rule.keywords), ...productMasterNames])]
    const originMasterNames = names(body.originMasterNames).slice(0, 100)
    const mimeType = body.mimeType!
    const primaryModel = Deno.env.get('GEMINI_MODEL') || 'gemini-3.1-flash-lite'
    const fallbackModel = Deno.env.get('GEMINI_FALLBACK_MODEL') || 'gemini-3.7-flash'
    const models = [...new Set([primaryModel, fallbackModel].filter(Boolean))]
    const [statementResult, taxResult] = await Promise.allSettled([
      generateStatement(trace, models, geminiApiKey, mimeType, imageBase64, headerRegionBase64, taxRegionBase64, paymentRegionBase64, detailRegionBase64, recipientRegionBase64, lowerDetailRegionBase64, productReadCandidates, originMasterNames),
      classifyTaxTreatment(trace, models.at(-1) ?? models[0], geminiApiKey, mimeType, taxRegionBase64),
    ])
    if (statementResult.status === 'rejected') throw statementResult.reason
    const result = statementResult.value
    if (result.candidates !== undefined && !Array.isArray(result.candidates)) throw new StatementReadError('invalid_result')
    const candidate = result.candidates?.[0]
    if ((result.promptFeedback?.blockReason && result.promptFeedback.blockReason !== 'BLOCK_REASON_UNSPECIFIED')
      || ['SAFETY', 'IMAGE_SAFETY', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'RECITATION', 'SPII'].includes(candidate?.finishReason ?? '')) {
      throw new StatementReadError('provider_blocked')
    }
    if (candidate?.finishReason === 'MAX_TOKENS') throw new StatementReadError('invalid_result')
    const parts = candidate?.content?.parts
    if (parts !== undefined && !Array.isArray(parts)) throw new StatementReadError('invalid_result')
    const responseText = parts?.find((part) => typeof part?.text === 'string' && part.text.trim())?.text
    if (!responseText) throw new StatementReadError('no_result')
    let statement: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(responseText)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new StatementReadError('invalid_result')
      statement = normalizeStatementLines(parsed as Record<string, unknown>, originMasterNames, purchaseKeywords.length > 0)
      reconcileExemptionRows(statement)
    } catch { throw new StatementReadError('invalid_result') }
    if (!Array.isArray(statement.lines)) throw new StatementReadError('invalid_result')
    if (statement.lines.length === 0) throw new StatementReadError('no_lines')
    applyPurchaseProductKeywords(statement, purchaseKeywords)
    delete statement.recipient
    validateStatementIssuer(statement)
    const taxTreatment = taxResult.status === 'fulfilled' ? taxResult.value : ''
    if (taxTreatment) {
      const originalTaxTreatment = statement.tax_treatment
      statement.tax_treatment = taxTreatment
      if (originalTaxTreatment && originalTaxTreatment !== taxTreatment && Array.isArray(statement.warnings)) {
        statement.warnings.push('消費税区分は拡大画像の専用判定を優先しました。丸印を確認してください。')
      }
    }
    validateStatementTax(statement)
    const invoiceDigits = typeof statement.invoice_number === 'string' ? statement.invoice_number.normalize('NFKC').replace(/\D/g, '').length : 0
    const invoiceWarning = statement.invoice_number_status === 'written' && invoiceDigits < 13 ? invoiceWrittenUnreadable
      : statement.invoice_number_status === 'uncertain' && invoiceDigits === 0 ? invoicePresenceUncertain : ''
    if (invoiceWarning) statement.warnings = [...(Array.isArray(statement.warnings) ? statement.warnings : []), invoiceWarning]
    delete statement.invoice_number_status
    statement.warnings = statementReviewWarnings({
      warnings: statement.warnings, invoiceNumber: statement.invoice_number, lines: statement.lines as Record<string, unknown>[],
      productMasterNames: Array.isArray(body.productMasterNames) ? productMasterNames : undefined,
      taxTreatment: statement.tax_treatment, taxAmount: statement.tax_amount, totalAmount: statement.total_amount,
    })
    return { statement, provider: 'gemini', model: models[0] }
}

export function validateAnalysisInput(body: AnalysisInput) {
  if (!body || typeof body !== 'object' || !body.imageBase64) throw new StatementReadError('missing_image')
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(body.mimeType ?? '')) throw new StatementReadError('invalid_format')
  for (const [key, maximum] of Object.entries({ imageBase64: 12_000_000, headerRegionBase64: 4_000_000, taxRegionBase64: 4_000_000, paymentRegionBase64: 4_000_000, detailRegionBase64: 6_000_000, recipientRegionBase64: 4_000_000, lowerDetailRegionBase64: 4_000_000 })) {
    const value = body[key as keyof AnalysisInput] ?? ''
    if (typeof value !== 'string') throw new StatementReadError('invalid_image')
    if (value.length > maximum) throw new StatementReadError('image_too_large')
  }
}

if (import.meta.main) Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(request) })
  if (request.method !== 'POST') return jsonResponse(request, { error: 'POSTで送信してください。' }, 405)

  try {
    await requireRiceShippingOperator(request)
    return jsonResponse(request, await analyzePurchaseStatement(await request.json()))
  } catch (error) {
    const failure = error instanceof StatementReadError ? error : new StatementReadError('unknown_failure')
    const status = ['provider_rate_limit', 'provider_unavailable', 'provider_timeout', 'provider_network'].includes(failure.reason) ? 503 : 400
    return jsonResponse(request, { error: failure.message, reason: failure.reason }, status)
  }
})
