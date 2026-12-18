// src/utils/commentUtils.ts
import MarkdownIt from 'markdown-it'
import { Comment, Config } from '../../types'
import { GitHubClient } from '../structures/GitHub'
import { GitLabClient } from '../structures/GitLab'
import {
  closeUnclosedCodeFence,
  formatSyncMeta,
  hasAnySyncMeta,
  parseSyncMeta,
  SyncPlatform,
} from './syncMetadata'

const commonmarkParser = new MarkdownIt('commonmark')

export interface CommentSyncOptions {
  enabled: boolean
  attribution: {
    includeAuthor: boolean
    includeTimestamp: boolean
    includeSourceLink: boolean
    format: 'quoted' | 'inline' | 'minimal'
  }
  handleUpdates: boolean
  preserveFormatting: boolean
  syncReplies: boolean
}

export class CommentFormatter {
  /**
   * Format a comment with proper attribution and hidden sync metadata
   */
  static formatSyncedComment(
    comment: Comment,
    sourceClient: GitHubClient | GitLabClient,
    _issueNumber: number,
    options: CommentSyncOptions,
    neutralizeQuickActions = true,
  ): string {
    const isGitHub = sourceClient instanceof GitHubClient
    const platformLabel = isGitHub ? 'GitHub' : 'GitLab'
    const platformKey: SyncPlatform = isGitHub ? 'github' : 'gitlab'

    let formattedComment = ''

    switch (options.attribution.format) {
      case 'quoted':
        formattedComment = this.formatQuotedComment(
          comment,
          platformLabel,
          options,
        )
        break
      case 'inline':
        formattedComment = this.formatInlineComment(
          comment,
          platformLabel,
          options,
        )
        break
      case 'minimal':
        formattedComment = this.formatMinimalComment(comment, options)
        break
    }

    const safeFormatted =
      isGitHub && neutralizeQuickActions
        ? this.neutralizeGitLabQuickActions(formattedComment)
        : formattedComment

    if (comment.id !== undefined) {
      const marker = formatSyncMeta({
        platform: platformKey,
        type: 'comment',
        id: comment.id,
      })
      return `${closeUnclosedCodeFence(safeFormatted)}\n${marker}`
    }

    return safeFormatted
  }

  /**
   * Format comment in quoted style (default)
   */
  private static formatQuotedComment(
    comment: Comment,
    platform: string,
    options: CommentSyncOptions,
  ): string {
    let header = `**Comment by @${comment.author || 'unknown'} on ${platform}**`

    if (options.attribution.includeSourceLink && comment.sourceUrl) {
      header += ` ([original](${comment.sourceUrl}))`
    }

    let body = comment.body
    if (options.preserveFormatting) {
      body = this.preserveMarkdownFormatting(body)
    }

    const quotedBody = body
      .split('\n')
      .map(line => `> ${line}`)
      .join('\n')

    let footer = ''
    if (options.attribution.includeTimestamp && comment.createdAt) {
      const date = new Date(comment.createdAt).toISOString().split('T')[0]
      footer = `\n---\n*Synced from ${platform} on ${date}*`
    }

    return `${header}\n\n${quotedBody}${footer}`
  }

  /**
   * Format comment in inline style
   */
  private static formatInlineComment(
    comment: Comment,
    platform: string,
    options: CommentSyncOptions,
  ): string {
    let prefix = `**@${comment.author || 'unknown'}** (${platform}): `

    if (options.attribution.includeSourceLink && comment.sourceUrl) {
      prefix += `([original](${comment.sourceUrl})) `
    }

    let body = comment.body
    if (options.preserveFormatting) {
      body = this.preserveMarkdownFormatting(body)
    }

    return `${prefix}${body}`
  }

  /**
   * Format comment in minimal style
   */
  private static formatMinimalComment(
    comment: Comment,
    options: CommentSyncOptions,
  ): string {
    let body = comment.body
    if (options.preserveFormatting) {
      body = this.preserveMarkdownFormatting(body)
    }

    const safeBody = closeUnclosedCodeFence(body)
    if (options.attribution.includeAuthor) {
      return `${safeBody}\n\n— @${comment.author || 'unknown'}`
    }

    return safeBody
  }

  /**
   * Escape prose lines that could execute as GitLab quick actions (e.g. /close, /label)
   * while leaving multi-segment paths (/api/v1) and fenced/indented code blocks untouched.
   */
  static neutralizeGitLabQuickActions(body: string): string {
    if (!body) return body
    const normalized = body.replace(/\r\n?/g, '\n')
    const lines = normalized.split('\n')
    const codeLines = new Set<number>()

    for (const token of commonmarkParser.parse(normalized, {})) {
      if (
        (token.type === 'fence' || token.type === 'code_block') &&
        token.map
      ) {
        for (let lineIdx = token.map[0]; lineIdx < token.map[1]; lineIdx++) {
          codeLines.add(lineIdx)
        }
      } else if (
        token.type === 'inline' &&
        token.map &&
        token.children?.some(child => child.type === 'code_inline')
      ) {
        // Strictly within this single CommonMark block, protect lines whose
        // start sits inside a matched inline backtick code span.
        const [start, end] = token.map
        const blockText = lines.slice(start, end).join('\n')
        const lineStarts: number[] = [0]
        for (let k = 0; k < blockText.length; k++) {
          if (blockText[k] === '\n') lineStarts.push(k + 1)
        }

        let i = 0
        while (i < blockText.length) {
          if (blockText[i] !== '`') {
            i++
            continue
          }
          let bs = 0
          while (i - 1 - bs >= 0 && blockText[i - 1 - bs] === '\\') bs++
          if (bs % 2 === 1) {
            i++
            continue
          }
          let runLen = 0
          while (
            i + runLen < blockText.length &&
            blockText[i + runLen] === '`'
          ) {
            runLen++
          }
          let j = i + runLen
          let closeStart = -1
          while (j < blockText.length) {
            if (blockText[j] === '`') {
              let closeLen = 0
              while (
                j + closeLen < blockText.length &&
                blockText[j + closeLen] === '`'
              ) {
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
            for (let li = 0; li < lineStarts.length; li++) {
              const ls = lineStarts[li]!
              if (ls > i + runLen && ls < closeStart) {
                codeLines.add(start + li)
              }
            }
            i = closeStart + runLen
          } else {
            i += runLen
          }
        }
      }
    }

    return lines
      .map((line, idx) => {
        if (codeLines.has(idx)) {
          return line
        }
        return line.replace(/^([ \t]*)\/(?=[^\s/]+(?:[ \t]|$))/, '$1\\/')
      })
      .join('\n')
  }

  /**
   * Preserve markdown formatting in comments while escaping mentions and refs
   */
  private static preserveMarkdownFormatting(body: string): string {
    // Handle @mentions - convert to plain text to avoid unwanted notifications
    body = body.replace(/@(\w+)/g, '\\@$1')

    // Handle issue/PR references - convert to plain text
    body = body.replace(/#(\d+)/g, '\\#$1')

    return body
  }

  /**
   * Generate source URL for a comment
   */
  static async generateCommentSourceUrl(
    sourceClient: GitHubClient | GitLabClient,
    issueNumber: number,
    commentId: number,
    entityType: 'issue' | 'pr' = 'issue',
  ): Promise<string> {
    const repoInfo = await sourceClient.getRepoInfo()

    if (sourceClient instanceof GitHubClient) {
      const path = entityType === 'pr' ? 'pull' : 'issues'
      return `${repoInfo.url}/${path}/${issueNumber}#issuecomment-${commentId}`
    } else {
      const path = entityType === 'pr' ? '-/merge_requests' : '-/issues'
      return `${repoInfo.url}/${path}/${issueNumber}#note_${commentId}`
    }
  }

  /**
   * Check if a comment was created by gitsync (prevents echo loops and duplicates)
   */
  static isCommentSynced(commentBody: string): boolean {
    return hasAnySyncMeta(commentBody, 'comment')
  }

  /**
   * Match an existing synced target comment strictly by platform + source comment ID
   */
  static findExistingSyncedComment(
    sourceComment: Comment,
    existingComments: Comment[],
    sourcePlatform: SyncPlatform,
  ): Comment | undefined {
    if (sourceComment.id === undefined) {
      return undefined
    }

    return existingComments.find(comment => {
      const meta = parseSyncMeta(comment.body)
      return (
        meta?.type === 'comment' &&
        meta.platform === sourcePlatform &&
        meta.id === sourceComment.id
      )
    })
  }

  /**
   * Compare newly formatted source comment against existing target comment body.
   * Uses deterministic body comparison instead of cross-platform timestamps.
   */
  static needsCommentUpdate(
    formattedSourceBody: string,
    targetComment: Comment,
  ): boolean {
    return (
      formattedSourceBody.replace(/\r\n?/g, '\n').trim() !==
      (targetComment.body || '').replace(/\r\n?/g, '\n').trim()
    )
  }
}

/**
 * Helper to get comment sync options from config for a specific platform
 */
export function getCommentSyncOptions(
  config: Config,
  type: 'issues' | 'pullRequests',
  platform?: SyncPlatform,
): CommentSyncOptions {
  const platformSync =
    platform === 'gitlab'
      ? config.gitlab.sync
      : platform === 'github'
        ? config.github.sync
        : config.github.sync || config.gitlab.sync
  const syncConfig =
    type === 'issues' ? platformSync?.issues : platformSync?.pullRequests

  return {
    enabled: syncConfig?.comments?.enabled || false,
    attribution: {
      includeAuthor: syncConfig?.comments?.attribution?.includeAuthor ?? true,
      includeTimestamp:
        syncConfig?.comments?.attribution?.includeTimestamp ?? true,
      includeSourceLink:
        syncConfig?.comments?.attribution?.includeSourceLink ?? true,
      format: syncConfig?.comments?.attribution?.format || 'quoted',
    },
    handleUpdates: syncConfig?.comments?.handleUpdates ?? true,
    preserveFormatting: syncConfig?.comments?.preserveFormatting ?? true,
    syncReplies: syncConfig?.comments?.syncReplies ?? true,
  }
}
