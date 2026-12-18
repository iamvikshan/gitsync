import * as core from '@actions/core'
import { Comment, Issue, PullRequest } from '../../types'
import { GitHubClient } from '../structures/GitHub'
import { GitLabClient } from '../structures/GitLab'
import {
  closeUnclosedCodeFence,
  formatSyncMeta,
  maskMarkdownCode,
  parseSyncMeta,
  SyncPlatform,
} from '../utils/syncMetadata'

/**
 * Isolated v1 -> v2 auto-migrator.
 *
 * Scans already-fetched issues, PRs/MRs, and comments in memory, stamps v2
 * `gitsync:meta` markers / `<!-- gitsync:footer -->` delimiters in place on
 * legacy v1 artifacts, and mutates the in-memory objects so the v2 sync pass
 * pairs them immediately without duplicates or echoes.
 *
 * Once an item carries `gitsync:meta`, it is skipped in O(1) with zero API calls.
 * When v1 migration is no longer needed, delete this file and its call sites.
 */

const LEGACY_ISSUE_FOOTER_REGEX =
  /^[ \t]*---[ \t]*(?:\r?\n)+\*\*(?:[^\r\n]*\s)?Synced from (GitHub|GitLab)\*\*(?=(?:\r?\n)+(?:-\s+\*\*(?:Original Issue|Repository|Platform)\*\*:|>\s*(?:\u{1F4AC}\s*)?\*\*Note\*\*:))(?:(?:\r?\n)+-\s+\*\*(?:Original Issue|Repository|Platform)\*\*:[^\r\n]*){0,3}(?:(?:\r?\n)+>\s*(?:\u{1F4AC}\s*)?\*\*Note\*\*:[^\r\n]*)?/gimu

const LEGACY_ORIGINAL_ISSUE_LINK_REGEX =
  /-\s+\*\*Original Issue\*\*:\s*\[[^\]]*\]\(([^)]+)\)/i

const LEGACY_COMMENT_HEADER_REGEXES = [
  /^\*\*(?:\u{1F4AC} )?Comment by @[^*\n]+ on (GitHub|GitLab)\*\*/u,
  /^\*\*@[^*\n]+\*\* \((GitHub|GitLab)\): /,
  /^[ \t]*\*Synced from (GitHub|GitLab) on \d{4}-\d{2}-\d{2}\*[ \t]*\r?$/m,
]

const LEGACY_COMMENT_URL_ID_REGEX = /issuecomment-(\d+)|note_(\d+)/

function parseLegacyIssueFooter(
  body: string,
): { platform: SyncPlatform; id: number; cleanBody: string } | null {
  if (!body) return null
  const masked = maskMarkdownCode(body)
  let lastMatch: RegExpExecArray | null = null
  for (const m of masked.matchAll(LEGACY_ISSUE_FOOTER_REGEX)) {
    lastMatch = m
  }
  if (!lastMatch || lastMatch.index === undefined) {
    return null
  }

  const rawFooter = body.slice(
    lastMatch.index,
    lastMatch.index + lastMatch[0].length,
  )
  const platform = lastMatch[1]!.toLowerCase() as SyncPlatform
  const linkMatch = rawFooter.match(LEGACY_ORIGINAL_ISSUE_LINK_REGEX)
  if (!linkMatch) return null

  const idMatch = linkMatch[1]!.match(/\/(?:-\/)?issues\/(\d+)(?:[/?#]|$)/i)
  if (!idMatch) return null

  const id = Number.parseInt(idMatch[1]!, 10)
  if (!Number.isFinite(id)) return null

  const before = body.slice(0, lastMatch.index).replace(/(?:\r?\n){1,2}$/, '')
  const after = body
    .slice(lastMatch.index + lastMatch[0].length)
    .replace(/^(?:\r?\n){1,2}/, '')
  const cleanBody = before && after ? `${before}\n\n${after}` : before || after

  return { platform, id, cleanBody }
}

function detectLegacyCommentPlatform(body: string): SyncPlatform | null {
  if (!body) return null
  const masked = maskMarkdownCode(body)
  for (const regex of LEGACY_COMMENT_HEADER_REGEXES) {
    const match = masked.match(regex)
    if (match?.[1]) {
      return match[1].toLowerCase() as SyncPlatform
    }
  }
  return null
}

function extractLegacyCommentId(body: string): number | null {
  const masked = maskMarkdownCode(body)
  const match = masked.match(LEGACY_COMMENT_URL_ID_REGEX)
  if (!match) return null
  const id = Number.parseInt(match[1] || match[2]!, 10)
  return Number.isFinite(id) ? id : null
}

async function migrateIssueSide(
  ownerClient: GitHubClient | GitLabClient,
  originClient: GitHubClient | GitLabClient,
  issuesToScan: Issue[],
  originIssues: Issue[],
  expectedOriginPlatform: SyncPlatform,
  formatV2Body: (
    originClient: GitHubClient | GitLabClient,
    cleanBody: string,
    originIssue: Issue,
  ) => Promise<string>,
): Promise<number> {
  const originByNumber = new Map<number, Issue>()
  for (const issue of originIssues) {
    if (issue.number !== undefined) {
      originByNumber.set(issue.number, issue)
    }
  }

  let migrated = 0
  for (const issue of issuesToScan) {
    if (issue.number === undefined || parseSyncMeta(issue.body)) {
      continue
    }

    const legacy = parseLegacyIssueFooter(issue.body)
    if (!legacy || legacy.platform !== expectedOriginPlatform) {
      continue
    }

    const matchedOrigin = originByNumber.get(legacy.id)
    const originIssue: Issue = matchedOrigin ?? {
      ...issue,
      number: legacy.id,
      body: legacy.cleanBody,
    }

    try {
      const migratedBody = await formatV2Body(
        originClient,
        legacy.cleanBody,
        originIssue,
      )
      await ownerClient.updateIssue(issue.number, {
        ...issue,
        body: migratedBody,
      })
      issue.body = migratedBody
      migrated++
    } catch (error) {
      core.warning(
        `Failed to migrate legacy issue #${issue.number}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
  }

  return migrated
}

/**
 * Migrate legacy v1 synced issues (footer without `gitsync:meta`) in place
 * into v2 delimited footer + metadata format.
 */
export async function migrateLegacyIssues(params: {
  source: GitHubClient | GitLabClient
  target: GitHubClient | GitLabClient
  sourceIssues: Issue[]
  targetIssues: Issue[]
  sourcePlatform: SyncPlatform
  targetPlatform: SyncPlatform
  allowReverseMeta: boolean
  formatV2Body: (
    originClient: GitHubClient | GitLabClient,
    cleanBody: string,
    originIssue: Issue,
  ) => Promise<string>
}): Promise<number> {
  const {
    source,
    target,
    sourceIssues,
    targetIssues,
    sourcePlatform,
    targetPlatform,
    allowReverseMeta,
    formatV2Body,
  } = params

  let migrated = await migrateIssueSide(
    target,
    source,
    targetIssues,
    sourceIssues,
    sourcePlatform,
    formatV2Body,
  )

  if (allowReverseMeta) {
    migrated += await migrateIssueSide(
      source,
      target,
      sourceIssues,
      targetIssues,
      targetPlatform,
      formatV2Body,
    )
  }

  if (migrated > 0) {
    core.info(`Migrated ${migrated} legacy v1 issue(s) to v2 metadata format`)
  }
  return migrated
}

/**
 * Migrate legacy v1 synced target PRs/MRs (unmarked) in place by stamping
 * `gitsync:meta` on unambiguous (title + sourceBranch + targetBranch) matches.
 */
export async function migrateLegacyPullRequests(
  target: GitHubClient | GitLabClient,
  sourcePRs: PullRequest[],
  targetPRs: PullRequest[],
  sourcePlatform: SyncPlatform,
): Promise<number> {
  const unmarkedTargets = targetPRs.filter(
    pr => pr.number !== undefined && !parseSyncMeta(pr.description),
  )
  if (unmarkedTargets.length === 0) {
    return 0
  }

  let migrated = 0
  for (const targetPR of unmarkedTargets) {
    const candidates = sourcePRs.filter(
      src =>
        src.number !== undefined &&
        !parseSyncMeta(src.description) &&
        src.title === targetPR.title &&
        src.sourceBranch === targetPR.sourceBranch &&
        src.targetBranch === targetPR.targetBranch,
    )
    if (candidates.length !== 1) {
      continue
    }

    const matchedSource = candidates[0]!
    const marker = formatSyncMeta({
      platform: sourcePlatform,
      type: 'pr',
      id: matchedSource.number!,
    })
    const safeDesc = closeUnclosedCodeFence(targetPR.description || '')
    const migratedDescription = safeDesc ? `${safeDesc}\n\n${marker}` : marker

    try {
      await target.updatePullRequest(targetPR.number!, {
        ...targetPR,
        description: migratedDescription,
      })
      targetPR.description = migratedDescription
      migrated++
    } catch (error) {
      core.warning(
        `Failed to migrate legacy target PR #${targetPR.number}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
  }

  if (migrated > 0) {
    core.info(`Migrated ${migrated} legacy v1 PR(s) to v2 metadata format`)
  }
  return migrated
}

async function stampCommentMeta(
  client: GitHubClient | GitLabClient,
  entityType: 'issue' | 'pr',
  entityNumber: number,
  comment: Comment,
  platform: SyncPlatform,
  sourceCommentId: number,
): Promise<boolean> {
  if (comment.id === undefined) return false

  const marker = formatSyncMeta({
    platform,
    type: 'comment',
    id: sourceCommentId,
  })
  const migratedBody = `${closeUnclosedCodeFence(comment.body)}\n${marker}`

  try {
    if (entityType === 'issue') {
      if (client instanceof GitHubClient) {
        await client.issue.updateIssueComment(
          entityNumber,
          comment.id,
          migratedBody,
        )
      } else {
        await client.issues.updateIssueComment(
          entityNumber,
          comment.id,
          migratedBody,
        )
      }
    } else {
      if (client instanceof GitHubClient) {
        await client.pullRequest.updatePullRequestComment(
          entityNumber,
          comment.id,
          migratedBody,
        )
      } else {
        await client.mergeRequest.updatePullRequestComment(
          entityNumber,
          comment.id,
          migratedBody,
        )
      }
    }
    comment.body = migratedBody
    return true
  } catch (error) {
    core.warning(
      `Failed to migrate legacy comment #${comment.id} on ${entityType} #${entityNumber}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    )
    return false
  }
}

/**
 * Migrate legacy v1 synced comments on BOTH target (prevents duplicates) and
 * source (prevents echo loops back to origin) by stamping `gitsync:meta`.
 */
export async function migrateLegacyComments(params: {
  source: GitHubClient | GitLabClient
  target: GitHubClient | GitLabClient
  entityType: 'issue' | 'pr'
  sourceEntityNumber?: number
  targetEntityNumber: number
  sourceComments: Comment[]
  targetComments: Comment[]
  sourcePlatform: SyncPlatform
  targetPlatform: SyncPlatform
}): Promise<number> {
  const {
    source,
    target,
    entityType,
    sourceEntityNumber,
    targetEntityNumber,
    sourceComments,
    targetComments,
    sourcePlatform,
    targetPlatform,
  } = params

  let migrated = 0

  for (const comment of targetComments) {
    if (parseSyncMeta(comment.body)) continue
    const legacyPlatform = detectLegacyCommentPlatform(comment.body)
    if (legacyPlatform !== sourcePlatform) continue

    const sourceId = extractLegacyCommentId(comment.body)
    if (sourceId === null) continue

    if (
      await stampCommentMeta(
        target,
        entityType,
        targetEntityNumber,
        comment,
        sourcePlatform,
        sourceId,
      )
    ) {
      migrated++
    }
  }

  if (sourceEntityNumber !== undefined) {
    for (const comment of sourceComments) {
      if (parseSyncMeta(comment.body)) continue
      const legacyPlatform = detectLegacyCommentPlatform(comment.body)
      if (legacyPlatform !== targetPlatform) continue

      const originId = extractLegacyCommentId(comment.body)
      if (originId === null) continue

      if (
        await stampCommentMeta(
          source,
          entityType,
          sourceEntityNumber,
          comment,
          targetPlatform,
          originId,
        )
      ) {
        migrated++
      }
    }
  }

  return migrated
}
