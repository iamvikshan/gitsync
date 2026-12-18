import { createLogger } from '../utils/logger'

import { GitHubClient } from '../structures/GitHub'
import { GitLabClient } from '../structures/GitLab'

const log = createLogger('tags')

export async function syncTags(
  source: GitHubClient | GitLabClient,
  target: GitHubClient | GitLabClient,
) {
  try {
    const sourceTags = await source.syncTags()
    log.debug(`fetched ${sourceTags.length} source tags`)

    const targetTags = await target.syncTags()
    log.debug(`fetched ${targetTags.length} target tags`)

    sourceTags.sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    )

    const tagsToSync = sourceTags.filter(sourceTag => {
      const targetTag = targetTags.find(t => t.name === sourceTag.name)
      if (!targetTag) return true
      return (
        new Date(sourceTag.createdAt).getTime() >
        new Date(targetTag.createdAt).getTime()
      )
    })

    if (tagsToSync.length > 0) {
      log.info(`plan: sync ${tagsToSync.length} tags`)
    } else {
      log.debug('plan: sync 0 tags')
    }

    for (const tag of tagsToSync) {
      try {
        const existingTag = targetTags.find(t => t.name === tag.name)
        if (existingTag) {
          await target.updateTag(tag)
          log.info(`updated tag ${tag.name}`)
        } else {
          await target.createTag(tag)
          log.info(`created tag ${tag.name}`)
        }
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : String(error)

        // Check if this is a commit not found error and provide helpful message
        if (
          errorMessage.includes('does not exist in') ||
          errorMessage.includes('Not Found')
        ) {
          log.warning(
            `Skipping tag ${tag.name}: Commit ${tag.commitSha} does not exist in target repository. This is normal when repositories have different commit histories.`,
          )
        } else {
          log.warning(`Failed to sync tag ${tag.name}: ${errorMessage}`)
        }
      }
    }

    return tagsToSync
  } catch (error) {
    log.error(
      `Failed to sync tags: ${error instanceof Error ? error.message : String(error)}`,
    )
    return []
  }
}
