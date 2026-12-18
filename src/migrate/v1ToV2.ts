import * as core from '@actions/core'
import { Comment, Issue, PullRequest } from '../../types'
import { GitHubClient } from '../structures/GitHub'
import { GitLabClient } from '../structures/GitLab'
import { CommentFormatter, CommentSyncOptions } from '../utils/commentUtils'
import {
  closeUnclosedCodeFence,
  extractAllSyncMeta,
  formatSyncMeta,
  hasAnySyncMeta,
  maskMarkdownCode,
  stripLeadingNewlines,
  stripTrailingNewlines,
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
  /^[ \t]*---[ \t]*(?:\r\n|[\r\n\u2028\u2029])+\*\*(?:[^\r\n\u2028\u2029]*[ \t])?Synced from (GitHub|GitLab)\*\*(?=(?:\r\n|[\r\n\u2028\u2029])+(?:-[ \t]+\*\*(?:Original Issue|Repository|Platform)\*\*:|>[ \t]*(?:\u{1F4AC}[ \t]*)?\*\*Note\*\*:))(?:(?:\r\n|[\r\n\u2028\u2029])+-[ \t]+\*\*(?:Original Issue|Repository|Platform)\*\*:[^\r\n\u2028\u2029]*){0,3}(?:(?:\r\n|[\r\n\u2028\u2029])+>[ \t]*(?:\u{1F4AC}[ \t]*)?\*\*Note\*\*:[^\r\n\u2028\u2029]*)?/gimu

const LEGACY_ORIGINAL_ISSUE_LINK_REGEX =
  /-\s+\*\*Original Issue\*\*:\s*\[[^\]]*\]\(([^)]+)\)/i

const LEGACY_COMMENT_HEADER_REGEXES = [
  /^\*\*(?:\u{1F4AC} )?Comment by @[^*\n]+ on (GitHub|GitLab)\*\*/u,
  /^\*\*@[^*\n]+\*\* \((GitHub|GitLab)\): /,
  /(?:^|\r?\n)[ \t]*---[ \t]*\r?\n[ \t]*\*Synced from (GitHub|GitLab) on \d{4}-\d{2}-\d{2}\*[ \t]*(?:\r?\n[ \t]*)*$/,
]

const LEGACY_COMMENT_URL_ID_REGEX = /issuecomment-(\d+)|note_(\d+)/

function parseLegacyIssueFooter(
  body: string,
): { platform: SyncPlatform; id: number; cleanBody: string } | null {
  if (!body) return null
  const masked = maskMarkdownCode(body)
  const matches = Array.from(masked.matchAll(LEGACY_ISSUE_FOOTER_REGEX))
  if (matches.length === 0) {
    return null
  }

  let canonicalPlatform: SyncPlatform | null = null
  let canonicalId: number | null = null
  for (let i = matches.length - 1; i >= 0; i--) {
    const m = matches[i]!
    if (m.index === undefined) continue
    const rawFooter = body.slice(m.index, m.index + m[0].length)
    const linkMatch = rawFooter.match(LEGACY_ORIGINAL_ISSUE_LINK_REGEX)
    if (!linkMatch) continue
    const idMatch = linkMatch[1]!.match(/\/(?:-\/)?issues\/(\d+)(?:[/?#]|$)/i)
    if (!idMatch) continue
    const id = Number.parseInt(idMatch[1]!, 10)
    if (!Number.isFinite(id)) continue
    canonicalPlatform = m[1]!.toLowerCase() as SyncPlatform
    canonicalId = id
    break
  }

  if (!canonicalPlatform || canonicalId === null) {
    return null
  }

  // Strip ALL matched legacy footers (including stacked/ping-pong footers) while
  // preserving leading code indentation and user notes between them.
  const hasNonSeparatorContent = (value: string) =>
    /[^ \t\r\n\u2028\u2029]/.test(value)
  const segments: string[] = []
  let cursor = 0
  for (const m of matches) {
    if (m.index === undefined) continue
    const raw = body.slice(cursor, m.index)
    const seg =
      cursor === 0
        ? stripTrailingNewlines(raw)
        : stripTrailingNewlines(stripLeadingNewlines(raw))
    if (hasNonSeparatorContent(seg)) segments.push(seg)
    cursor = m.index + m[0].length
  }
  const trailingRaw = body.slice(cursor)
  const trailing = stripTrailingNewlines(stripLeadingNewlines(trailingRaw))
  if (hasNonSeparatorContent(trailing)) segments.push(trailing)

  return {
    platform: canonicalPlatform,
    id: canonicalId,
    cleanBody: segments.join('\n\n'),
  }
}

export function detectLegacyCommentPlatform(body: string): SyncPlatform | null {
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

/**
 * Returns true if an unmarked comment carries a v1 synced-comment header from
 * `expectedOriginPlatform`, so unpaired ambiguous legacy copies never echo back.
 */
export function isLegacyMirroredComment(
  body: string,
  expectedOriginPlatform: SyncPlatform,
): boolean {
  if (hasAnySyncMeta(body)) return false
  return detectLegacyCommentPlatform(body) === expectedOriginPlatform
}

function extractLegacyCommentId(body: string): number | null {
  const masked = maskMarkdownCode(body)
  const match = masked.match(LEGACY_COMMENT_URL_ID_REGEX)
  if (!match) return null
  const id = Number.parseInt(match[1] || match[2]!, 10)
  return Number.isFinite(id) ? id : null
}

function normalizeLegacyCommentText(body: string): string {
  return body
    .replace(/\r\n/g, '\n')
    .replace(/[\r\u2028\u2029]/g, '\n')
    .replace(/^\*\*\u{1F4AC} /u, '**')
    .trim()
}

function buildLinkFreeCandidateIndex(
  originComments: Comment[],
  originClient: GitHubClient | GitLabClient,
  entityNumber: number,
  options: CommentSyncOptions,
): Map<string, number[]> {
  const index = new Map<string, number[]>()
  const noLinkOptions: CommentSyncOptions = {
    ...options,
    attribution: {
      ...options.attribution,
      includeSourceLink: false,
    },
  }

  for (const origin of originComments) {
    if (
      origin.id === undefined ||
      !origin.author ||
      hasAnySyncMeta(origin.body)
    ) {
      continue
    }
    const rawFormatted = CommentFormatter.formatSyncedComment(
      { ...origin, id: undefined, sourceUrl: undefined },
      originClient,
      entityNumber,
      noLinkOptions,
      false,
    )
    const keys = new Set<string>([normalizeLegacyCommentText(rawFormatted)])
    if (originClient instanceof GitHubClient) {
      const escapedFormatted = CommentFormatter.formatSyncedComment(
        { ...origin, id: undefined, sourceUrl: undefined },
        originClient,
        entityNumber,
        noLinkOptions,
        true,
      )
      keys.add(normalizeLegacyCommentText(escapedFormatted))
    }
    for (const key of keys) {
      const list = index.get(key) ?? []
      list.push(origin.id)
      index.set(key, list)
    }
  }

  return index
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
    if (
      issue.number === undefined ||
      issue.confidential ||
      hasAnySyncMeta(issue.body)
    ) {
      continue
    }

    const legacy = parseLegacyIssueFooter(issue.body)
    if (!legacy || legacy.platform !== expectedOriginPlatform) {
      continue
    }

    const matchedOrigin = originByNumber.get(legacy.id)
    if (matchedOrigin?.confidential) {
      continue
    }
    const originIssue: Issue = matchedOrigin ?? {
      ...issue,
      number: legacy.id,
      body: legacy.cleanBody,
    }

    const fallbackStamp = `${closeUnclosedCodeFence(legacy.cleanBody)}\n${formatSyncMeta(
      {
        platform: expectedOriginPlatform,
        type: 'issue',
        id: legacy.id,
      },
    )}`

    let migratedBody = fallbackStamp
    try {
      migratedBody = await formatV2Body(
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
      // Stamp in memory even on transient failure so this run pairs instead of
      // creating a duplicate; the next run fetches the unmarked issue and retries.
      issue.body = migratedBody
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
 * `gitsync:meta` on strict 1-to-1 (title + sourceBranch + targetBranch) matches,
 * excluding sources already referenced by a marked target PR.
 */
export async function migrateLegacyPullRequests(
  target: GitHubClient | GitLabClient,
  sourcePRs: PullRequest[],
  targetPRs: PullRequest[],
  sourcePlatform: SyncPlatform,
): Promise<number> {
  const alreadyReferencedSourceIds = new Set<number>()
  const unmarkedTargets: PullRequest[] = []

  for (const targetPR of targetPRs) {
    const metas = extractAllSyncMeta(targetPR.description)
    if (metas.length > 0) {
      for (const meta of metas) {
        if (meta.type === 'pr' && meta.platform === sourcePlatform) {
          alreadyReferencedSourceIds.add(meta.id)
        }
      }
      continue
    }
    if (targetPR.number !== undefined) {
      unmarkedTargets.push(targetPR)
    }
  }

  if (unmarkedTargets.length === 0) {
    return 0
  }

  const makeKey = (pr: PullRequest) =>
    `${pr.title}\0${pr.sourceBranch}\0${pr.targetBranch}`

  const sourcesByKey = new Map<string, PullRequest[]>()
  for (const src of sourcePRs) {
    if (
      src.number === undefined ||
      hasAnySyncMeta(src.description) ||
      alreadyReferencedSourceIds.has(src.number)
    ) {
      continue
    }
    const key = makeKey(src)
    const list = sourcesByKey.get(key) ?? []
    list.push(src)
    sourcesByKey.set(key, list)
  }

  const targetsByKey = new Map<string, PullRequest[]>()
  for (const tgt of unmarkedTargets) {
    const key = makeKey(tgt)
    const list = targetsByKey.get(key) ?? []
    list.push(tgt)
    targetsByKey.set(key, list)
  }

  const pairsToMigrate: Array<{
    sourcePR: PullRequest
    targetPR: PullRequest
  }> = []
  for (const [key, targets] of targetsByKey.entries()) {
    const sources = sourcesByKey.get(key)
    if (targets.length === 1 && sources?.length === 1) {
      pairsToMigrate.push({ sourcePR: sources[0]!, targetPR: targets[0]! })
    }
  }

  let migrated = 0
  for (const { sourcePR, targetPR } of pairsToMigrate) {
    const marker = formatSyncMeta({
      platform: sourcePlatform,
      type: 'pr',
      id: sourcePR.number!,
    })
    const safeDesc = closeUnclosedCodeFence(targetPR.description || '')
    const migratedDescription = safeDesc ? `${safeDesc}\n\n${marker}` : marker

    try {
      await target.updatePullRequestDescription(
        targetPR.number!,
        migratedDescription,
      )
      targetPR.description = migratedDescription
      migrated++
    } catch (error) {
      // Stamp in memory so this run pairs without creating a duplicate;
      // next run fetches the unmarked PR and retries persistence.
      targetPR.description = migratedDescription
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
  const safeBaseBody =
    client instanceof GitLabClient
      ? CommentFormatter.neutralizeGitLabQuickActions(comment.body)
      : comment.body
  const migratedBody = `${closeUnclosedCodeFence(safeBaseBody)}\n${marker}`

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
    // Stamp in memory so this run does not re-post a duplicate comment;
    // next run fetches the unmarked comment and retries persistence.
    comment.body = migratedBody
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
 * Supports both URL-linked legacy comments and strict 1-to-1 link-free comments.
 */
const MINIMAL_ATTRIBUTION_SUFFIX_REGEX = /(?:^|\n\n)— @[^\n]+$/

async function migrateLinkFreeCommentSide(params: {
  ownerClient: GitHubClient | GitLabClient
  originClient: GitHubClient | GitLabClient
  entityType: 'issue' | 'pr'
  ownerEntityNumber: number
  originEntityNumber: number
  ownerComments: Comment[]
  originComments: Comment[]
  expectedOriginPlatform: SyncPlatform
  originFormatOptions: CommentSyncOptions
  alreadyClaimedOriginIds: Set<number>
}): Promise<number> {
  const {
    ownerClient,
    originClient,
    entityType,
    ownerEntityNumber,
    originEntityNumber,
    ownerComments,
    originComments,
    expectedOriginPlatform,
    originFormatOptions,
    alreadyClaimedOriginIds,
  } = params

  const allowMinimalAttribution =
    originFormatOptions.attribution.format === 'minimal' &&
    originFormatOptions.attribution.includeAuthor

  const candidateOwnerComments: Array<{ comment: Comment; key: string }> = []
  for (const comment of ownerComments) {
    if (hasAnySyncMeta(comment.body)) continue
    const legacyPlatform = detectLegacyCommentPlatform(comment.body)
    if (
      legacyPlatform === expectedOriginPlatform &&
      extractLegacyCommentId(comment.body) !== null
    ) {
      continue
    }
    const normalizedKey = normalizeLegacyCommentText(comment.body)
    const isEligible =
      legacyPlatform === expectedOriginPlatform ||
      (allowMinimalAttribution &&
        legacyPlatform === null &&
        MINIMAL_ATTRIBUTION_SUFFIX_REGEX.test(normalizedKey))
    if (!isEligible) continue
    candidateOwnerComments.push({ comment, key: normalizedKey })
  }

  if (candidateOwnerComments.length === 0) {
    return 0
  }

  const originIndex = buildLinkFreeCandidateIndex(
    originComments,
    originClient,
    originEntityNumber,
    originFormatOptions,
  )

  // Build bipartite (ownerComment <-> originId) edges before stamping so matching
  // is order-independent and fails closed whenever either side has multiple candidates.
  const matchedOriginByComment = new Map<Comment, number>()
  const claimantsByOriginId = new Map<number, Comment[]>()

  for (const { comment, key } of candidateOwnerComments) {
    const rawOriginIds = originIndex.get(key) ?? []
    if (rawOriginIds.length !== 1) continue
    const originId = rawOriginIds[0]!
    if (alreadyClaimedOriginIds.has(originId)) continue

    matchedOriginByComment.set(comment, originId)
    const claimants = claimantsByOriginId.get(originId) ?? []
    claimants.push(comment)
    claimantsByOriginId.set(originId, claimants)
  }

  let migrated = 0
  for (const [comment, originId] of matchedOriginByComment.entries()) {
    const claimants = claimantsByOriginId.get(originId)
    if (!claimants || claimants.length !== 1) continue
    alreadyClaimedOriginIds.add(originId)
    if (
      await stampCommentMeta(
        ownerClient,
        entityType,
        ownerEntityNumber,
        comment,
        expectedOriginPlatform,
        originId,
      )
    ) {
      migrated++
    }
  }

  return migrated
}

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
  commentSyncOptions?: CommentSyncOptions
  reverseCommentSyncOptions?: CommentSyncOptions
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
    commentSyncOptions,
    reverseCommentSyncOptions,
  } = params

  let migrated = 0

  const alreadyClaimedSourceIds = new Set<number>()
  for (const comment of targetComments) {
    for (const meta of extractAllSyncMeta(comment.body)) {
      if (meta.type === 'comment' && meta.platform === sourcePlatform) {
        alreadyClaimedSourceIds.add(meta.id)
      }
    }
  }

  const urlMigratedTargets: Array<{ comment: Comment; sourceId: number }> = []
  for (const comment of targetComments) {
    if (hasAnySyncMeta(comment.body)) continue
    const legacyPlatform = detectLegacyCommentPlatform(comment.body)
    if (legacyPlatform !== sourcePlatform) continue

    const sourceId = extractLegacyCommentId(comment.body)
    if (sourceId !== null) {
      urlMigratedTargets.push({ comment, sourceId })
      alreadyClaimedSourceIds.add(sourceId)
    }
  }

  for (const { comment, sourceId } of urlMigratedTargets) {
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

  if (commentSyncOptions) {
    migrated += await migrateLinkFreeCommentSide({
      ownerClient: target,
      originClient: source,
      entityType,
      ownerEntityNumber: targetEntityNumber,
      originEntityNumber: sourceEntityNumber ?? targetEntityNumber,
      ownerComments: targetComments,
      originComments: sourceComments,
      expectedOriginPlatform: sourcePlatform,
      originFormatOptions: commentSyncOptions,
      alreadyClaimedOriginIds: alreadyClaimedSourceIds,
    })
  }

  if (sourceEntityNumber !== undefined) {
    const alreadyClaimedTargetIds = new Set<number>()
    for (const comment of sourceComments) {
      for (const meta of extractAllSyncMeta(comment.body)) {
        if (meta.type === 'comment' && meta.platform === targetPlatform) {
          alreadyClaimedTargetIds.add(meta.id)
        }
      }
    }

    const urlMigratedSources: Array<{ comment: Comment; originId: number }> = []
    for (const comment of sourceComments) {
      if (hasAnySyncMeta(comment.body)) continue
      const legacyPlatform = detectLegacyCommentPlatform(comment.body)
      if (legacyPlatform !== targetPlatform) continue

      const originId = extractLegacyCommentId(comment.body)
      if (originId !== null) {
        urlMigratedSources.push({ comment, originId })
        alreadyClaimedTargetIds.add(originId)
      }
    }

    for (const { comment, originId } of urlMigratedSources) {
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

    if (reverseCommentSyncOptions) {
      migrated += await migrateLinkFreeCommentSide({
        ownerClient: source,
        originClient: target,
        entityType,
        ownerEntityNumber: sourceEntityNumber,
        originEntityNumber: targetEntityNumber,
        ownerComments: sourceComments,
        originComments: targetComments,
        expectedOriginPlatform: targetPlatform,
        originFormatOptions: reverseCommentSyncOptions,
        alreadyClaimedOriginIds: alreadyClaimedTargetIds,
      })
    }
  }

  return migrated
}
