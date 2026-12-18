import { describe, expect, test, mock } from 'bun:test'
import { mapWithConcurrency } from './concurrency'
import {
  closeUnclosedCodeFence,
  formatSyncMeta,
  hasAnySyncMeta,
  normalizeSyncedBody,
  parseSyncMeta,
  stripSyncFooter,
  wrapSyncFooter,
} from './syncMetadata'
import { isLegacyMirroredComment, migrateLegacyIssues } from '../migrate/v1ToV2'
import { CommentFormatter, getCommentSyncOptions } from './commentUtils'
import { compareIssues, prepareSourceLink, syncIssues } from '../sync/issueSync'
import { GitHubClient } from '../structures/GitHub'
import { GitLabClient } from '../structures/GitLab'
import { buildEnabledConfig } from '../testUtils'
import { Issue } from '../../types'

describe('syncMetadata and footer stripping', () => {
  test('formats and parses hidden HTML metadata markers', () => {
    const marker = formatSyncMeta({ platform: 'github', type: 'issue', id: 42 })
    expect(marker).toBe(
      '<!-- gitsync:meta platform=github type=issue id=42 -->',
    )
    expect(parseSyncMeta(`body text\n\n${marker}`)).toEqual({
      platform: 'github',
      type: 'issue',
      id: 42,
    })
  })

  test('strips v2 delimited footers cleanly while ignoring mid-body examples', () => {
    const bodyWithV2Footer = `Original description here.

${wrapSyncFooter(`---

**Synced from GitHub**
- **Original Issue**: [Bug](https://github.com/o/r/issues/1)
<!-- gitsync:meta platform=github type=issue id=1 -->`)}`

    expect(stripSyncFooter(bodyWithV2Footer)).toBe('Original description here.')
  })

  test('preserves user edits appended below a v2 footer and detects them as a diff', () => {
    const footer = wrapSyncFooter(`---

**Synced from GitHub**
- **Original Issue**: [Fix bug](https://github.com/o/r/issues/7)
- **Repository**: [o/r](https://github.com/o/r)
- **Platform**: GitHub

> **Note**: For the complete discussion history and comments, please refer to the original issue above.
<!-- gitsync:meta platform=github type=issue id=7 -->`)
    const targetWithAppendedEdit = `Original description.

${footer}

User follow-up note appended below footer.`

    expect(stripSyncFooter(targetWithAppendedEdit)).toContain(
      'User follow-up note appended below footer.',
    )

    const result = compareIssues(
      [
        {
          number: 7,
          title: 'Fix bug',
          body: 'Original description.',
          labels: ['synced'],
          state: 'open',
        },
      ],
      [
        {
          number: 99,
          title: 'Fix bug',
          body: targetWithAppendedEdit,
          labels: ['synced'],
          state: 'open',
        },
      ],
      'github',
      'gitlab',
    )
    expect(result[0]?.action).toBe('update')
  })

  test('preserves user-authored sections sharing the heading without generated artifacts', () => {
    const userDoc = `Intro paragraph.

---

**Synced from GitHub**
This is a user-authored section explaining our mirror workflow.`

    expect(stripSyncFooter(userDoc)).toBe(userDoc)
  })

  test('round-trips prepareSourceLink output cleanly through stripSyncFooter', async () => {
    const config = buildEnabledConfig()
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    ghClient.getRepoInfo = mock(async () => ({
      owner: 'octocat',
      repo: 'hello-world',
      description: '',
      url: 'https://github.com/octocat/hello-world',
    }))

    const rawBody = 'Line 1\n\nLine 2'
    const link = await prepareSourceLink(ghClient, {
      number: 15,
      title: 'Round trip',
      body: rawBody,
      labels: [],
      state: 'open',
    })
    const combined = `${stripSyncFooter(rawBody)}\n\n${link}`
    expect(stripSyncFooter(combined)).toBe(stripSyncFooter(rawBody))
  })

  test('preserves 4-space indented code, multi-blank-line code blocks, and trailing newlines verbatim through stripSyncFooter and compareIssues', async () => {
    const indentedAndFenced =
      '    const x = 1;\n\n```ts\nconst a = 1;\n\n\nconst b = 2;\n```\n\n'

    // Without footer: returned byte-for-byte verbatim
    expect(stripSyncFooter(indentedAndFenced)).toBe(indentedAndFenced)

    // With generated footer appended: round-trips identically and second compareIssues skips
    const config = buildEnabledConfig()
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    ghClient.getRepoInfo = mock(async () => ({
      owner: 'octocat',
      repo: 'hello-world',
      description: '',
      url: 'https://github.com/octocat/hello-world',
    }))
    const link = await prepareSourceLink(ghClient, {
      number: 55,
      title: 'Code formatting',
      body: indentedAndFenced,
      labels: ['synced'],
      state: 'open',
    })
    const syncedBody = `${stripSyncFooter(indentedAndFenced)}\n\n${link}`
    expect(stripSyncFooter(syncedBody)).toBe(indentedAndFenced)

    const secondPass = compareIssues(
      [
        {
          number: 55,
          title: 'Code formatting',
          body: indentedAndFenced,
          labels: ['synced'],
          state: 'open',
        },
      ],
      [
        {
          number: 88,
          title: 'Code formatting',
          body: syncedBody,
          labels: ['synced'],
          state: 'open',
        },
      ],
      'github',
      'gitlab',
    )
    expect(secondPass[0]?.action).toBe('skip')

    // Literal footer inside a 4-space indented code block must NOT be stripped
    const indentedFooterExample =
      '    ---\n\n    **Synced from GitHub**\n    - **Original Issue**: [Ex](https://github.com/o/r/issues/1)'
    expect(stripSyncFooter(indentedFooterExample)).toBe(indentedFooterExample)
  })

  test('ignores gitsync:meta and legacy markers inside fenced, tilde, indented, and inline code while resolving real trailing marker in quoted synced comments', async () => {
    const fencedBacktick =
      'Example marker:\n```html\n<!-- gitsync:meta platform=github type=comment id=42 -->\n```'
    const fencedTilde =
      'Tilde example:\n~~~\n<!-- gitsync:meta platform=gitlab type=comment id=43 -->\n~~~'
    const inlineSpan =
      'Use `<!-- gitsync:meta platform=github type=comment id=44 -->` in docs.'
    const multiLineInline =
      'Span ``code\n<!-- gitsync:meta platform=github type=comment id=45 -->`` end.'
    const legacyCodeExample =
      '```md\n*Synced from GitHub on 2026-01-01*\nhttps://github.com/o/r/issues/1#issuecomment-777\n```'

    for (const sample of [
      fencedBacktick,
      fencedTilde,
      inlineSpan,
      multiLineInline,
      legacyCodeExample,
    ]) {
      expect(parseSyncMeta(sample)).toBeNull()
      expect(CommentFormatter.isCommentSynced(sample)).toBe(false)
    }

    // Native comment containing a fenced marker example must sync normally
    const config = buildEnabledConfig({ ghIssues: true, ghIssueComments: true })
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })

    const formattedQuoted = CommentFormatter.formatSyncedComment(
      {
        id: 999,
        body: fencedBacktick,
        author: 'alice',
        createdAt: '2026-01-01T00:00:00Z',
      },
      ghClient,
      12,
      getCommentSyncOptions(config, 'issues', 'github'),
    )
    // Quoted synced comment contains inner fake id=42 AND real trailing id=999 -> must resolve to 999
    expect(parseSyncMeta(formattedQuoted)).toEqual({
      platform: 'github',
      type: 'comment',
      id: 999,
    })
    expect(CommentFormatter.isCommentSynced(formattedQuoted)).toBe(true)

    ghClient.syncIssues = mock(async () => [
      {
        number: 12,
        title: 'Docs issue',
        body: 'body',
        labels: ['synced'],
        state: 'open',
        comments: [
          {
            id: 999,
            body: fencedBacktick,
            author: 'alice',
            createdAt: '2026-01-01T00:00:00Z',
          },
        ],
      },
    ])
    glClient.syncIssues = mock(async () => [
      {
        number: 44,
        title: 'Docs issue',
        body: `body\n${formatSyncMeta({ platform: 'github', type: 'issue', id: 12 })}`,
        labels: ['synced'],
        state: 'open',
      },
    ])
    const createCommentMock = mock(async () => {})
    glClient.issues.fetchIssueCommentsStrict = mock(async () => [])
    glClient.issues.createIssueComment = createCommentMock

    await syncIssues(ghClient, glClient)
    expect(createCommentMock).toHaveBeenCalledTimes(1)
  })

  test('handles CRLF/CR markers, rejects multi-line markers, closes unclosed fences, and keeps minimal format & inline backticks safe', () => {
    // CRLF marker with trailing content
    const crlfBody =
      'Line 1\r\n<!-- gitsync:meta platform=github type=issue id=77 -->\r\nTrailing'
    expect(parseSyncMeta(crlfBody)).toEqual({
      platform: 'github',
      type: 'issue',
      id: 77,
    })

    // Multi-line marker must be rejected (horizontal whitespace only)
    const multiLineMarker =
      '<!-- gitsync:meta\nplatform=github type=issue id=77 -->'
    expect(parseSyncMeta(multiLineMarker)).toBeNull()

    // Minimal format comment ending with closed or unclosed code fence keeps marker outside code
    const config = buildEnabledConfig({
      format: 'minimal',
      includeAuthor: true,
    })
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const opts = getCommentSyncOptions(config, 'issues', 'github')

    const closedFenceMinimal = CommentFormatter.formatSyncedComment(
      {
        id: 601,
        body: '```ts\nconst x = 1\n```',
        author: 'alice',
        createdAt: '2026-01-01T00:00:00Z',
      },
      ghClient,
      1,
      opts,
    )
    expect(CommentFormatter.isCommentSynced(closedFenceMinimal)).toBe(true)
    expect(parseSyncMeta(closedFenceMinimal)?.id).toBe(601)

    const unclosedFenceMinimal = CommentFormatter.formatSyncedComment(
      {
        id: 602,
        body: 'Log:\n```\nError: boom',
        author: 'bob',
        createdAt: '2026-01-01T00:00:00Z',
      },
      ghClient,
      1,
      opts,
    )
    expect(CommentFormatter.isCommentSynced(unclosedFenceMinimal)).toBe(true)
    expect(parseSyncMeta(unclosedFenceMinimal)?.id).toBe(602)

    // Unclosed top-level fence in issue body closes cleanly and stays idempotent on compareIssues
    const unclosedSourceBody = 'Stack trace:\n```\nReferenceError: x'
    const syncedTargetBody = `${closeUnclosedCodeFence(unclosedSourceBody)}\n\n${wrapSyncFooter('---\n\n**Synced from GitHub**\n- **Original Issue**: [Fix `parseSyncMeta`](https://github.com/o/r/issues/8)\n<!-- gitsync:meta platform=github type=issue id=8 -->')}`
    expect(parseSyncMeta(syncedTargetBody)?.id).toBe(8)
    expect(normalizeSyncedBody(unclosedSourceBody)).toBe(
      normalizeSyncedBody(syncedTargetBody),
    )

    // Unclosed inline backtick in body must NOT pair with backticks in footer title across blank line
    const unclosedBacktickBody = 'Forgot to close `this span'
    const targetWithBacktickTitle = `${unclosedBacktickBody}\n\n${wrapSyncFooter('---\n\n**Synced from GitHub**\n- **Original Issue**: [Fix `parseSyncMeta`](https://github.com/o/r/issues/9)\n<!-- gitsync:meta platform=github type=issue id=9 -->')}`
    expect(parseSyncMeta(targetWithBacktickTitle)?.id).toBe(9)
    expect(stripSyncFooter(targetWithBacktickTitle)).toBe(unclosedBacktickBody)

    // List-nested fences (direct, blank-line, nested, ordered, tab-indented) close at container indent and exit at column 0
    const listNested = '- item\n  ```js\n  code'
    expect(closeUnclosedCodeFence(listNested)).toBe(
      '- item\n  ```js\n  code\n  ```',
    )
    expect(
      parseSyncMeta(
        `${listNested}\n${formatSyncMeta({ platform: 'github', type: 'issue', id: 10 })}`,
      )?.id,
    ).toBe(10)

    const blankLineListFence = '- outer\n  - inner\n\n    ```\n    code'
    expect(closeUnclosedCodeFence(blankLineListFence)).toBe(
      '- outer\n  - inner\n\n    ```\n    code\n    ```',
    )

    const orderedListFence = '10. item\n    ```\n    code'
    expect(closeUnclosedCodeFence(orderedListFence)).toBe(
      '10. item\n    ```\n    code\n    ```',
    )

    const tabListFence = '- item\n\t```js\n\tcode'
    expect(closeUnclosedCodeFence(tabListFence)).toBe(
      '- item\n\t```js\n\tcode\n  ```',
    )

    // U+2028 / U+2029 line separators stay consistent between scanner, closeUnclosedCodeFence, and footer stripping
    const unicodeSepBody = `Line 1\u2028${formatSyncMeta({ platform: 'github', type: 'issue', id: 78 })}\u2029Trailing`
    expect(parseSyncMeta(unicodeSepBody)?.id).toBe(78)
    expect(closeUnclosedCodeFence('```\ncode\u2028')).toBe('```\ncode\u2028```')
  })

  test('preserves list context across nested blockquotes, preserves 4-space indentation in v1 migration, and hardens mapWithConcurrency', async () => {
    // 1. Mixed list -> nested blockquote -> unclosed fence stays inside list item
    const mixedListQuoteFence = '- item\n  > quoted text\n  ```\n  code'
    const closedMixed = closeUnclosedCodeFence(mixedListQuoteFence)
    expect(closedMixed).toBe('- item\n  > quoted text\n  ```\n  code\n  ```')
    const mixedWithMeta = `${closedMixed}\n\n${formatSyncMeta({ platform: 'github', type: 'issue', id: 77 })}`
    expect(parseSyncMeta(mixedWithMeta)).toEqual({
      platform: 'github',
      type: 'issue',
      id: 77,
    })

    // 2. parseLegacyIssueFooter preserves 4-space code indentation on opening & intermediate segments + Unicode terminators
    const config = buildEnabledConfig({ ghIssues: true, glIssues: false })
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })
    let savedBody = ''
    glClient.updateIssue = mock(async (_n: number, issue: Issue) => {
      savedBody = issue.body
    })
    const indentedLegacyTarget: Issue[] = [
      {
        number: 55,
        title: 'Indented code issue',
        body: [
          '    const opening = 1',
          '    const second = 2',
          '',
          '---\r**Synced from GitLab**\r- **Original Issue**: [x](https://gitlab.com/gl-user/hello-world/-/issues/1)',
          '',
          '    const middleNote = 3',
          '',
          '---\u2028**Synced from GitHub**\u2029- **Original Issue**: [y](https://github.com/octocat/hello-world/issues/12)',
        ].join('\n'),
        labels: [],
        state: 'open',
      },
    ]
    const migratedIndented = await migrateLegacyIssues({
      source: ghClient,
      target: glClient,
      sourceIssues: [
        {
          number: 12,
          title: 'Indented code issue',
          body: '    const opening = 1\n    const second = 2',
          labels: [],
          state: 'open',
        },
      ],
      targetIssues: indentedLegacyTarget,
      sourcePlatform: 'github',
      targetPlatform: 'gitlab',
      allowReverseMeta: false,
      formatV2Body: async (_client, cleanBody, originIssue) =>
        `${cleanBody}\n\n${await prepareSourceLink(ghClient, originIssue)}`,
    })
    expect(migratedIndented).toBe(1)
    expect(
      savedBody.startsWith('    const opening = 1\n    const second = 2'),
    ).toBe(true)
    expect(savedBody).toContain(
      '\n\n    const middleNote = 3\n\n<!-- gitsync:footer -->',
    )
    expect(parseSyncMeta(savedBody)).toEqual({
      platform: 'github',
      type: 'issue',
      id: 12,
    })

    // 3. mapWithConcurrency edge cases: NaN, <=0, Infinity, fractional, empty, and abort-on-error
    await expect(
      mapWithConcurrency([1], Number.NaN, async x => x),
    ).rejects.toThrow(RangeError)
    expect(await mapWithConcurrency([], 3, async x => x)).toEqual([])
    expect(await mapWithConcurrency([1, 2, 3], 0, async x => x * 2)).toEqual([
      2, 4, 6,
    ])
    expect(await mapWithConcurrency([1, 2, 3], -5, async x => x * 2)).toEqual([
      2, 4, 6,
    ])
    expect(
      await mapWithConcurrency([1, 2, 3], Infinity, async x => x * 2),
    ).toEqual([2, 4, 6])
    expect(await mapWithConcurrency([1, 2, 3], 1.9, async x => x * 2)).toEqual([
      2, 4, 6,
    ])

    const started: number[] = []
    await expect(
      mapWithConcurrency([1, 2, 3, 4, 5], 2, async n => {
        started.push(n)
        if (n === 1) {
          throw new Error('boom')
        }
        await new Promise(resolve => setTimeout(resolve, 15))
        return n
      }),
    ).rejects.toThrow('boom')
    // Wait briefly to confirm sibling worker did not pull remaining queued items after abort
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(started).toEqual([1, 2])
  })

  test('parseSyncMeta fails closed on duplicate markers while hasAnySyncMeta still detects them', () => {
    const identicalDup = `${formatSyncMeta({ platform: 'github', type: 'issue', id: 5 })}\n${formatSyncMeta({ platform: 'github', type: 'issue', id: 5 })}`
    const conflictingDup = `${formatSyncMeta({ platform: 'github', type: 'issue', id: 5 })}\n${formatSyncMeta({ platform: 'github', type: 'issue', id: 6 })}`
    const singleValid = `body\n${formatSyncMeta({ platform: 'github', type: 'issue', id: 5 })}`

    expect(parseSyncMeta(identicalDup)).toBeNull()
    expect(parseSyncMeta(conflictingDup)).toBeNull()
    expect(hasAnySyncMeta(identicalDup)).toBe(true)
    expect(hasAnySyncMeta(conflictingDup)).toBe(true)
    expect(parseSyncMeta(singleValid)).toEqual({
      platform: 'github',
      type: 'issue',
      id: 5,
    })
    expect(hasAnySyncMeta('plain text without markers')).toBe(false)
    const dupComment = `${formatSyncMeta({ platform: 'github', type: 'comment', id: 1 })}\n${formatSyncMeta({ platform: 'github', type: 'comment', id: 2 })}`
    expect(parseSyncMeta(dupComment)).toBeNull()
    expect(CommentFormatter.isCommentSynced(dupComment)).toBe(true)
  })
})
