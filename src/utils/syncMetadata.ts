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
  /^[ \t]*<!--[ \t]*\/gitsync:footer[ \t]*-->[ \t]*\r?(?:(?:\r?\n|\r)[ \t]*)*$/m

interface OpenFence {
  char: '`' | '~'
  length: number
  quoteDepth: number
  isTopLevel: boolean
}

interface MarkdownScanResult {
  masked: string
  unclosedTopFence: OpenFence | null
}

/**
 * Single-pass block code scanner + inline backtick span masker.
 * Preserves exact UTF-16 length and line breaks while also reporting whether
 * the text ends inside an unclosed top-level fenced code block.
 */
function scanMarkdownCode(text: string): MarkdownScanResult {
  if (!text) {
    return { masked: '', unclosedTopFence: null }
  }

  const chars = text.split('')
  const maskRange = (start: number, end: number) => {
    for (let i = start; i < end; i++) {
      if (chars[i] !== '\n' && chars[i] !== '\r') {
        chars[i] = MASK_CHAR
      }
    }
  }

  // Pass 1: Fenced code blocks (with optional blockquote prefixes) and
  // CommonMark indented code blocks outside list continuations.
  let inFence: OpenFence | null = null
  let prevLineKind: 'blank' | 'indented-code' | 'list' | 'other' = 'blank'

  let pos = 0
  while (pos < text.length) {
    let contentEnd = pos
    while (
      contentEnd < text.length &&
      text[contentEnd] !== '\n' &&
      text[contentEnd] !== '\r'
    ) {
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

    let handled = false
    if (inFence) {
      if (quoteDepth < inFence.quoteDepth) {
        inFence = null
      } else {
        const closeMatch = inner.match(/^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/)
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
      const openMatch = inner.match(/^[ ]{0,3}(`{3,}|~{3,})(.*)$/)
      const isValidFenceOpen =
        Boolean(openMatch) &&
        !(openMatch![1]![0] === '`' && openMatch![2]!.includes('`'))

      if (isValidFenceOpen) {
        inFence = {
          char: openMatch![1]![0] as '`' | '~',
          length: openMatch![1]!.length,
          quoteDepth,
          isTopLevel: quoteDepth === 0 && prevLineKind !== 'list',
        }
        maskRange(pos, contentEnd)
        prevLineKind = 'other'
      } else if (/^[ \t]*$/.test(inner)) {
        prevLineKind = 'blank'
      } else if (
        /^(?: {4}|\t)/.test(inner) &&
        (prevLineKind === 'blank' || prevLineKind === 'indented-code')
      ) {
        maskRange(pos, contentEnd)
        prevLineKind = 'indented-code'
      } else if (/^[ ]{0,3}(?:[-+*]|\d+[.)])[ \t]+/.test(inner)) {
        prevLineKind = 'list'
      } else if (prevLineKind === 'list' && /^[ \t]+/.test(inner)) {
        prevLineKind = 'list'
      } else {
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
      if (chars[j] === '\n' || chars[j] === '\r') {
        let nextLine = j + (chars[j] === '\r' && chars[j + 1] === '\n' ? 2 : 1)
        while (
          nextLine < chars.length &&
          (chars[nextLine] === ' ' || chars[nextLine] === '\t')
        ) {
          nextLine++
        }
        if (
          nextLine >= chars.length ||
          chars[nextLine] === '\n' ||
          chars[nextLine] === '\r'
        ) {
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
    unclosedTopFence: inFence?.isTopLevel ? inFence : null,
  }
}

export function maskMarkdownCode(text: string): string {
  return scanMarkdownCode(text).masked
}

/**
 * Closes an unclosed top-level fenced code block so appended sync markers or
 * footers stay outside code. No-op when fences are already balanced.
 */
export function closeUnclosedCodeFence(text: string): string {
  if (!text) return ''
  const { unclosedTopFence } = scanMarkdownCode(text)
  if (!unclosedTopFence) {
    return text
  }
  const closer = unclosedTopFence.char.repeat(unclosedTopFence.length)
  const separator = text.endsWith('\n') || text.endsWith('\r') ? '' : '\n'
  return `${text}${separator}${closer}`
}

export function formatSyncMeta(meta: SyncMeta): string {
  return `<!-- gitsync:meta platform=${meta.platform} type=${meta.type} id=${meta.id} -->`
}

export function wrapSyncFooter(footerContent: string): string {
  return `<!-- gitsync:footer -->\n${footerContent}\n<!-- /gitsync:footer -->`
}

export function parseSyncMeta(text: string): SyncMeta | null {
  if (!text) return null
  const normalized = text.replace(/\r\n?/g, '\n')
  const masked = maskMarkdownCode(normalized)

  let lastMeta: SyncMeta | null = null
  for (const match of masked.matchAll(SYNC_META_LINE_GLOBAL_REGEX)) {
    const id = Number.parseInt(match[3]!, 10)
    if (!Number.isFinite(id)) continue
    lastMeta = {
      platform: match[1] as SyncPlatform,
      type: match[2] as SyncEntityType,
      id,
    }
  }

  return lastMeta
}

export function hasSyncMeta(text: string, type?: SyncEntityType): boolean {
  const meta = parseSyncMeta(text)
  if (!meta) return false
  return type ? meta.type === type : true
}

function stripLeadingNewlines(text: string, maxCount: number): string {
  let result = text
  for (let i = 0; i < maxCount; i++) {
    if (result.startsWith('\r\n')) {
      result = result.slice(2)
    } else if (result.startsWith('\n') || result.startsWith('\r')) {
      result = result.slice(1)
    } else {
      break
    }
  }
  return result
}

function stripTrailingNewlines(text: string, maxCount: number): string {
  let result = text
  for (let i = 0; i < maxCount; i++) {
    if (result.endsWith('\r\n')) {
      result = result.slice(0, -2)
    } else if (result.endsWith('\n') || result.endsWith('\r')) {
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
 * platform CRLF/LF differences never trigger spurious update loops.
 */
export function normalizeSyncedBody(body: string): string {
  return closeUnclosedCodeFence(stripSyncFooter(body)).replace(/\r\n?/g, '\n')
}
