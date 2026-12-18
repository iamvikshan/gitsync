export const GITHUB_FETCH_CONCURRENCY = 5

export async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  if (Number.isNaN(concurrency)) {
    throw new RangeError('concurrency must be a valid number')
  }
  if (items.length === 0) return []

  const limit = Number.isFinite(concurrency)
    ? Math.max(1, Math.floor(concurrency))
    : items.length
  const workerCount = Math.min(limit, items.length)
  const results = new Array<R>(items.length)
  let nextIndex = 0
  let aborted = false

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (!aborted && nextIndex < items.length) {
        const currentIndex = nextIndex++
        try {
          results[currentIndex] = await mapper(items[currentIndex]!)
        } catch (error) {
          aborted = true
          throw error
        }
      }
    }),
  )

  return results
}
