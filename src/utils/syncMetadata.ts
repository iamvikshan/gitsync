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
 * Matches one or more synced footer blocks appended by gitsync (both current
 * plain-text footers and legacy emoji footers) so repeated legacy footers are
 * stripped cleanly on upgrade.
 */
const SYNC_FOOTER_REGEX =
  /(?:\r?\n)*---(?:\r?\n)+\*\*(?:[^\n]*\s)?Synced from (?:GitHub|GitLab)\*\*[\s\S]*$/i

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
    .trim()
}
