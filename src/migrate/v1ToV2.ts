import { createLogger } from '../utils/logger'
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

const log = createLogger('migrate')

const LEGACY_ISSUE_FOOTER_REGEX =
  /^[ \t]*---[ \t]*(?:\r\n|[\r\n\u2028\u2029])+\*\*(?:[^\r\n\u2028\u2029]*[ \t])?Synced from (GitHub|GitLab)\*\*(?=(?:\r\n|[\r\n\u2028\u2029])+(?:-[ \t]+\*\*(?:Original Issue|Repository|Platform)\*\*:|>[ \t]*(?:\u{1F4AC}[ \t]*)?\*\*Note\*\*:))(?:(?:\r\n|[\r\n\u2028\u2029])+-[ \t]+\*\*(?:Original Issue|Repository|Platform)\*\*:[^\r\n\u2028\u2029]*){0,3}(?:(?:\r\n|[\r\n\u2028\u2029])+>[ \t]*(?:\u{1F4AC}[ \t]*)?\*\*Note\*\*:[^\r\n\u2028\u2029]*)?/gimu

const LEGACY_ORIGINAL_ISSUE_LINK_REGEX =
  /-\s+\*\*Original Issue\*\*:\s*\[[^\]]*\]\(([^)]+)\)/i

const LEGACY_COMMENT_HEADER_REGEXES = [
  /^\*\*(?:\u{1F4AC} )?Comment by @[^*\n]+ on (GitHub|GitLab)\*\*/u,
  /^\*\*@[^*\n]+\*\* \((GitHub|GitLab)\): /,
  /(?:^|\r?\n)[ \t]*---[ \t]*\r?\n[ \t]*\*Synced from (GitHub|GitLab) on \d{4}-\d{2}-\d{2}\*[ \t]*(?:\r?\n[ \t]*)*$/,
]

const LEGACY_GITHUB_COMMENT_URL_REGEX =
  /https?:\/\/[^\s)>"']+\/(?:issues|pull)\/\d+#issuecomment-(\d+)(?![\dA-Za-z_-])/i

const LEGACY_GITLAB_COMMENT_URL_REGEX =
  /https?:\/\/[^\s)>"']+\/(?:-\/)?(?:issues|merge_requests)\/\d+#note_(\d+)(?![\dA-Za-z_-])/i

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

function extractLegacyCommentId(
  body: string,
  expectedOriginPlatform: SyncPlatform,
): number | null {
  const masked = maskMarkdownCode(body)
  const regex =
    expectedOriginPlatform === 'github'
      ? LEGACY_GITHUB_COMMENT_URL_REGEX
      : LEGACY_GITLAB_COMMENT_URL_REGEX
  const match = masked.match(regex)
  if (!match?.[1]) return null
  const id = Number.parseInt(match[1], 10)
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
      log.warning(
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
    log.info(`Migrated ${migrated} legacy v1 issue(s) to v2 metadata format`)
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
      log.warning(
        `Failed to migrate legacy target PR #${targetPR.number}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
  }

  if (migrated > 0) {
    log.info(`Migrated ${migrated} legacy v1 PR(s) to v2 metadata format`)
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
    log.warning(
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

export interface CommentMigrationResult {
  migratedCount: number
  quarantinedSourceIds: Set<number>
  quarantinedTargetIds: Set<number>
  skipSync: boolean
}

type Side = 'source' | 'target'
type ClaimKind = 'existing' | 'url' | 'linkfree'

interface ClaimEdge {
  ownerSide: Side
  ownerIdx: number
  originSide: Side
  originId: number
  kind: ClaimKind
}

function collectLinkFreeEdges(params: {
  ownerSide: Side
  originSide: Side
  originClient: GitHubClient | GitLabClient
  originEntityNumber: number
  ownerComments: Comment[]
  originComments: Comment[]
  expectedOriginPlatform: SyncPlatform
  originFormatOptions: CommentSyncOptions
  urlClaimedOwnerIndices: Set<number>
}): ClaimEdge[] {
  const {
    ownerSide,
    originSide,
    originClient,
    originEntityNumber,
    ownerComments,
    originComments,
    expectedOriginPlatform,
    originFormatOptions,
    urlClaimedOwnerIndices,
  } = params

  const allowMinimalAttribution =
    originFormatOptions.attribution.format === 'minimal' &&
    originFormatOptions.attribution.includeAuthor

  const candidates: Array<{ ownerIdx: number; key: string }> = []
  for (let i = 0; i < ownerComments.length; i++) {
    const comment = ownerComments[i]!
    if (hasAnySyncMeta(comment.body)) continue
    if (urlClaimedOwnerIndices.has(i)) continue
    const legacyPlatform = detectLegacyCommentPlatform(comment.body)
    const normalizedKey = normalizeLegacyCommentText(comment.body)
    const isEligible =
      legacyPlatform === expectedOriginPlatform ||
      (allowMinimalAttribution &&
        legacyPlatform === null &&
        MINIMAL_ATTRIBUTION_SUFFIX_REGEX.test(normalizedKey))
    if (!isEligible) continue
    candidates.push({ ownerIdx: i, key: normalizedKey })
  }

  if (candidates.length === 0) {
    return []
  }

  const originIndex = buildLinkFreeCandidateIndex(
    originComments,
    originClient,
    originEntityNumber,
    originFormatOptions,
  )

  const edges: ClaimEdge[] = []
  for (const { ownerIdx, key } of candidates) {
    const rawOriginIds = originIndex.get(key) ?? []
    for (const originId of rawOriginIds) {
      edges.push({
        ownerSide,
        ownerIdx,
        originSide,
        originId,
        kind: 'linkfree',
      })
    }
  }
  return edges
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
}): Promise<CommentMigrationResult> {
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

  const commentsBySide: Record<Side, Comment[]> = {
    source: sourceComments,
    target: targetComments,
  }

  // Canonical graph node key:
  // - comments with a numeric id map to `${side}:id:${id}` so owner and origin
  //   references to the same comment share one node.
  // - comments without an id map to `${side}:idx:${index}`.
  const ownerNodeKey = (side: Side, idx: number): string => {
    const comment = commentsBySide[side][idx]!
    return comment.id !== undefined
      ? `${side}:id:${comment.id}`
      : `${side}:idx:${idx}`
  }
  const originNodeKey = (side: Side, id: number): string => `${side}:id:${id}`

  const allEdges: ClaimEdge[] = []

  // 1. Target-side existing markers & URL claims (target -> source)
  const targetUrlClaimedIndices = new Set<number>()
  for (let i = 0; i < targetComments.length; i++) {
    const comment = targetComments[i]!
    const metas = extractAllSyncMeta(comment.body)
    if (metas.length > 0) {
      for (const meta of metas) {
        if (meta.type === 'comment' && meta.platform === sourcePlatform) {
          allEdges.push({
            ownerSide: 'target',
            ownerIdx: i,
            originSide: 'source',
            originId: meta.id,
            kind: 'existing',
          })
        }
      }
      continue
    }
    const legacyPlatform = detectLegacyCommentPlatform(comment.body)
    if (legacyPlatform !== sourcePlatform) continue
    const sourceId = extractLegacyCommentId(comment.body, sourcePlatform)
    if (sourceId !== null) {
      targetUrlClaimedIndices.add(i)
      allEdges.push({
        ownerSide: 'target',
        ownerIdx: i,
        originSide: 'source',
        originId: sourceId,
        kind: 'url',
      })
    }
  }

  // 2. Target-side link-free candidates (target -> source)
  if (commentSyncOptions) {
    allEdges.push(
      ...collectLinkFreeEdges({
        ownerSide: 'target',
        originSide: 'source',
        originClient: source,
        originEntityNumber: sourceEntityNumber ?? targetEntityNumber,
        ownerComments: targetComments,
        originComments: sourceComments,
        expectedOriginPlatform: sourcePlatform,
        originFormatOptions: commentSyncOptions,
        urlClaimedOwnerIndices: targetUrlClaimedIndices,
      }),
    )
  }

  // 3. Source-side existing markers, URL claims & link-free candidates (source -> target)
  const sourceUrlClaimedIndices = new Set<number>()
  if (sourceEntityNumber !== undefined) {
    for (let i = 0; i < sourceComments.length; i++) {
      const comment = sourceComments[i]!
      const metas = extractAllSyncMeta(comment.body)
      if (metas.length > 0) {
        for (const meta of metas) {
          if (meta.type === 'comment' && meta.platform === targetPlatform) {
            allEdges.push({
              ownerSide: 'source',
              ownerIdx: i,
              originSide: 'target',
              originId: meta.id,
              kind: 'existing',
            })
          }
        }
        continue
      }
      const legacyPlatform = detectLegacyCommentPlatform(comment.body)
      if (legacyPlatform !== targetPlatform) continue
      const targetId = extractLegacyCommentId(comment.body, targetPlatform)
      if (targetId !== null) {
        sourceUrlClaimedIndices.add(i)
        allEdges.push({
          ownerSide: 'source',
          ownerIdx: i,
          originSide: 'target',
          originId: targetId,
          kind: 'url',
        })
      }
    }

    if (reverseCommentSyncOptions) {
      allEdges.push(
        ...collectLinkFreeEdges({
          ownerSide: 'source',
          originSide: 'target',
          originClient: target,
          originEntityNumber: targetEntityNumber,
          ownerComments: sourceComments,
          originComments: targetComments,
          expectedOriginPlatform: targetPlatform,
          originFormatOptions: reverseCommentSyncOptions,
          urlClaimedOwnerIndices: sourceUrlClaimedIndices,
        }),
      )
    }
  }

  // 4. Joint conflict detection across ALL claim types and BOTH directions before stamping
  const outgoingOriginsByOwner = new Map<string, Set<string>>()
  const incomingOwnersByOrigin = new Map<string, Set<string>>()
  const adjacency = new Map<string, Set<string>>()

  const addAdj = (a: string, b: string) => {
    const setA = adjacency.get(a) ?? new Set<string>()
    setA.add(b)
    adjacency.set(a, setA)
    const setB = adjacency.get(b) ?? new Set<string>()
    setB.add(a)
    adjacency.set(b, setB)
  }

  for (const edge of allEdges) {
    const ownerKey = ownerNodeKey(edge.ownerSide, edge.ownerIdx)
    const originKey = originNodeKey(edge.originSide, edge.originId)

    const out = outgoingOriginsByOwner.get(ownerKey) ?? new Set<string>()
    out.add(originKey)
    outgoingOriginsByOwner.set(ownerKey, out)

    const inc = incomingOwnersByOrigin.get(originKey) ?? new Set<string>()
    inc.add(ownerKey)
    incomingOwnersByOrigin.set(originKey, inc)

    addAdj(ownerKey, originKey)
  }

  const conflictSeeds = new Set<string>()
  for (const [ownerKey, origins] of outgoingOriginsByOwner.entries()) {
    if (origins.size > 1) {
      conflictSeeds.add(ownerKey)
    }
    // Cross-direction role conflict: same comment is both mirror and claimed origin
    if (incomingOwnersByOrigin.has(ownerKey)) {
      conflictSeeds.add(ownerKey)
    }
  }
  for (const [originKey, owners] of incomingOwnersByOrigin.entries()) {
    if (owners.size > 1) {
      conflictSeeds.add(originKey)
    }
  }

  // Expand every conflict seed to its full connected component so neither
  // side stamps or re-posts any comment participating in the conflict.
  const quarantinedNodes = new Set<string>()
  const queue = Array.from(conflictSeeds)
  for (const seed of queue) {
    quarantinedNodes.add(seed)
  }
  while (queue.length > 0) {
    const curr = queue.shift()!
    for (const neighbor of adjacency.get(curr) ?? []) {
      if (!quarantinedNodes.has(neighbor)) {
        quarantinedNodes.add(neighbor)
        queue.push(neighbor)
      }
    }
  }

  const quarantinedSourceIds = new Set<number>()
  const quarantinedTargetIds = new Set<number>()
  let skipSync = false

  const recordQuarantinedNode = (nodeKey: string) => {
    const [side, kind, rawVal] = nodeKey.split(':')
    if (kind === 'id') {
      const id = Number.parseInt(rawVal!, 10)
      if (Number.isFinite(id)) {
        if (side === 'source') {
          quarantinedSourceIds.add(id)
        } else {
          quarantinedTargetIds.add(id)
        }
      }
    } else {
      // Conflicted comment lacks a stable numeric ID: conservatively skip entity sync.
      skipSync = true
    }
  }

  for (const nodeKey of quarantinedNodes) {
    recordQuarantinedNode(nodeKey)
  }

  // 5. Stamp only non-quarantined URL & link-free edges
  let migratedCount = 0
  for (const edge of allEdges) {
    if (edge.kind === 'existing') continue
    const ownerKey = ownerNodeKey(edge.ownerSide, edge.ownerIdx)
    const originKey = originNodeKey(edge.originSide, edge.originId)
    if (quarantinedNodes.has(ownerKey) || quarantinedNodes.has(originKey)) {
      continue
    }

    const ownerComment = commentsBySide[edge.ownerSide][edge.ownerIdx]!
    const ownerClient = edge.ownerSide === 'target' ? target : source
    const ownerEntityNumber =
      edge.ownerSide === 'target' ? targetEntityNumber : sourceEntityNumber!
    const expectedOriginPlatform =
      edge.originSide === 'source' ? sourcePlatform : targetPlatform

    const stamped = await stampCommentMeta(
      ownerClient,
      entityType,
      ownerEntityNumber,
      ownerComment,
      expectedOriginPlatform,
      edge.originId,
    )
    if (stamped) {
      migratedCount++
    } else {
      // Failed stamp (or missing comment.id): quarantine both endpoints for this run
      // so neither side re-posts a duplicate while leaving in-memory body truthful.
      recordQuarantinedNode(ownerKey)
      recordQuarantinedNode(originKey)
    }
  }

  if (
    quarantinedSourceIds.size > 0 ||
    quarantinedTargetIds.size > 0 ||
    skipSync
  ) {
    log.warning(
      `Quarantined ambiguous legacy comment migration on ${entityType} #${targetEntityNumber} (sourceIds=[${Array.from(quarantinedSourceIds).join(',')}], targetIds=[${Array.from(quarantinedTargetIds).join(',')}], skipSync=${skipSync})`,
    )
  }

  return {
    migratedCount,
    quarantinedSourceIds,
    quarantinedTargetIds,
    skipSync,
  }
}
