export type SyncPlatform = 'github' | 'gitlab'
export type SyncEntityType = 'issue' | 'pr' | 'comment'

export interface SyncMeta {
  platform: SyncPlatform
  type: SyncEntityType
  id: number
}

const SYNC_META_REGEX =
  /<!--\s*gitsync:meta\s+platform=(github|gitlab)\s+type=(issue|pr|comment)\s+id=(\d+)\s*-->/

const SYNC_META_GLOBAL_REGEX =
  /\s*<!--\s*gitsync:meta\s+platform=(?:github|gitlab)\s+type=(?:issue|pr|comment)\s+id=\d+\s*-->\s*/g

/**
 * Matches bounded gitsync footer blocks (both current plain-text footers and
 * legacy emoji footers) without consuming user-authored content appended below
 * a footer or user sections that only share the heading without generated
 * footer artifacts. Always used with `.replace()`, never `.test()`.
 */
const SYNC_FOOTER_REGEX =
  /(?:\r?\n)*---(?:\r?\n)+\*\*(?:[^\r\n]*\s)?Synced from (?:GitHub|GitLab)\*\*(?=(?:\r?\n)+(?:-\s+\*\*(?:Original Issue|Repository|Platform)\*\*:|>\s*(?:\u{1F4AC}\s*)?\*\*Note\*\*:|<!--\s*gitsync:meta\s+))(?:(?:\r?\n)+-\s+\*\*(?:Original Issue|Repository|Platform)\*\*:[^\r\n]*){0,3}(?:(?:\r?\n)+>\s*(?:\u{1F4AC}\s*)?\*\*Note\*\*:[^\r\n]*)?(?:(?:\r?\n)+<!--\s*gitsync:meta\s+platform=(?:github|gitlab)\s+type=(?:issue|pr|comment)\s+id=\d+\s*-->)?/giu

export function formatSyncMeta(meta: SyncMeta): string {
  return `<!-- gitsync:meta platform=${meta.platform} type=${meta.type} id=${meta.id} -->`
}

export function parseSyncMeta(text: string): SyncMeta | null {
  if (!text) return null
  const match = text.match(SYNC_META_REGEX)
  if (!match) return null

  const id = Number.parseInt(match[3]!, 10)
  if (!Number.isFinite(id)) return null

  return {
    platform: match[1] as SyncPlatform,
    type: match[2] as SyncEntityType,
    id,
  }
}

export function hasSyncMeta(text: string, type?: SyncEntityType): boolean {
  const meta = parseSyncMeta(text)
  if (!meta) return false
  return type ? meta.type === type : true
}

export function stripSyncFooter(body: string): string {
  if (!body) return ''
  return body
    .replace(SYNC_FOOTER_REGEX, '')
    .replace(SYNC_META_GLOBAL_REGEX, '\n')
    .replace(/(?:\r?\n){3,}/g, '\n\n')
    .trim()
}
