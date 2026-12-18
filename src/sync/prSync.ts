import { createLogger } from '../utils/logger'

import { GitHubClient } from '../structures/GitHub'
import { GitLabClient } from '../structures/GitLab'
import { Comment, PullRequest } from '../../types'
import { getCommentSyncOptions, CommentFormatter } from '../utils/commentUtils'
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
} from '../utils/syncMetadata'
import {
  isLegacyMirroredComment,
  migrateLegacyComments,
  migrateLegacyPullRequests,
} from '../migrate/v1ToV2'

const log = createLogger('prs')

function findMatchingTargetPR(
  sourcePR: PullRequest,
  targetPRs: PullRequest[],
  sourcePlatform: SyncPlatform,
  targetPlatform: SyncPlatform,
  allowReverseMeta = false,
): PullRequest | undefined {
  if (sourcePR.number !== undefined) {
    const byMeta = targetPRs.find(pr => {
      const meta = parseSyncMeta(pr.description)
      return (
        meta?.type === 'pr' &&
        meta.platform === sourcePlatform &&
        meta.id === sourcePR.number
      )
    })
    if (byMeta) return byMeta
  }

  // Reverse metadata match: only allowed when bidirectional PR sync is enabled,
  // and never selects a target that already carries a gitsync:meta marker.
  const sourceMeta = parseSyncMeta(sourcePR.description)
  if (
    allowReverseMeta &&
    sourceMeta?.type === 'pr' &&
    sourceMeta.platform === targetPlatform
  ) {
    return targetPRs.find(
      pr =>
        pr.number === sourceMeta.id &&
        !hasAnySyncMeta(pr.description) &&
        pr.sourceBranch === sourcePR.sourceBranch &&
        pr.targetBranch === sourcePR.targetBranch,
    )
  }

  return undefined
}

/**
 * Strict pairing matcher for PR comment-only sync.
 * Refuses bare title-only matches and uncorroborated source markers so
 * unrelated pull requests cannot receive mirrored comments.
 */
function buildSyncedPRDescription(
  sourcePR: PullRequest,
  sourcePlatform: SyncPlatform,
): string {
  const cleanDescription = closeUnclosedCodeFence(
    stripSyncFooter(sourcePR.description),
  )
  if (sourcePR.number === undefined) {
    return cleanDescription
  }
  const marker = formatSyncMeta({
    platform: sourcePlatform,
    type: 'pr',
    id: sourcePR.number,
  })
  return cleanDescription ? `${cleanDescription}\n\n${marker}` : marker
}

function logSyncPlan(
  sourcePRs: PullRequest[],
  targetPRs: PullRequest[],
  sourcePlatform: SyncPlatform,
  targetPlatform: SyncPlatform,
  allowReverseMeta: boolean,
): void {
  const toCreate = sourcePRs.filter(
    sourcePR =>
      !findMatchingTargetPR(
        sourcePR,
        targetPRs,
        sourcePlatform,
        targetPlatform,
        allowReverseMeta,
      ),
  ).length
  const toUpdate = sourcePRs.filter(sourcePR => {
    const targetPR = findMatchingTargetPR(
      sourcePR,
      targetPRs,
      sourcePlatform,
      targetPlatform,
      allowReverseMeta,
    )
    return targetPR && needsUpdate(sourcePR, targetPR)
  }).length
  const toClose = sourcePRs.filter(sourcePR => {
    const targetPR = findMatchingTargetPR(
      sourcePR,
      targetPRs,
      sourcePlatform,
      targetPlatform,
      allowReverseMeta,
    )
    return (
      targetPR &&
      (sourcePR.state === 'closed' || sourcePR.state === 'merged') &&
      targetPR.state === 'open'
    )
  }).length

  const totalActions = toCreate + toUpdate + toClose

  if (totalActions === 0) {
    log.info('already in sync')
    return
  }

  const actions: string[] = []
  if (toCreate > 0) actions.push(`Create ${toCreate} PRs`)
  if (toUpdate > 0) actions.push(`Update ${toUpdate} PRs`)
  if (toClose > 0) actions.push(`Close ${toClose} PRs`)

  log.info(`plan: ${actions.join(', ').toLowerCase()}`)
}

export async function syncPullRequests(
  source: GitHubClient | GitLabClient,
  target: GitHubClient | GitLabClient,
) {
  try {
    const sourcePRs = await source.syncPullRequests()
    const targetPRs = await target.syncPullRequests({ includeComments: false })

    const sourcePlatform: SyncPlatform =
      source instanceof GitHubClient ? 'github' : 'gitlab'
    const targetPlatform: SyncPlatform =
      sourcePlatform === 'github' ? 'gitlab' : 'github'
    const allowReverseMeta = Boolean(
      source.config.github.sync?.pullRequests.enabled &&
      source.config.gitlab.sync?.pullRequests.enabled,
    )

    await migrateLegacyPullRequests(
      target,
      sourcePRs,
      targetPRs,
      sourcePlatform,
    )

    logSyncPlan(
      sourcePRs,
      targetPRs,
      sourcePlatform,
      targetPlatform,
      allowReverseMeta,
    )

    const commentSyncOptions = getCommentSyncOptions(
      source.config,
      'pullRequests',
      sourcePlatform,
    )

    const hasEntityActions = sourcePRs.some(sourcePR => {
      const targetPR = findMatchingTargetPR(
        sourcePR,
        targetPRs,
        sourcePlatform,
        targetPlatform,
        allowReverseMeta,
      )
      return (
        !targetPR ||
        needsUpdate(sourcePR, targetPR) ||
        ((sourcePR.state === 'closed' || sourcePR.state === 'merged') &&
          targetPR.state === 'open')
      )
    })

    if (!hasEntityActions && !commentSyncOptions.enabled) {
      return sourcePRs
    }

    await log.group('operations', async () => {
      const ambiguousTargetPRIds = collectAmbiguousSyncMetaIds(
        targetPRs.map(target => target.description),
        sourcePlatform,
        'pr',
      )

      for (const sourcePR of sourcePRs) {
        try {
          const targetPR = findMatchingTargetPR(
            sourcePR,
            targetPRs,
            sourcePlatform,
            targetPlatform,
            allowReverseMeta,
          )

          if (!targetPR) {
            const hasAmbiguousTarget =
              sourcePR.number !== undefined &&
              ambiguousTargetPRIds.has(sourcePR.number)
            if (
              hasAmbiguousTarget ||
              (!parseSyncMeta(sourcePR.description) &&
                hasAnySyncMeta(sourcePR.description, 'pr'))
            ) {
              log.debug(
                `Skipping PR "${sourcePR.title}" due to ambiguous duplicate sync metadata`,
              )
              continue
            }
            log.info(`creating pr "${sourcePR.title}" (${sourcePR.state})`)
            const prToCreate: PullRequest = {
              ...sourcePR,
              description: buildSyncedPRDescription(sourcePR, sourcePlatform),
              comments: [],
            }
            const createdTargetNumber =
              await target.createPullRequest(prToCreate)

            if (
              commentSyncOptions.enabled &&
              createdTargetNumber !== undefined &&
              sourcePR.comments &&
              sourcePR.comments.length > 0
            ) {
              await syncPRComments(
                source,
                target,
                sourcePR,
                createdTargetNumber,
                {
                  isNewTarget: true,
                },
              )
            }
          } else {
            try {
              if (targetPR.state === 'merged') {
                log.debug(
                  `Skipping PR update for merged target PR #${targetPR.number}: ${sourcePR.title}`,
                )
              } else if (
                sourcePR.state === 'merged' &&
                targetPR.state === 'open'
              ) {
                log.info(
                  `closing target pr "${sourcePR.title}" (source merged)`,
                )
                await target.closePullRequest(targetPR.number!)
              } else if (
                sourcePR.state === 'closed' &&
                targetPR.state === 'open'
              ) {
                log.info(`closing pr "${sourcePR.title}" (open -> closed)`)
                await target.closePullRequest(targetPR.number!)
              } else if (needsUpdate(sourcePR, targetPR)) {
                const reason = getUpdateReason(sourcePR, targetPR)
                log.info(`updating pr "${sourcePR.title}": ${reason}`)
                const prToUpdate: PullRequest = {
                  ...sourcePR,
                  description: buildSyncedPRDescription(
                    sourcePR,
                    sourcePlatform,
                  ),
                }
                await target.updatePullRequest(targetPR.number!, prToUpdate)
              } else {
                log.debug(`Skipping PR: ${sourcePR.title} - already in sync`)
              }
            } catch (mutationError) {
              log.warning(
                `Failed to update target PR #${targetPR.number ?? 'unknown'} ("${sourcePR.title}"): ${
                  mutationError instanceof Error
                    ? mutationError.message
                    : String(mutationError)
                }`,
              )
            }

            if (
              commentSyncOptions.enabled &&
              targetPR.number !== undefined &&
              sourcePR.comments &&
              sourcePR.comments.length > 0
            ) {
              await syncPRComments(source, target, sourcePR, targetPR.number)
            }
          }
        } catch (prError) {
          log.warning(
            `Failed to process PR "${sourcePR.title}": ${
              prError instanceof Error ? prError.message : String(prError)
            }`,
          )
        }
      }
    })
    return sourcePRs
  } catch (error) {
    log.error(
      `Failed to sync pull requests: ${error instanceof Error ? error.message : String(error)}`,
    )
    throw error
  }
}

/**
 * Synchronize comments only onto already-matched target PRs/MRs without
 * creating, updating, or closing parent pull requests.
 */
export async function syncPRCommentsOnly(
  source: GitHubClient | GitLabClient,
  target: GitHubClient | GitLabClient,
): Promise<void> {
  const sourcePlatform: SyncPlatform =
    source instanceof GitHubClient ? 'github' : 'gitlab'
  const targetPlatform: SyncPlatform =
    sourcePlatform === 'github' ? 'gitlab' : 'github'

  const commentSyncOptions = getCommentSyncOptions(
    source.config,
    'pullRequests',
    sourcePlatform,
  )
  if (!commentSyncOptions.enabled) {
    return
  }

  const sourcePRs = await source.syncPullRequests({ strict: true })
  const targetPRs = await target.syncPullRequests({
    includeComments: false,
    strict: true,
  })

  const targetBySourceId = new Map<number, PullRequest>()
  const ambiguousSourceIds = new Set<number>()
  const contestedTargetNumbers = new Set<number>()
  const targetByNumber = new Map<number, PullRequest>()
  for (const targetPR of targetPRs) {
    if (targetPR.number !== undefined) {
      targetByNumber.set(targetPR.number, targetPR)
    }
    const metas = extractAllSyncMeta(targetPR.description)
    if (metas.length > 1) {
      if (targetPR.number !== undefined) {
        contestedTargetNumbers.add(targetPR.number)
      }
      for (const meta of metas) {
        if (meta.type === 'pr' && meta.platform === sourcePlatform) {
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
      if (meta.type === 'pr' && meta.platform === sourcePlatform) {
        if (ambiguousSourceIds.has(meta.id)) {
          if (targetPR.number !== undefined) {
            contestedTargetNumbers.add(targetPR.number)
          }
          continue
        }
        if (targetBySourceId.has(meta.id)) {
          const firstTarget = targetBySourceId.get(meta.id)
          if (firstTarget?.number !== undefined) {
            contestedTargetNumbers.add(firstTarget.number)
          }
          if (targetPR.number !== undefined) {
            contestedTargetNumbers.add(targetPR.number)
          }
          targetBySourceId.delete(meta.id)
          ambiguousSourceIds.add(meta.id)
        } else {
          targetBySourceId.set(meta.id, targetPR)
        }
      }
    }
  }

  const isCorroboratedPRPair = (
    sourcePR: PullRequest,
    candidate: PullRequest,
  ) => {
    if (candidate.title === sourcePR.title) {
      return true
    }
    if (
      sourcePR.sourceBranch &&
      sourcePR.targetBranch &&
      candidate.sourceBranch === sourcePR.sourceBranch &&
      candidate.targetBranch === sourcePR.targetBranch
    ) {
      return true
    }
    const cleanSourceDesc = normalizeSyncedBody(sourcePR.description)
    return (
      cleanSourceDesc.length > 0 &&
      cleanSourceDesc === normalizeSyncedBody(candidate.description)
    )
  }

  // Pass 1: Resolve all corroborated (source -> target) claims across both
  // forward and reverse paths for ALL source PRs (even those with 0 comments)
  // so ambiguous multi-target or shared-target claims fail closed.
  const resolvedPairs: Array<{ sourcePR: PullRequest; targetNumber: number }> =
    []
  const targetClaimCount = new Map<number, number>()

  for (const sourcePR of sourcePRs) {
    const claimedTargets = new Set<number>()
    const eligibleTargets = new Set<number>()

    if (sourcePR.number !== undefined) {
      const forwardCandidate = targetBySourceId.get(sourcePR.number)
      if (
        forwardCandidate?.number !== undefined &&
        isCorroboratedPRPair(sourcePR, forwardCandidate)
      ) {
        claimedTargets.add(forwardCandidate.number)
        eligibleTargets.add(forwardCandidate.number)
      }
    }

    const sourceMeta = parseSyncMeta(sourcePR.description)
    if (sourceMeta?.type === 'pr' && sourceMeta.platform === targetPlatform) {
      const reverseCandidate = targetByNumber.get(sourceMeta.id)
      if (
        reverseCandidate?.number !== undefined &&
        isCorroboratedPRPair(sourcePR, reverseCandidate)
      ) {
        claimedTargets.add(reverseCandidate.number)
        const isAmbiguousSource =
          sourcePR.number !== undefined &&
          ambiguousSourceIds.has(sourcePR.number)
        if (
          !isAmbiguousSource &&
          !contestedTargetNumbers.has(reverseCandidate.number) &&
          !hasAnySyncMeta(reverseCandidate.description)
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
      resolvedPairs.push({ sourcePR, targetNumber: targetNumber! })
    }
  }

  const uniqueTargetBySource = new Map<PullRequest, number>()
  for (const { sourcePR, targetNumber } of resolvedPairs) {
    if (targetClaimCount.get(targetNumber) === 1) {
      uniqueTargetBySource.set(sourcePR, targetNumber)
    }
  }

  await log.group('comment-only operations', async () => {
    for (const sourcePR of sourcePRs) {
      try {
        if (!sourcePR.comments || sourcePR.comments.length === 0) {
          continue
        }

        const targetNumber = uniqueTargetBySource.get(sourcePR)
        if (targetNumber === undefined) {
          log.debug(`Skipping comments for unmatched PR "${sourcePR.title}"`)
          continue
        }

        await syncPRComments(source, target, sourcePR, targetNumber)
      } catch (error) {
        log.warning(
          `Failed to sync comments for PR "${sourcePR.title}": ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    }
  })
}

function needsUpdate(sourcePR: PullRequest, targetPR: PullRequest): boolean {
  if (targetPR.state === 'merged') {
    return false
  }
  const titleChanged = sourcePR.title !== targetPR.title
  const descriptionChanged =
    normalizeSyncedBody(sourcePR.description) !==
    normalizeSyncedBody(targetPR.description)
  const labelsChanged = !LabelHelper.areLabelsEqual(
    sourcePR.labels,
    targetPR.labels,
  )

  const stateChanged =
    sourcePR.state !== targetPR.state &&
    Boolean(sourcePR.state) &&
    Boolean(targetPR.state) &&
    isValidStateTransition(sourcePR.state!, targetPR.state!)

  return titleChanged || descriptionChanged || labelsChanged || stateChanged
}

function isValidStateTransition(
  sourceState: 'open' | 'closed' | 'merged',
  targetState: 'open' | 'closed' | 'merged',
): boolean {
  switch (targetState) {
    case 'open':
      return sourceState === 'closed'
    case 'closed':
      return sourceState === 'open'
    case 'merged':
      return false
    default:
      return false
  }
}

function getUpdateReason(sourcePR: PullRequest, targetPR: PullRequest): string {
  const reasons: string[] = []

  if (sourcePR.title !== targetPR.title) {
    reasons.push('title changed')
  }
  if (
    normalizeSyncedBody(sourcePR.description) !==
    normalizeSyncedBody(targetPR.description)
  ) {
    reasons.push('description changed')
  }
  if (!LabelHelper.areLabelsEqual(sourcePR.labels, targetPR.labels)) {
    reasons.push('labels changed')
  }
  if (
    sourcePR.state !== targetPR.state &&
    sourcePR.state &&
    targetPR.state &&
    isValidStateTransition(sourcePR.state, targetPR.state)
  ) {
    reasons.push(`state: ${targetPR.state} -> ${sourcePR.state}`)
  }

  return reasons.length > 0 ? reasons.join(', ') : 'unknown changes'
}

/**
 * Synchronize comments from source PR onto target PR
 */
export async function syncPRComments(
  source: GitHubClient | GitLabClient,
  target: GitHubClient | GitLabClient,
  sourcePR: PullRequest,
  targetPRNumber: number,
  options?: { isNewTarget?: boolean },
): Promise<void> {
  if (!sourcePR.comments || sourcePR.comments.length === 0) {
    return
  }

  const sourcePlatform: SyncPlatform =
    source instanceof GitHubClient ? 'github' : 'gitlab'
  const targetPlatform: SyncPlatform =
    sourcePlatform === 'github' ? 'gitlab' : 'github'
  const commentSyncOptions = getCommentSyncOptions(
    source.config,
    'pullRequests',
    sourcePlatform,
  )
  const reverseCommentSyncOptions = getCommentSyncOptions(
    target.config,
    'pullRequests',
    targetPlatform,
  )

  if (!commentSyncOptions.enabled) {
    return
  }

  try {
    const existingComments = options?.isNewTarget
      ? []
      : await getExistingTargetPRComments(target, targetPRNumber)

    const migrationResult = await migrateLegacyComments({
      source,
      target,
      entityType: 'pr',
      sourceEntityNumber: sourcePR.number,
      targetEntityNumber: targetPRNumber,
      sourceComments: sourcePR.comments,
      targetComments: existingComments,
      sourcePlatform,
      targetPlatform,
      commentSyncOptions,
      reverseCommentSyncOptions,
    })

    if (migrationResult.skipSync) {
      log.warning(
        `Skipping comment sync for PR #${targetPRNumber} due to ambiguous legacy comment without stable ID`,
      )
      return
    }

    const nativeComments = sourcePR.comments.filter(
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
      `Syncing ${nativeComments.length} comments for PR "${sourcePR.title}" -> target #${targetPRNumber}`,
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
        sourcePR.number ?? targetPRNumber,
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
          await updateTargetPRComment(
            target,
            targetPRNumber,
            existingComment.id,
            formattedComment,
          )
          log.debug(
            `Updated comment #${existingComment.id} on target PR #${targetPRNumber}`,
          )
        }
      } else {
        if (
          sourceComment.id !== undefined &&
          ambiguousTargetCommentIds.has(sourceComment.id)
        ) {
          log.debug(
            `Skipping comment #${sourceComment.id} on target PR #${targetPRNumber} due to ambiguous target sync metadata`,
          )
          continue
        }
        await createTargetPRComment(target, targetPRNumber, formattedComment)
        log.debug(
          `Created comment by @${sourceComment.author} on target PR #${targetPRNumber}`,
        )
      }
    }
  } catch (error) {
    log.warning(
      `Failed to sync comments for PR "${sourcePR.title}": ${
        error instanceof Error ? error.message : String(error)
      }`,
    )
  }
}

async function getExistingTargetPRComments(
  target: GitHubClient | GitLabClient,
  prNumber: number,
): Promise<Comment[]> {
  if (target instanceof GitHubClient) {
    return target.pullRequest.fetchPullRequestCommentsStrict(prNumber, {
      includeSourceUrl: false,
    })
  } else {
    return target.mergeRequest.fetchPullRequestCommentsStrict(prNumber, {
      includeSourceUrl: false,
    })
  }
}

async function createTargetPRComment(
  target: GitHubClient | GitLabClient,
  prNumber: number,
  body: string,
): Promise<void> {
  if (target instanceof GitHubClient) {
    await target.pullRequest.createPullRequestComment(prNumber, body)
  } else {
    await target.mergeRequest.createPullRequestComment(prNumber, body)
  }
}

async function updateTargetPRComment(
  target: GitHubClient | GitLabClient,
  prNumber: number,
  commentId: number,
  body: string,
): Promise<void> {
  if (target instanceof GitHubClient) {
    await target.pullRequest.updatePullRequestComment(prNumber, commentId, body)
  } else {
    await target.mergeRequest.updatePullRequestComment(
      prNumber,
      commentId,
      body,
    )
  }
}
