export type SyncPlatform = 'github' | 'gitlab'
export type SyncEntityType = 'issue' | 'pr' | 'comment'

export interface SyncMeta {
  platform: SyncPlatform
  type: SyncEntityType
  id: number
}

const MASK_CHAR = '\u0000'

const SYNC_META_LINE_GLOBAL_REGEX =
  /^[ \t]*<!--\s*gitsync:meta\s+platform=(github|gitlab)\s+type=(issue|pr|comment)\s+id=(\d+)\s*-->[ \t]*$/gm

/**
 * Matches bounded gitsync footer blocks (both current plain-text footers and
 * legacy emoji footers) starting at the `---` divider line, without consuming
 * arbitrary leading newlines or user-authored content appended below a footer.
 * Always used with `.matchAll()` / `.replace()`, never `.test()`.
 */
const SYNC_FOOTER_REGEX =
  /^[ \t]*---[ \t]*(?:\r?\n)+\*\*(?:[^\r\n]*\s)?Synced from (?:GitHub|GitLab)\*\*(?=(?:\r?\n)+(?:-\s+\*\*(?:Original Issue|Repository|Platform)\*\*:|>\s*(?:\u{1F4AC}\s*)?\*\*Note\*\*:|<!--\s*gitsync:meta\s+))(?:(?:\r?\n)+-\s+\*\*(?:Original Issue|Repository|Platform)\*\*:[^\r\n]*){0,3}(?:(?:\r?\n)+>\s*(?:\u{1F4AC}\s*)?\*\*Note\*\*:[^\r\n]*)?(?:(?:\r?\n)+[ \t]*<!--\s*gitsync:meta\s+platform=(?:github|gitlab)\s+type=(?:issue|pr|comment)\s+id=\d+\s*-->[ \t]*)?/gimu

/**
 * Masks Markdown code regions (fenced code blocks including blockquote-prefixed
 * fences, CommonMark indented code blocks, and multi-line inline backtick code
 * spans) with a non-whitespace placeholder (`\u0000`) while preserving exact
 * UTF-16 length and line breaks.
 */
export function maskMarkdownCode(text: string): string {
  if (!text) return ''

  const chars = text.split('')
  const maskRange = (start: number, end: number) => {
    for (let i = start; i < end; i++) {
      if (chars[i] !== '\n' && chars[i] !== '\r') {
        chars[i] = MASK_CHAR
      }
    }
  }

  // Pass 1: Block-level code (fenced blocks with optional blockquote prefixes,
  // and CommonMark indented code blocks outside list continuations).
  let inFence: { char: '`' | '~'; length: number; quoteDepth: number } | null =
    null
  let prevLineKind: 'blank' | 'indented-code' | 'list' | 'other' = 'blank'

  let pos = 0
  while (pos < text.length) {
    let lineEnd = text.indexOf('\n', pos)
    if (lineEnd === -1) {
      lineEnd = text.length
    }
    const contentEnd =
      lineEnd > pos && text[lineEnd - 1] === '\r' ? lineEnd - 1 : lineEnd
    const line = text.slice(pos, contentEnd)

    const quoteMatch = line.match(/^(?:[ \t]*>[ \t]?)+/)
    const quoteDepth = quoteMatch ? (quoteMatch[0].match(/>/g)?.length ?? 0) : 0
    const inner = quoteMatch ? line.slice(quoteMatch[0].length) : line

    let handled = false
    if (inFence) {
      if (quoteDepth < inFence.quoteDepth) {
        // Blockquote ended, closing the nested fence before processing this line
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

    pos = lineEnd < text.length ? lineEnd + 1 : text.length
  }

  // Pass 2: Inline backtick code spans (exact delimiter length, may span lines).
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

  return chars.join('')
}

export function formatSyncMeta(meta: SyncMeta): string {
  return `<!-- gitsync:meta platform=${meta.platform} type=${meta.type} id=${meta.id} -->`
}

export function parseSyncMeta(text: string): SyncMeta | null {
  if (!text) return null
  const masked = maskMarkdownCode(text)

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
    } else if (result.startsWith('\n')) {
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
    } else if (result.endsWith('\n')) {
      result = result.slice(0, -1)
    } else {
      break
    }
  }
  return result
}

export function stripSyncFooter(body: string): string {
  if (!body) return ''

  const masked = maskMarkdownCode(body)
  const rawRanges: Array<[number, number]> = []

  for (const match of masked.matchAll(SYNC_FOOTER_REGEX)) {
    if (match.index !== undefined) {
      rawRanges.push([match.index, match.index + match[0].length])
    }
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
      // Footer/marker at the end: strip at most the 2 separator newlines appended by gitsync
      result = stripTrailingNewlines(before, 2)
    } else if (before.length === 0) {
      // Footer/marker at the start: strip at most 2 separator newlines after it (preserve indentation)
      result = stripLeadingNewlines(after, 2)
    } else {
      // Footer/marker in the middle: collapse only its own separator newlines into a clean paragraph break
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
