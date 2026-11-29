// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { configureAiAllowance } from './allowance.js'
import { MODEL_ALLOWLIST, configureModels, modelAllowlist } from './models.js'

describe('the models orgs may choose from', () => {
  beforeEach(() => configureAiAllowance({}))
  afterEach(() => {
    configureModels(undefined)
    configureAiAllowance({})
  })

  it("is the release's OpenRouter list unless the operator gives one", () => {
    expect(modelAllowlist()).toBe(MODEL_ALLOWLIST)
    configureModels('{"cypher":["qwen2.5:7b"],"synthesis":[" llama3.1:8b ","qwen2.5:14b"]}')
    expect(modelAllowlist()).toEqual({ cypher: ['qwen2.5:7b'], synthesis: ['llama3.1:8b', 'qwen2.5:14b'] })
    configureModels('')
    expect(modelAllowlist()).toBe(MODEL_ALLOWLIST)
  })

  it('is the cheap models alone for every use on the free tier, the server’s or an account’s own', () => {
    configureAiAllowance({ DOCKET_AI_TIER: 'free' })
    expect(modelAllowlist()).toEqual({ cypher: MODEL_ALLOWLIST.cypher, synthesis: MODEL_ALLOWLIST.cypher })
    expect(modelAllowlist().synthesis[0]).toBe('anthropic/claude-haiku-5.5')
    // An account kept on the full tier still has every model.
    expect(modelAllowlist('full')).toBe(MODEL_ALLOWLIST)
    configureModels('{"cypher":["qwen2.5:7b"],"synthesis":["qwen2.5:14b"]}')
    expect(modelAllowlist()).toEqual({ cypher: ['qwen2.5:7b'], synthesis: ['qwen2.5:7b'] })
    configureAiAllowance({})
    expect(modelAllowlist('free')).toEqual({ cypher: ['qwen2.5:7b'], synthesis: ['qwen2.5:7b'] })
  })

  it('refuses a list it cannot use, so the server does not start on it', () => {
    expect(() => configureModels('not json')).toThrow(/JSON object/)
    expect(() => configureModels('{"cypher":["a"]}')).toThrow(/DOCKET_AI_MODELS\.synthesis is a non-empty list/)
    expect(() => configureModels('{"cypher":[],"synthesis":["b"]}')).toThrow(/DOCKET_AI_MODELS\.cypher/)
  })
})
