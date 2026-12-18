import { describe, expect, test } from 'bun:test'
import { LabelHelper } from './labelsUtils'

describe('LabelHelper', () => {
  test('preserves GitHub labels whether passed as objects or strings', () => {
    expect(
      LabelHelper.combineLabels(
        [{ name: 'bug' }, { name: 'urgent' }],
        'github',
      ),
    ).toEqual(['bug', 'urgent', 'synced'])

    expect(LabelHelper.combineLabels(['bug', 'urgent'], 'github')).toEqual([
      'bug',
      'urgent',
      'synced',
    ])
  })

  test('LabelHelper compares label sets order-insensitively and deduplicates combined labels', () => {
    expect(LabelHelper.areLabelsEqual(['bug', 'p1'], ['p1', 'bug'])).toBe(true)
    expect(LabelHelper.areLabelsEqual(['bug'], ['enhancement'])).toBe(false)

    const combined = LabelHelper.combineLabels(
      ['bug', { name: 'bug' }, { name: 'urgent' }],
      'github',
    )
    expect(combined).toContain('bug')
    expect(combined).toContain('urgent')
    expect(combined.filter(l => l === 'bug')).toHaveLength(1)
  })
})
