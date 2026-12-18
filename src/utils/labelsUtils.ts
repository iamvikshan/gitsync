// src/utils/labelHelper.ts

export class LabelHelper {
  /**
   * Normalizes label configuration from config
   */
  static normalizeConfigLabels(
    labels: string | string[] | undefined,
  ): string[] {
    if (!labels) return []
    return Array.isArray(labels) ? labels : [labels]
  }

  /**
   * Normalizes GitHub labels to a standard format
   * GitHub labels come as an array of objects: { name: string, ... }
   */
  static normalizeGitHubLabels(
    labels: Array<string | { name?: string | null }>,
  ): string[] {
    return labels
      .map(label => (typeof label === 'string' ? label : (label?.name ?? '')))
      .filter(Boolean)
  }

  /**
   * Normalizes GitLab labels to a standard format
   * GitLab labels come as either string[] or comma-separated string
   */
  static normalizeGitLabLabels(
    labels: string[] | string | undefined,
  ): string[] {
    if (!labels) return []
    if (Array.isArray(labels)) return labels
    // Only split if contains commas, otherwise treat as single label
    return labels.includes(',')
      ? labels.split(',').map(label => label.trim())
      : [labels.trim()]
  }

  /**
   * Combines source labels with the 'synced' label and normalizes them
   * Always includes the 'synced' label for synced content
   */
  static combineLabels(
    sourceLabels: Array<string | { name?: string | null }> | string | undefined,
    platform: 'github' | 'gitlab',
  ): string[] {
    // Normalize source labels based on platform
    const normalizedSourceLabels = Array.isArray(sourceLabels)
      ? platform === 'github'
        ? this.normalizeGitHubLabels(sourceLabels)
        : sourceLabels.filter(
            (label): label is string => typeof label === 'string',
          )
      : this.normalizeGitLabLabels(sourceLabels)

    // Always include 'synced' label for synced content
    const syncedLabels = ['synced']

    // Combine and deduplicate: source labels + synced label
    let combinedLabels = [
      ...new Set([...normalizedSourceLabels, ...syncedLabels]),
    ]
    // remove empty / null / undefined labels
    combinedLabels = combinedLabels.filter(
      label => label !== '' && label !== null && label !== undefined,
    )
    return combinedLabels
  }

  /**
   * Formats labels for GitLab API (comma-separated string)
   */
  static formatForGitLab(labels: string[]): string {
    return labels.join(',')
  }

  /**
   * Checks if two label sets are equivalent
   */
  static areLabelsEqual(labels1: string[], labels2: string[]): boolean {
    const normalized1 = labels1.map(l => l.trim()).toSorted()
    const normalized2 = labels2.map(l => l.trim()).toSorted()
    return JSON.stringify(normalized1) === JSON.stringify(normalized2)
  }
}
