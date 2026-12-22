import { describe, expect, it } from 'vitest'
import { initialDraft, stepProblem } from '../renderer/wizard/draft'

describe('the wizard’s permissions step', () => {
  it('stops on a rule the draft arrived with that a Holi may not hold', () => {
    expect(stepProblem('may', initialDraft([], { allow: ['Edit(tilbud/**)'] }))).toBeNull()
    expect(stepProblem('may', initialDraft([], { allow: ['Edit(.claude/**)'] }))).toEqual(
      expect.any(String),
    )
  })
})
