type ReviewLine = {
  product_name?: unknown
  quantity?: unknown
  unit_price?: unknown
  amount?: unknown
}

type ReviewInformation = {
  warnings?: unknown
  productMasterNames?: string[]
  invoiceNumber?: unknown
  lines: ReviewLine[]
  taxTreatment?: unknown
  taxAmount?: unknown
  totalAmount?: unknown
}

function numeric(value: unknown): number | null {
  if (value == null || (typeof value === 'string' && !value.trim())) return null
  const result = Number(value)
  return Number.isFinite(result) ? result : null
}

const exempt = (line: ReviewLine) => String(line.product_name ?? '').trim() === '免税'
const uncertainty = /不明|不鮮明|曖昧|判読(?:できない|不能|困難)|読み取れ(?:ない|ません)|読取り(?:不能|困難)|確認でき(?:ない|ません)|判別(?:できない|不能)/
const mismatch = /不一致|不整合|一致しない|一致しません|合いません|差額|差異/
const yen = (value: number) => `${value.toLocaleString('ja-JP', { maximumFractionDigits: 2 })}円`
export const invoiceWrittenUnreadable = '登録番号欄に記載がありますが、数字を完全に読み取れません。原本を確認してください。'
export const invoicePresenceUncertain = '登録番号欄への記載の有無を判別できません。原本を確認してください。'
const invoiceReadIssue = (warnings: unknown) => Array.isArray(warnings)
  ? warnings.find(warning => warning === invoiceWrittenUnreadable || warning === invoicePresenceUncertain) as string | undefined
  : undefined

function normalizedInvoiceNumber(value: unknown) {
  const text = typeof value === 'string' ? value.normalize('NFKC').trim() : ''
  return /^(?:なし|無し|未登録|未記載|空欄|[-ー―]+)$/.test(text) ? '' : text
}

export function statementInvoiceExemptionErrors(invoiceNumber: unknown, lines: ReviewLine[], warnings?: unknown): string[] {
  const invoice = normalizedInvoiceNumber(invoiceNumber)
  const invoiceDigits = invoice.replace(/\D/g, '').length
  const exemptionRows = lines.filter(exempt)
  if (invoice) {
    if (invoiceDigits !== 13) return [`インボイス番号の数字が${invoiceDigits}桁です（13桁必要）。原本を確認してください。`]
    if (!/^T\d{13}$/i.test(invoice)) return ['インボイス番号がTと13桁の数字の形式になっていません。原本を確認してください。']
    return exemptionRows.length > 0 ? ['インボイス番号がある仕切書に免税明細が含まれています。原本を確認してください。'] : []
  }
  if (exemptionRows.length === 0) return [invoiceReadIssue(warnings) ?? 'インボイス番号が空欄の仕切書は免税額の入力が必須です。原本の免税行を確認してください。']
  return lines.flatMap((line, index) => exempt(line) && (numeric(line.amount) ?? 0) >= 0
    ? [`${index + 1}行目の免税額をマイナス金額で入力してください。`] : [])
}

export function statementReviewWarnings(info: ReviewInformation): string[] {
  const raw = Array.isArray(info.warnings) ? info.warnings.filter((warning): warning is string => typeof warning === 'string') : []
  const compareProduct = (name: string) => name.normalize('NFKC').replace(/\s+/g, '')
  const masterNames = info.productMasterNames === undefined ? undefined : new Set(info.productMasterNames.map(compareProduct))
  const invoice = normalizedInvoiceNumber(info.invoiceNumber)
  const invoiceDigits = invoice.replace(/\D/g, '').length
  const exemptionRows = info.lines.filter(exempt)
  const exemptionMentioned = raw.some(warning => /免税/.test(warning)
    && /処理しました|読み取りました|読み取った|負数として|マイナスに(?:処理|変換)|控除しました|減額しました|免税の読取情報|免税(?:の記載|行|明細)が(?:ある|あります|あった)/.test(warning))
  const possibleMissingProduct = info.lines.some(line => !String(line.product_name ?? '').trim())
  const total = numeric(info.totalAmount)
  const tax = info.taxTreatment === 'exclusive' ? numeric(info.taxAmount) : 0
  const recordedTotal = info.lines.reduce((sum, line) => sum + (exempt(line) ? -Math.abs(numeric(line.amount) ?? 0) : (numeric(line.amount) ?? 0)), 0)
  const totalsMatch = total != null && tax != null && info.lines.length > 0
    && (info.taxTreatment === 'exclusive' || info.taxTreatment === 'inclusive')
    && info.lines.every(line => numeric(line.amount) != null)
    && Math.abs(recordedTotal + tax - total) < 0.5
  const warnings: string[] = []

  for (const warning of raw) {
    if (warning === invoiceWrittenUnreadable || warning === invoicePresenceUncertain) {
      if (invoiceDigits !== 13) warnings.push(warning)
      continue
    }
    const retained: string[] = []
    let suppressed = false
    for (const sentence of warning.split(/(?<=[。！？])|\r?\n/).map(part => part.trim()).filter(Boolean)) {
      if (masterNames && /^\d+行目の品名「.*」は品名マスタに登録されていません。$/.test(sentence)) continue
      const invoiceNotice = /インボイス|登録番号/.test(sentence) && !/No\.|№|手書き行|の間|担当者|仕入先(?:名|を|が)|支払方法|税込合計|明細金額/.test(sentence)
      const packageNotice = /荷姿|容器|梱包|括弧内|内訳表記/.test(sentence)
      const exemptionNotice = /免税/.test(sentence)
      const calculatedNotice = /数量\s*[×xX*]\s*単価/.test(sentence) && mismatch.test(sentence) && !uncertainty.test(sentence)
      let omit = calculatedNotice || (totalsMatch && /税込合計金額/.test(sentence) && mismatch.test(sentence) && !uncertainty.test(sentence))
      if (invoiceNotice) {
        // A blank registration number is allowed. A recorded incomplete number
        // is checked below from the actual digits instead of from the AI's guess.
        const uncertainDigits = /不鮮明|曖昧|(?:一部|数字|桁).*(?:判読|読み取れない|不明)/.test(sentence)
        omit = !invoice || invoiceDigits !== 13 || !uncertainDigits
      } else if (packageNotice) {
        // Packaging itself is intentionally not captured.
        const fieldUnclear = /数量列|単価列|金額列/.test(sentence) && uncertainty.test(sentence)
        const productUnclear = possibleMissingProduct && /品名/.test(sentence) && uncertainty.test(sentence)
        omit = !fieldUnclear && !productUnclear
      } else if (exemptionNotice) {
        const exemptionAmountUnclear = /金額|免税額|amount|符号|負号/.test(sentence) && (uncertainty.test(sentence) || mismatch.test(sentence))
        const exemptionRowUnclear = /免税行|免税明細|免税処理/.test(sentence) && uncertainty.test(sentence)
          && !/数量|単価|登録番号|インボイス/.test(sentence)
        omit = !exemptionAmountUnclear && !exemptionRowUnclear
      }
      if (suppressed && /^(?:原本|原画像|画像|記載内容)を確認してください[。！？]?$/.test(sentence)) omit = true
      if (!omit) retained.push(sentence)
      suppressed = omit
    }
    if (retained.length) warnings.push(retained.join(''))
  }

  const invoiceErrors = statementInvoiceExemptionErrors(info.invoiceNumber, info.lines, raw)

  for (const [index, line] of info.lines.entries()) {
    const product = String(line.product_name ?? '').trim()
    if (masterNames && /にんにく|ニンニク|大蒜/.test(product) && !masterNames.has(compareProduct(product))) {
      warnings.push(`${index + 1}行目の品名「${product}」は品名マスタに登録されていません。`)
    }
    const amount = numeric(line.amount)
    if (exempt(line)) continue
    if (amount != null && amount < 0) {
      warnings.push(`${index + 1}行目に負の金額があるため、品名と金額を原本で確認してください。`)
      continue
    }
    const quantity = numeric(line.quantity)
    const unitPrice = numeric(line.unit_price)
    if (quantity != null && quantity > 0 && unitPrice != null && unitPrice > 0) {
      const expected = Math.round((quantity * unitPrice + Number.EPSILON) * 100) / 100
      if (amount == null || Math.abs(amount - expected) >= 0.005) {
        warnings.push(`${index + 1}行目の金額が数量×単価（${yen(expected)}）と一致しません。原本を確認してください。`)
      }
    }
  }

  // A claimed exemption without a corresponding line is a contradiction when
  // there is an unresolved total, not evidence of its actual amount.
  if (exemptionMentioned && exemptionRows.length === 0) {
    if (total == null || tax == null || Math.abs(recordedTotal + tax - total) >= 0.5) {
      if (!invoice) {
        if (!invoiceReadIssue(raw)) invoiceErrors[0] = '免税の読取情報がありますが免税明細がありません。登録番号が空欄のため、免税額を原本で確認してください。'
      } else warnings.push('免税の読取情報がありますが免税明細がありません。原本の免税行と税込合計金額を確認してください。')
    }
  }
  return [...new Set([...warnings, ...invoiceErrors])]
}
