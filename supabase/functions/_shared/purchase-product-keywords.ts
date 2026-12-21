export type PurchaseProductKeyword = { name: string; keywords: string[] }

const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, '')

function keywordMatches(text: string, keyword: string) {
  if (!keyword) return false
  let position = text.indexOf(keyword)
  while (position >= 0) {
    const before = text[position - 1] ?? ''
    const after = text[position + keyword.length] ?? ''
    if ((!/^[a-z0-9]/.test(keyword) || !/[a-z0-9]/.test(before)) &&
        (!/[a-z0-9]$/.test(keyword) || !/[a-z0-9]/.test(after))) return true
    position = text.indexOf(keyword, position + 1)
  }
  return false
}

export function applyPurchaseProductKeywords(statement: Record<string, unknown>, rules: PurchaseProductKeyword[]) {
  if (!Array.isArray(statement.lines) || !rules.length) return
  const warnings = Array.isArray(statement.warnings) ? statement.warnings : []
  statement.lines.forEach((line: Record<string, unknown>, index: number) => {
    const written = typeof line.keyword_read_text === 'string' ? normalize(line.keyword_read_text) : ''
    delete line.keyword_read_text
    if (typeof line.product_name !== 'string' || line.product_name === '免税') return
    const text = normalize(line.product_name)
    const matchedRules = (value: string) => rules.flatMap(rule => {
      const candidates = [rule.name, ...rule.keywords].map(normalize)
      const scores = candidates.filter(keyword => keywordMatches(value, keyword)).map(keyword => keyword === value ? Number.MAX_SAFE_INTEGER : keyword.length)
      return scores.length ? [{ name: rule.name, score: Math.max(...scores) }] : []
    })
    const writtenMatches = written ? matchedRules(written) : []
    const matches = writtenMatches.length ? writtenMatches : matchedRules(text)
    if (!matches.length) return
    const bestScore = Math.max(...matches.map(match => match.score))
    const names = [...new Set(matches.filter(match => match.score === bestScore).map(match => match.name))]
    if (names.length === 1) line.product_name = names[0]
    else warnings.push(`${index + 1}行目の仕切書キーワード「${line.product_name}」に複数の仕入商品が該当します。品名を確認してください。`)
  })
  statement.warnings = warnings
}
