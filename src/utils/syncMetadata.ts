export type SyncPlatform = 'github' | 'gitlab'
export type SyncEntityType = 'issue' | 'pr' | 'comment'

export interface SyncMeta {
  platform: SyncPlatform
  type: SyncEntityType
  id: number
}

const MASK_CHAR = '\u0000'

const SYNC_META_LINE_GLOBAL_REGEX =
  /^[ \t]*<!--[ \t]*gitsync:meta[ \t]+platform=(github|gitlab)[ \t]+type=(issue|pr|comment)[ \t]+id=(\d+)[ \t]*-->[ \t]*\r?$/gm

const FOOTER_OPEN_LINE_GLOBAL_REGEX =
  /^[ \t]*<!--[ \t]*gitsync:footer[ \t]*-->[ \t]*\r?$/gm

const FOOTER_CLOSE_END_REGEX =
  /^[ \t]*<!--[ \t]*\/gitsync:footer[ \t]*-->[ \t]*\r?(?:(?:\r\n|[\r\n\u2028\u2029])[ \t]*)*$/m

interface OpenFence {
  char: '`' | '~'
  length: number
  quoteDepth: number
  containerIndent: number
}

interface MarkdownScanResult {
  masked: string
  unclosedRootFence: OpenFence | null
}

function isLineTerminator(ch: string | undefined): boolean {
  return ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029'
}

function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/[\r\u2028\u2029]/g, '\n')
}

function advanceCol(col: number, ch: string): number {
  return ch === '\t' ? col + (4 - (col % 4)) : col + 1
}

function measureLeadingIndent(line: string): {
  indentCols: number
  firstNonWs: number
} {
  let col = 0
  let idx = 0
  while (idx < line.length && (line[idx] === ' ' || line[idx] === '\t')) {
    col = advanceCol(col, line[idx]!)
    idx++
  }
  return { indentCols: col, firstNonWs: idx }
}

/**
 * Strips up to `targetCols` of leading visual indentation from `line`,
 * returning the remaining slice and leftover column offset (for tabs straddling `targetCols`).
 */
function stripVisualColumns(
  line: string,
  targetCols: number,
): { rest: string; extraCols: number } {
  if (targetCols <= 0) {
    return { rest: line, extraCols: 0 }
  }
  let col = 0
  let idx = 0
  while (idx < line.length && col < targetCols) {
    const ch = line[idx]!
    if (ch !== ' ' && ch !== '\t') break
    col = advanceCol(col, ch)
    idx++
  }
  return { rest: line.slice(idx), extraCols: Math.max(0, col - targetCols) }
}

function parseListMarker(
  line: string,
  firstNonWs: number,
  indentCols: number,
): number | null {
  const rest = line.slice(firstNonWs)
  const match = rest.match(/^([-+*]|\d{1,9}[.)])([ \t]+|$)/)
  if (!match) return null
  let col = indentCols + match[1]!.length
  const ws = match[2]!
  if (ws.length === 0) {
    return col + 1
  }
  for (let i = 0; i < ws.length; i++) {
    col = advanceCol(col, ws[i]!)
  }
  return col
}

/**
 * Single-pass CommonMark-aware block code scanner (fenced blocks with optional
 * blockquote/list-stack containers, tab-expanded visual columns, indented code
 * blocks) + paragraph-bounded inline backtick masker.
 * Preserves exact UTF-16 length and all ECMAScript line terminators.
 */
function scanMarkdownCode(text: string): MarkdownScanResult {
  if (!text) {
    return { masked: '', unclosedRootFence: null }
  }

  const chars = text.split('')
  const maskRange = (start: number, end: number) => {
    for (let i = start; i < end; i++) {
      if (!isLineTerminator(chars[i])) {
        chars[i] = MASK_CHAR
      }
    }
  }

  let inFence: OpenFence | null = null
  let prevLineKind: 'blank' | 'indented-code' | 'other' = 'blank'
  const listStack: number[] = []

  let pos = 0
  while (pos < text.length) {
    let contentEnd = pos
    while (contentEnd < text.length && !isLineTerminator(text[contentEnd])) {
      contentEnd++
    }
    let nextPos = contentEnd
    if (nextPos < text.length) {
      if (text[nextPos] === '\r' && text[nextPos + 1] === '\n') {
        nextPos += 2
      } else {
        nextPos += 1
      }
    }

    const line = text.slice(pos, contentEnd)
    const quoteMatch = line.match(/^(?:[ \t]*>[ \t]?)+/)
    const quoteDepth = quoteMatch ? (quoteMatch[0].match(/>/g)?.length ?? 0) : 0
    const inner = quoteMatch ? line.slice(quoteMatch[0].length) : line
    const isBlank = /^[ \t]*$/.test(inner)
    const { indentCols, firstNonWs } = measureLeadingIndent(inner)

    if (quoteDepth > 0) {
      const { indentCols: rawIndentCols } = measureLeadingIndent(line)
      while (
        listStack.length > 0 &&
        rawIndentCols < listStack[listStack.length - 1]!
      ) {
        listStack.pop()
      }
    } else if (!isBlank) {
      while (
        listStack.length > 0 &&
        indentCols < listStack[listStack.length - 1]!
      ) {
        listStack.pop()
      }
    }

    let handled = false
    if (inFence) {
      if (
        quoteDepth < inFence.quoteDepth ||
        (!isBlank &&
          inFence.containerIndent > 0 &&
          indentCols < inFence.containerIndent)
      ) {
        inFence = null
      } else {
        const { rest: fenceInner, extraCols } = stripVisualColumns(
          inner,
          inFence.containerIndent,
        )
        const { indentCols: relIndent, firstNonWs: relNonWs } =
          measureLeadingIndent(fenceInner)
        const totalRelIndent = extraCols + relIndent
        const closeMatch =
          totalRelIndent <= 3
            ? fenceInner.slice(relNonWs).match(/^(`{3,}|~{3,})[ \t]*$/)
            : null

        maskRange(pos, contentEnd)
        if (
          closeMatch &&
          closeMatch[1]![0] === inFence.char &&
          closeMatch[1]!.length >= inFence.length
        ) {
          inFence = null
          prevLineKind = 'other'
        }
        handled = true
      }
    }

    if (!handled) {
      const containerIndent =
        quoteDepth === 0 && listStack.length > 0
          ? listStack[listStack.length - 1]!
          : 0
      const { rest: containerRest, extraCols } = stripVisualColumns(
        inner,
        containerIndent,
      )
      const { indentCols: relIndent, firstNonWs: relNonWs } =
        measureLeadingIndent(containerRest)
      const totalRelIndent = extraCols + relIndent
      const stripped = containerRest.slice(relNonWs)

      const openMatch =
        totalRelIndent <= 3 ? stripped.match(/^(`{3,}|~{3,})(.*)$/) : null
      const isValidFenceOpen =
        Boolean(openMatch) &&
        !(openMatch![1]![0] === '`' && openMatch![2]!.includes('`'))

      if (isValidFenceOpen) {
        inFence = {
          char: openMatch![1]![0] as '`' | '~',
          length: openMatch![1]!.length,
          quoteDepth,
          containerIndent,
        }
        maskRange(pos, contentEnd)
        prevLineKind = 'other'
      } else if (isBlank) {
        prevLineKind = 'blank'
      } else if (
        totalRelIndent >= 4 &&
        (prevLineKind === 'blank' || prevLineKind === 'indented-code')
      ) {
        maskRange(pos, contentEnd)
        prevLineKind = 'indented-code'
      } else {
        if (quoteDepth === 0 && totalRelIndent <= 3) {
          const nextContentCol = parseListMarker(inner, firstNonWs, indentCols)
          if (nextContentCol !== null) {
            listStack.push(nextContentCol)
          }
        }
        prevLineKind = 'other'
      }
    }

    pos = nextPos
  }

  // Pass 2: Inline backtick code spans (exact delimiter length; CommonMark
  // code spans may span line breaks within a paragraph but never cross a blank line).
  let i = 0
  while (i < chars.length) {
    if (chars[i] !== '`') {
      i++
      continue
    }

    let runLen = 0
    while (i + runLen < chars.length && chars[i + runLen] === '`') {
      runLen++
    }

    let j = i + runLen
    let closeStart = -1
    while (j < chars.length) {
      if (isLineTerminator(chars[j])) {
        let nextLine = j + (chars[j] === '\r' && chars[j + 1] === '\n' ? 2 : 1)
        while (
          nextLine < chars.length &&
          (chars[nextLine] === ' ' || chars[nextLine] === '\t')
        ) {
          nextLine++
        }
        if (nextLine >= chars.length || isLineTerminator(chars[nextLine])) {
          break
        }
        j = nextLine
        continue
      }

      if (chars[j] === '`') {
        let closeLen = 0
        while (j + closeLen < chars.length && chars[j + closeLen] === '`') {
          closeLen++
        }
        if (closeLen === runLen) {
          closeStart = j
          break
        }
        j += closeLen
      } else {
        j++
      }
    }

    if (closeStart !== -1) {
      maskRange(i, closeStart + runLen)
      i = closeStart + runLen
    } else {
      i += runLen
    }
  }

  return {
    masked: chars.join(''),
    unclosedRootFence: inFence && inFence.quoteDepth === 0 ? inFence : null,
  }
}

export function maskMarkdownCode(text: string): string {
  return scanMarkdownCode(text).masked
}

/**
 * Closes an unclosed fenced code block at quoteDepth 0 (preserving its list
 * container indentation if nested inside a list) so appended sync markers or
 * footers stay outside code. No-op when fences are already balanced.
 */
export function closeUnclosedCodeFence(text: string): string {
  if (!text) return ''
  const { unclosedRootFence } = scanMarkdownCode(text)
  if (!unclosedRootFence) {
    return text
  }
  const indent = ' '.repeat(unclosedRootFence.containerIndent)
  const closer = `${indent}${unclosedRootFence.char.repeat(unclosedRootFence.length)}`
  const separator = isLineTerminator(text[text.length - 1]) ? '' : '\n'
  return `${text}${separator}${closer}`
}

export function formatSyncMeta(meta: SyncMeta): string {
  return `<!-- gitsync:meta platform=${meta.platform} type=${meta.type} id=${meta.id} -->`
}

export function wrapSyncFooter(footerContent: string): string {
  return `<!-- gitsync:footer -->\n${footerContent}\n<!-- /gitsync:footer -->`
}

/**
 * Extracts all valid gitsync:meta lines outside markdown code blocks.
 */
export function extractAllSyncMeta(text: string): SyncMeta[] {
  if (!text) return []
  const normalized = normalizeLineEndings(text)
  const masked = maskMarkdownCode(normalized)
  const metas: SyncMeta[] = []

  for (const match of masked.matchAll(SYNC_META_LINE_GLOBAL_REGEX)) {
    const id = Number.parseInt(match[3]!, 10)
    if (!Number.isSafeInteger(id) || id <= 0) continue
    metas.push({
      platform: match[1] as SyncPlatform,
      type: match[2] as SyncEntityType,
      id,
    })
  }

  return metas
}

export function parseSyncMeta(text: string): SyncMeta | null {
  const metas = extractAllSyncMeta(text)
  return metas.length === 1 ? metas[0]! : null
}

/**
 * Returns true if the text contains at least one valid gitsync:meta line outside
 * markdown code blocks, even when parseSyncMeta fails closed on duplicates.
 */
export function hasAnySyncMeta(text: string, type?: SyncEntityType): boolean {
  const metas = extractAllSyncMeta(text)
  return type ? metas.some(meta => meta.type === type) : metas.length > 0
}

/**
 * Precomputes the set of source IDs referenced by any target body that carries
 * ambiguous (2+) valid gitsync:meta lines outside markdown code blocks.
 */
export function collectAmbiguousSyncMetaIds(
  bodies: Iterable<string>,
  platform: SyncPlatform | undefined,
  type: SyncEntityType,
): Set<number> {
  const ambiguousIds = new Set<number>()
  for (const body of bodies) {
    const metas = extractAllSyncMeta(body)
    if (metas.length <= 1) continue
    for (const meta of metas) {
      if (meta.type === type && (!platform || meta.platform === platform)) {
        ambiguousIds.add(meta.id)
      }
    }
  }
  return ambiguousIds
}

export function hasSyncMeta(text: string, type?: SyncEntityType): boolean {
  const meta = parseSyncMeta(text)
  if (!meta) return false
  return type ? meta.type === type : true
}

export function stripLeadingNewlines(
  text: string,
  maxCount = Infinity,
): string {
  let result = text
  for (let i = 0; i < maxCount; i++) {
    if (result.startsWith('\r\n')) {
      result = result.slice(2)
    } else if (result.length > 0 && isLineTerminator(result[0])) {
      result = result.slice(1)
    } else {
      break
    }
  }
  return result
}

export function stripTrailingNewlines(
  text: string,
  maxCount = Infinity,
): string {
  let result = text
  for (let i = 0; i < maxCount; i++) {
    if (result.endsWith('\r\n')) {
      result = result.slice(0, -2)
    } else if (
      result.length > 0 &&
      isLineTerminator(result[result.length - 1])
    ) {
      result = result.slice(0, -1)
    } else {
      break
    }
  }
  return result
}

function findTrailingFooterRange(masked: string): [number, number] | null {
  const closeMatch = FOOTER_CLOSE_END_REGEX.exec(masked)
  if (!closeMatch || closeMatch.index === undefined) {
    return null
  }
  const closeEnd = closeMatch.index + closeMatch[0].length

  let lastOpenIndex = -1
  for (const openMatch of masked.matchAll(FOOTER_OPEN_LINE_GLOBAL_REGEX)) {
    if (openMatch.index !== undefined && openMatch.index < closeMatch.index) {
      lastOpenIndex = openMatch.index
    }
  }
  if (lastOpenIndex === -1) {
    return null
  }

  const candidate = masked.slice(lastOpenIndex, closeEnd)
  if (!SYNC_META_LINE_GLOBAL_REGEX.test(candidate)) {
    SYNC_META_LINE_GLOBAL_REGEX.lastIndex = 0
    return null
  }
  SYNC_META_LINE_GLOBAL_REGEX.lastIndex = 0

  return [lastOpenIndex, closeEnd]
}

export function stripSyncFooter(body: string): string {
  if (!body) return ''

  const masked = maskMarkdownCode(body)
  const rawRanges: Array<[number, number]> = []

  const footerRange = findTrailingFooterRange(masked)
  if (footerRange) {
    rawRanges.push(footerRange)
  }

  for (const match of masked.matchAll(SYNC_META_LINE_GLOBAL_REGEX)) {
    if (match.index !== undefined) {
      rawRanges.push([match.index, match.index + match[0].length])
    }
  }

  if (rawRanges.length === 0) {
    return body
  }

  rawRanges.sort((a, b) => a[0] - b[0] || b[1] - a[1])
  const merged: Array<[number, number]> = []
  for (const [start, end] of rawRanges) {
    const prev = merged[merged.length - 1]
    if (prev && start <= prev[1]) {
      prev[1] = Math.max(prev[1], end)
    } else {
      merged.push([start, end])
    }
  }

  let result = body
  for (let idx = merged.length - 1; idx >= 0; idx--) {
    const [start, end] = merged[idx]!
    const before = result.slice(0, start)
    const after = result.slice(end)

    if (before.length === 0 && after.length === 0) {
      result = ''
    } else if (after.length === 0) {
      result = stripTrailingNewlines(before, 2)
    } else if (before.length === 0) {
      result = stripLeadingNewlines(after, 2)
    } else {
      const cleanBefore = stripTrailingNewlines(before, 2)
      const cleanAfter = stripLeadingNewlines(after, 2)
      result =
        cleanBefore && cleanAfter
          ? `${cleanBefore}\n\n${cleanAfter}`
          : cleanBefore || cleanAfter
    }
  }

  return result
}

/**
 * Canonical body used for change detection so closing an unclosed fence or
 * platform CRLF/CR/Unicode line-ending differences never trigger spurious updates.
 */
export function normalizeSyncedBody(body: string): string {
  return normalizeLineEndings(closeUnclosedCodeFence(stripSyncFooter(body)))
}
