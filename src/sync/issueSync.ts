import { createLogger } from '../utils/logger'

import { Issue, IssueComparison, Comment } from '../../types'
import { GitHubClient } from '../structures/GitHub'
import { GitLabClient } from '../structures/GitLab'
import { CommentFormatter, getCommentSyncOptions } from '../utils/commentUtils'
import { LabelHelper } from '../utils/labelsUtils'
import {
  closeUnclosedCodeFence,
  extractAllSyncMeta,
  formatSyncMeta,
  collectAmbiguousSyncMetaIds,
  hasAnySyncMeta,
  normalizeSyncedBody,
  parseSyncMeta,
  stripSyncFooter,
  SyncPlatform,
  wrapSyncFooter,
} from '../utils/syncMetadata'
import {
  isLegacyMirroredComment,
  migrateLegacyComments,
  migrateLegacyIssues,
} from '../migrate/v1ToV2'

const log = createLogger('issues')

function findMatchingTargetIssue(
  sourceIssue: Issue,
  targetIssues: Issue[],
  sourcePlatform?: SyncPlatform,
  targetPlatform?: SyncPlatform,
  allowReverseMeta = false,
): Issue | undefined {
  // Prefer hidden sync metadata match when source number is known
  if (sourceIssue.number !== undefined) {
    const byMeta = targetIssues.find(targetIssue => {
      const meta = parseSyncMeta(targetIssue.body)
      return (
        meta?.type === 'issue' &&
        meta.id === sourceIssue.number &&
        (!sourcePlatform || meta.platform === sourcePlatform)
      )
    })
    if (byMeta) return byMeta
  }

  // Reverse metadata match: only allowed when bidirectional issue sync is enabled,
  // never selects a target that already carries a gitsync:meta marker, and requires
  // title or non-empty normalized body corroboration to block unrelated overwrites.
  const sourceMeta = parseSyncMeta(sourceIssue.body)
  if (
    allowReverseMeta &&
    sourceMeta?.type === 'issue' &&
    (!targetPlatform || sourceMeta.platform === targetPlatform)
  ) {
    const cleanSourceBody = normalizeSyncedBody(sourceIssue.body)
    return targetIssues.find(targetIssue => {
      if (
        targetIssue.number !== sourceMeta.id ||
        hasAnySyncMeta(targetIssue.body)
      ) {
        return false
      }
      if (targetIssue.title === sourceIssue.title) {
        return true
      }
      return (
        cleanSourceBody.length > 0 &&
        cleanSourceBody === normalizeSyncedBody(targetIssue.body)
      )
    })
  }

  return undefined
}

/**
 * Strict pairing matcher for comment-only sync.
 * Refuses bare title-only matches and uncorroborated source markers so
 * unrelated threads cannot receive mirrored comments.
 */
export function compareIssues(
  sourceIssues: Issue[],
  targetIssues: Issue[],
  sourcePlatform?: SyncPlatform,
  targetPlatform?: SyncPlatform,
  options?: { allowReverseMeta?: boolean },
): IssueComparison[] {
  const comparisons: IssueComparison[] = []
  const allowReverseMeta = options?.allowReverseMeta ?? false
  const ambiguousTargetIds = collectAmbiguousSyncMetaIds(
    targetIssues.map(target => target.body),
    sourcePlatform,
    'issue',
  )

  for (const sourceIssue of sourceIssues) {
    if (sourceIssue.confidential) {
      comparisons.push({
        sourceIssue,
        action: 'skip',
      })
      continue
    }

    const targetIssue = findMatchingTargetIssue(
      sourceIssue,
      targetIssues,
      sourcePlatform,
      targetPlatform,
      allowReverseMeta,
    )

    if (!targetIssue) {
      const sourceMeta = parseSyncMeta(sourceIssue.body)
      const hasAmbiguousTarget =
        sourceIssue.number !== undefined &&
        ambiguousTargetIds.has(sourceIssue.number)
      if (
        hasAmbiguousTarget ||
        (sourceMeta?.type === 'issue' &&
          targetPlatform &&
          sourceMeta.platform === targetPlatform) ||
        (!sourceMeta && hasAnySyncMeta(sourceIssue.body, 'issue'))
      ) {
        comparisons.push({
          sourceIssue,
          action: 'skip',
        })
        continue
      }
      comparisons.push({
        sourceIssue,
        action: 'create',
      })
      continue
    }

    if (targetIssue.confidential) {
      comparisons.push({
        sourceIssue,
        targetIssue,
        action: 'skip',
      })
      continue
    }

    const cleanSourceBody = normalizeSyncedBody(sourceIssue.body)
    const cleanTargetBody = normalizeSyncedBody(targetIssue.body)

    const needsUpdate =
      sourceIssue.title !== targetIssue.title ||
      cleanSourceBody !== cleanTargetBody ||
      !LabelHelper.areLabelsEqual(sourceIssue.labels, targetIssue.labels) ||
      sourceIssue.state !== targetIssue.state

    comparisons.push({
      sourceIssue,
      targetIssue,
      action: needsUpdate ? 'update' : 'skip',
    })
  }

  return comparisons
}

export async function prepareSourceLink(
  sourceClient: GitHubClient | GitLabClient,
  sourceIssue: Issue,
): Promise<string> {
  const repoInfo = await sourceClient.getRepoInfo()
  const isGitHub = sourceClient instanceof GitHubClient
  const platformLabel = isGitHub ? 'GitHub' : 'GitLab'
  const platformKey: SyncPlatform = isGitHub ? 'github' : 'gitlab'
  const issuePath = isGitHub ? 'issues' : '-/issues'
  const metaMarker =
    sourceIssue.number !== undefined
      ? `\n${formatSyncMeta({ platform: platformKey, type: 'issue', id: sourceIssue.number })}`
      : ''

  return wrapSyncFooter(`---

**Synced from ${platformLabel}**
- **Original Issue**: [${sourceIssue.title}](${repoInfo.url}/${issuePath}/${sourceIssue.number})
- **Repository**: [${repoInfo.owner}/${repoInfo.repo}](${repoInfo.url})
- **Platform**: ${platformLabel}

> **Note**: For the complete discussion history and comments, please refer to the original issue above.${metaMarker}`)
}

function buildSyncedIssueBody(
  rawSourceBody: string,
  sourceLink: string,
): string {
  const cleanBody = closeUnclosedCodeFence(stripSyncFooter(rawSourceBody))
  return cleanBody ? `${cleanBody}\n\n${sourceLink}` : sourceLink
}

export async function syncIssues(
  source: GitHubClient | GitLabClient,
  target: GitHubClient | GitLabClient,
): Promise<void> {
  try {
    const sourceIssues = await source.syncIssues()
    const targetIssues = await target.syncIssues({ includeComments: false })

    const sourcePlatform: SyncPlatform =
      source instanceof GitHubClient ? 'github' : 'gitlab'
    const targetPlatform: SyncPlatform =
      sourcePlatform === 'github' ? 'gitlab' : 'github'
    const allowReverseMeta = Boolean(
      source.config.github.sync?.issues.enabled &&
      source.config.gitlab.sync?.issues.enabled,
    )

    await migrateLegacyIssues({
      source,
      target,
      sourceIssues,
      targetIssues,
      sourcePlatform,
      targetPlatform,
      allowReverseMeta,
      formatV2Body: async (originClient, cleanBody, originIssue) => {
        const sourceLink = await prepareSourceLink(originClient, originIssue)
        return buildSyncedIssueBody(cleanBody, sourceLink)
      },
    })

    const issueComparisons = compareIssues(
      sourceIssues,
      targetIssues,
      sourcePlatform,
      targetPlatform,
      { allowReverseMeta },
    )

    logSyncPlan(issueComparisons)
    const commentSyncOptions = getCommentSyncOptions(
      source.config,
      'issues',
      sourcePlatform,
    )

    const hasEntityActions = issueComparisons.some(c => c.action !== 'skip')
    if (!hasEntityActions && !commentSyncOptions.enabled) {
      log.debug('issue sync pass finished')
      return
    }

    await log.group('operations', async () => {
      for (const comparison of issueComparisons) {
        try {
          switch (comparison.action) {
            case 'create': {
              log.info(`creating issue "${comparison.sourceIssue.title}"`)
              const sourceLink = await prepareSourceLink(
                source,
                comparison.sourceIssue,
              )
              const issueToCreate: Issue = {
                ...comparison.sourceIssue,
                body: buildSyncedIssueBody(
                  comparison.sourceIssue.body,
                  sourceLink,
                ),
              }
              const createdTargetNumber = await createIssue(target, {
                sourceIssue: issueToCreate,
                action: 'create',
              })

              if (
                commentSyncOptions.enabled &&
                createdTargetNumber !== undefined &&
                comparison.sourceIssue.comments &&
                comparison.sourceIssue.comments.length > 0
              ) {
                await syncIssueComments(
                  source,
                  target,
                  comparison.sourceIssue,
                  createdTargetNumber,
                  { isNewTarget: true },
                )
              }
              break
            }
            case 'update': {
              log.info(`updating issue "${comparison.sourceIssue.title}"`)
              try {
                const sourceLink = await prepareSourceLink(
                  source,
                  comparison.sourceIssue,
                )
                const issueToUpdate: Issue = {
                  ...comparison.sourceIssue,
                  body: buildSyncedIssueBody(
                    comparison.sourceIssue.body,
                    sourceLink,
                  ),
                }
                await updateIssue(target, {
                  ...comparison,
                  sourceIssue: issueToUpdate,
                })
              } catch (updateError) {
                log.warning(
                  `Failed to update target issue #${comparison.targetIssue?.number ?? 'unknown'} ("${comparison.sourceIssue.title}"): ${
                    updateError instanceof Error
                      ? updateError.message
                      : String(updateError)
                  }`,
                )
              }

              if (
                commentSyncOptions.enabled &&
                comparison.targetIssue?.number !== undefined &&
                comparison.sourceIssue.comments &&
                comparison.sourceIssue.comments.length > 0
              ) {
                await syncIssueComments(
                  source,
                  target,
                  comparison.sourceIssue,
                  comparison.targetIssue.number,
                )
              }
              break
            }
            case 'skip': {
              log.debug(
                `Skipping issue "${comparison.sourceIssue.title}" - body/metadata already in sync`,
              )
              if (
                commentSyncOptions.enabled &&
                comparison.targetIssue?.number !== undefined &&
                comparison.sourceIssue.comments &&
                comparison.sourceIssue.comments.length > 0
              ) {
                await syncIssueComments(
                  source,
                  target,
                  comparison.sourceIssue,
                  comparison.targetIssue.number,
                )
              }
              break
            }
          }
        } catch (error) {
          log.warning(
            `Failed to process issue "${comparison.sourceIssue.title}": ${
              error instanceof Error ? error.message : String(error)
            }`,
          )
        }
      }
    })
    log.debug('issue sync pass finished')
  } catch (error) {
    log.error(
      `Issue synchronization failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    )
    throw error
  }
}

/**
 * Synchronize comments only onto already-matched target issues without
 * creating, updating, or closing parent issues.
 */
export async function syncIssueCommentsOnly(
  source: GitHubClient | GitLabClient,
  target: GitHubClient | GitLabClient,
): Promise<void> {
  const sourcePlatform: SyncPlatform =
    source instanceof GitHubClient ? 'github' : 'gitlab'
  const targetPlatform: SyncPlatform =
    sourcePlatform === 'github' ? 'gitlab' : 'github'

  const commentSyncOptions = getCommentSyncOptions(
    source.config,
    'issues',
    sourcePlatform,
  )
  if (!commentSyncOptions.enabled) {
    return
  }

  const sourceIssues = await source.syncIssues({ strict: true })
  const targetIssues = await target.syncIssues({
    includeComments: false,
    strict: true,
  })

  const targetBySourceId = new Map<number, Issue>()
  const ambiguousSourceIds = new Set<number>()
  const contestedTargetNumbers = new Set<number>()
  const targetByNumber = new Map<number, Issue>()
  for (const targetIssue of targetIssues) {
    if (targetIssue.number !== undefined) {
      targetByNumber.set(targetIssue.number, targetIssue)
    }
    const metas = extractAllSyncMeta(targetIssue.body)
    if (metas.length > 1) {
      if (targetIssue.number !== undefined) {
        contestedTargetNumbers.add(targetIssue.number)
      }
      for (const meta of metas) {
        if (meta.type === 'issue' && meta.platform === sourcePlatform) {
          const existing = targetBySourceId.get(meta.id)
          if (existing?.number !== undefined) {
            contestedTargetNumbers.add(existing.number)
          }
          targetBySourceId.delete(meta.id)
          ambiguousSourceIds.add(meta.id)
        }
      }
    } else if (metas.length === 1) {
      const meta = metas[0]!
      if (meta.type === 'issue' && meta.platform === sourcePlatform) {
        if (ambiguousSourceIds.has(meta.id)) {
          if (targetIssue.number !== undefined) {
            contestedTargetNumbers.add(targetIssue.number)
          }
          continue
        }
        if (targetBySourceId.has(meta.id)) {
          const firstTarget = targetBySourceId.get(meta.id)
          if (firstTarget?.number !== undefined) {
            contestedTargetNumbers.add(firstTarget.number)
          }
          if (targetIssue.number !== undefined) {
            contestedTargetNumbers.add(targetIssue.number)
          }
          targetBySourceId.delete(meta.id)
          ambiguousSourceIds.add(meta.id)
        } else {
          targetBySourceId.set(meta.id, targetIssue)
        }
      }
    }
  }

  const isCorroboratedIssuePair = (sourceIssue: Issue, candidate: Issue) => {
    if (candidate.title === sourceIssue.title) {
      return true
    }
    const cleanSourceBody = normalizeSyncedBody(sourceIssue.body)
    return (
      cleanSourceBody.length > 0 &&
      cleanSourceBody === normalizeSyncedBody(candidate.body)
    )
  }

  // Pass 1: Resolve all corroborated (source -> target) claims across both
  // forward and reverse paths for ALL source issues (even those with 0 comments)
  // so ambiguous multi-target or shared-target claims fail closed.
  const resolvedPairs: Array<{ sourceIssue: Issue; targetNumber: number }> = []
  const targetClaimCount = new Map<number, number>()

  for (const sourceIssue of sourceIssues) {
    const claimedTargets = new Set<number>()
    const eligibleTargets = new Set<number>()

    if (sourceIssue.number !== undefined) {
      const forwardCandidate = targetBySourceId.get(sourceIssue.number)
      if (
        forwardCandidate?.number !== undefined &&
        isCorroboratedIssuePair(sourceIssue, forwardCandidate)
      ) {
        claimedTargets.add(forwardCandidate.number)
        eligibleTargets.add(forwardCandidate.number)
      }
    }

    const sourceMeta = parseSyncMeta(sourceIssue.body)
    if (
      sourceMeta?.type === 'issue' &&
      sourceMeta.platform === targetPlatform
    ) {
      const reverseCandidate = targetByNumber.get(sourceMeta.id)
      if (
        reverseCandidate?.number !== undefined &&
        isCorroboratedIssuePair(sourceIssue, reverseCandidate)
      ) {
        claimedTargets.add(reverseCandidate.number)
        const isAmbiguousSource =
          sourceIssue.number !== undefined &&
          ambiguousSourceIds.has(sourceIssue.number)
        if (
          !isAmbiguousSource &&
          !contestedTargetNumbers.has(reverseCandidate.number) &&
          !hasAnySyncMeta(reverseCandidate.body)
        ) {
          eligibleTargets.add(reverseCandidate.number)
        }
      }
    }

    for (const targetNumber of claimedTargets) {
      targetClaimCount.set(
        targetNumber,
        (targetClaimCount.get(targetNumber) ?? 0) + 1,
      )
    }

    if (claimedTargets.size === 1 && eligibleTargets.size === 1) {
      const [targetNumber] = eligibleTargets
      resolvedPairs.push({ sourceIssue, targetNumber: targetNumber! })
    }
  }

  const uniqueTargetBySource = new Map<Issue, number>()
  for (const { sourceIssue, targetNumber } of resolvedPairs) {
    if (targetClaimCount.get(targetNumber) === 1) {
      uniqueTargetBySource.set(sourceIssue, targetNumber)
    }
  }

  await log.group('comment-only operations', async () => {
    for (const sourceIssue of sourceIssues) {
      try {
        if (
          sourceIssue.confidential ||
          !sourceIssue.comments ||
          sourceIssue.comments.length === 0
        ) {
          continue
        }

        const targetNumber = uniqueTargetBySource.get(sourceIssue)
        if (targetNumber === undefined) {
          log.debug(
            `Skipping comments for unmatched issue "${sourceIssue.title}"`,
          )
          continue
        }

        await syncIssueComments(source, target, sourceIssue, targetNumber)
      } catch (error) {
        log.warning(
          `Failed to sync comments for issue "${sourceIssue.title}": ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    }
  })
}

async function createIssue(
  target: GitHubClient | GitLabClient,
  comparison: IssueComparison,
): Promise<number | undefined> {
  return target.createIssue({
    ...comparison.sourceIssue,
    ...(comparison.sourceIssue.state !== undefined && {
      state: comparison.sourceIssue.state,
    }),
  })
}

async function updateIssue(
  target: GitHubClient | GitLabClient,
  comparison: IssueComparison,
): Promise<void> {
  if (!comparison.targetIssue?.number) return

  log.debug(
    `Updating target issue #${comparison.targetIssue.number}: ${comparison.sourceIssue.title}`,
  )

  await target.updateIssue(
    comparison.targetIssue.number,
    comparison.sourceIssue,
  )
}

/**
 * Synchronize comments from source issue onto target issue
 */
export async function syncIssueComments(
  source: GitHubClient | GitLabClient,
  target: GitHubClient | GitLabClient,
  sourceIssue: Issue,
  targetIssueNumber: number,
  options?: { isNewTarget?: boolean },
): Promise<void> {
  if (
    sourceIssue.confidential ||
    !sourceIssue.comments ||
    sourceIssue.comments.length === 0
  ) {
    return
  }

  const sourcePlatform: SyncPlatform =
    source instanceof GitHubClient ? 'github' : 'gitlab'
  const targetPlatform: SyncPlatform =
    sourcePlatform === 'github' ? 'gitlab' : 'github'
  const commentSyncOptions = getCommentSyncOptions(
    source.config,
    'issues',
    sourcePlatform,
  )
  const reverseCommentSyncOptions = getCommentSyncOptions(
    target.config,
    'issues',
    targetPlatform,
  )

  if (!commentSyncOptions.enabled) {
    return
  }

  try {
    const existingComments = options?.isNewTarget
      ? []
      : await getExistingTargetComments(target, targetIssueNumber)

    const migrationResult = await migrateLegacyComments({
      source,
      target,
      entityType: 'issue',
      sourceEntityNumber: sourceIssue.number,
      targetEntityNumber: targetIssueNumber,
      sourceComments: sourceIssue.comments,
      targetComments: existingComments,
      sourcePlatform,
      targetPlatform,
      commentSyncOptions,
      reverseCommentSyncOptions,
    })

    if (migrationResult.skipSync) {
      log.warning(
        `Skipping comment sync for issue #${targetIssueNumber} due to ambiguous legacy comment without stable ID`,
      )
      return
    }

    // Filter out comments that were already synced from another platform or quarantined (prevents echo loops)
    const nativeComments = sourceIssue.comments.filter(
      comment =>
        !CommentFormatter.isCommentSynced(comment.body) &&
        !isLegacyMirroredComment(comment.body, targetPlatform) &&
        (comment.id === undefined ||
          !migrationResult.quarantinedSourceIds.has(comment.id)),
    )

    if (nativeComments.length === 0) {
      return
    }

    log.info(
      `Syncing ${nativeComments.length} comments for issue "${sourceIssue.title}" -> target #${targetIssueNumber}`,
    )

    const ambiguousTargetCommentIds = collectAmbiguousSyncMetaIds(
      existingComments.map(comment => comment.body),
      sourcePlatform,
      'comment',
    )

    for (const sourceComment of nativeComments) {
      const formattedComment = CommentFormatter.formatSyncedComment(
        sourceComment,
        source,
        sourceIssue.number ?? targetIssueNumber,
        commentSyncOptions,
      )

      const existingComment = CommentFormatter.findExistingSyncedComment(
        sourceComment,
        existingComments,
        sourcePlatform,
      )

      if (existingComment) {
        if (
          commentSyncOptions.handleUpdates &&
          existingComment.id !== undefined &&
          CommentFormatter.needsCommentUpdate(formattedComment, existingComment)
        ) {
          await updateTargetComment(
            target,
            targetIssueNumber,
            existingComment.id,
            formattedComment,
          )
          log.debug(
            `Updated comment #${existingComment.id} on target issue #${targetIssueNumber}`,
          )
        }
      } else {
        if (
          sourceComment.id !== undefined &&
          ambiguousTargetCommentIds.has(sourceComment.id)
        ) {
          log.debug(
            `Skipping comment #${sourceComment.id} on target issue #${targetIssueNumber} due to ambiguous target sync metadata`,
          )
          continue
        }
        await createTargetComment(target, targetIssueNumber, formattedComment)
        log.debug(
          `Created comment by @${sourceComment.author} on target issue #${targetIssueNumber}`,
        )
      }
    }
  } catch (error) {
    log.warning(
      `Failed to sync comments for issue "${sourceIssue.title}": ${
        error instanceof Error ? error.message : String(error)
      }`,
    )
  }
}

async function getExistingTargetComments(
  target: GitHubClient | GitLabClient,
  issueNumber: number,
): Promise<Comment[]> {
  if (target instanceof GitHubClient) {
    return target.issue.fetchIssueCommentsStrict(issueNumber, {
      includeSourceUrl: false,
    })
  } else {
    return target.issues.fetchIssueCommentsStrict(issueNumber, {
      includeSourceUrl: false,
    })
  }
}

async function createTargetComment(
  target: GitHubClient | GitLabClient,
  issueNumber: number,
  body: string,
): Promise<void> {
  if (target instanceof GitHubClient) {
    await target.issue.createIssueComment(issueNumber, body)
  } else {
    await target.issues.createIssueComment(issueNumber, body)
  }
}

async function updateTargetComment(
  target: GitHubClient | GitLabClient,
  issueNumber: number,
  commentId: number,
  body: string,
): Promise<void> {
  if (target instanceof GitHubClient) {
    await target.issue.updateIssueComment(issueNumber, commentId, body)
  } else {
    await target.issues.updateIssueComment(issueNumber, commentId, body)
  }
}

function logSyncPlan(comparisons: IssueComparison[]): void {
  const create = comparisons.filter(c => c.action === 'create').length
  const update = comparisons.filter(c => c.action === 'update').length
  const totalActions = create + update

  if (totalActions === 0) {
    log.info('already in sync')
    return
  }

  const actions: string[] = []
  if (create > 0) actions.push(`Create ${create} issues`)
  if (update > 0) actions.push(`Update ${update} issues`)

  log.info(`plan: ${actions.join(', ').toLowerCase()}`)
}
