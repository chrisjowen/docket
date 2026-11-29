// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'

import { bearerChallenge, protectedResourceMetadata, resourceOfMetadataPath } from './resource-metadata.js'

const origin = 'https://docket.example'

describe("an MCP address's Protected Resource Metadata", () => {
  it('answers for the bare address, an account and a docket, and nothing else', () => {
    expect(resourceOfMetadataPath(origin, '/.well-known/oauth-protected-resource/mcp')).toBe('https://docket.example/mcp')
    expect(resourceOfMetadataPath(origin, '/.well-known/oauth-protected-resource/mcp/acme')).toBe('https://docket.example/mcp/acme')
    expect(resourceOfMetadataPath(origin, '/.well-known/oauth-protected-resource/mcp/acme/payments')).toBe('https://docket.example/mcp/acme/payments')
    expect(resourceOfMetadataPath(origin, '/.well-known/oauth-protected-resource/mcpx')).toBeNull()
    expect(resourceOfMetadataPath(origin, '/.well-known/oauth-protected-resource/mcp/')).toBeNull()
    expect(resourceOfMetadataPath(origin, '/.well-known/oauth-protected-resource/api/v1')).toBeNull()
  })

  it('names the bare address as your own Docket, and points its challenge at its own metadata', () => {
    expect(protectedResourceMetadata(origin, 'https://docket.example/mcp')).toMatchObject({
      resource: 'https://docket.example/mcp',
      authorization_servers: ['https://docket.example'],
      resource_name: 'Your Docket',
    })
    expect(protectedResourceMetadata(origin, 'https://docket.example/mcp/acme').resource_name).toBe('Docket Cloud account')
    expect(bearerChallenge('https://docket.example/mcp')).toContain('resource_metadata="https://docket.example/.well-known/oauth-protected-resource/mcp"')
  })
})
