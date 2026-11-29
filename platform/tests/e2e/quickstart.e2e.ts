// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { mcp, unique } from './helpers'

/**
 * The quick start, both ways in: on the website (sign in, a personal account and a Me docket at once, pick an
 * assistant, copy one thing, consent, remember, see Me fill), and through the assistant (it follows /AGENTS.md:
 * the bare /mcp address, browser sign-in, the simpler consent, no pasted key). The MCP client here is the test,
 * signing in as Claude Code would: Dynamic Client Registration, PKCE and a resource indicator.
 */

let callback: Server
let redirectUri = ''
test.beforeAll(async () => {
  callback = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/plain' }).end('callback'))
  await new Promise<void>((resolve) => callback.listen(0, '127.0.0.1', resolve))
  redirectUri = `http://127.0.0.1:${(callback.address() as AddressInfo).port}/callback`
})
test.afterAll(() => {
  callback?.close()
})

async function register(request: APIRequestContext, name: string): Promise<string> {
  const response = await request.post('/oauth/register', {
    data: { client_name: name, redirect_uris: [redirectUri], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] },
  })
  expect(response.status()).toBe(201)
  return ((await response.json()) as { client_id: string }).client_id
}

function authorizeUrl(clientId: string, resource: string, verifier: string): string {
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'docket:read docket:write',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    resource,
    state: 'qs-state',
  })
  return `/oauth/authorize?${query}`
}

const backAtCallback = () => new RegExp(`^${redirectUri.replace(/[.?]/g, '\\$&')}\\?`)

/** Allows the personal consent screen, then trades the code for a token at the bare address. */
async function allowAndExchange(page: Page, request: APIRequestContext, clientId: string, verifier: string, resource: string): Promise<string> {
  await page.getByRole('button', { name: 'Allow' }).click()
  await page.waitForURL(backAtCallback())
  const code = new URL(page.url()).searchParams.get('code') ?? ''
  const exchanged = await request.post('/oauth/token', {
    form: { grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: redirectUri, code_verifier: verifier, resource },
  })
  expect(exchanged.status()).toBe(200)
  return ((await exchanged.json()) as { access_token: string }).access_token
}

/** Signs in through the fake GitHub from a page that sent the browser there. */
async function authorizeAtGitHub(page: Page, login: string) {
  await expect(page.getByRole('heading', { name: 'Fake GitHub' })).toBeVisible()
  await page.getByLabel('Login').fill(login)
  await page.getByRole('button', { name: 'Authorize' }).click()
}

test('AGENTS.md is served to anyone, as Markdown, naming this server’s one MCP address', async ({ playwright, baseURL }) => {
  // No cookies, no token: a bare request, as an assistant fetching it makes.
  const anonymous = await playwright.request.newContext({ baseURL })
  const response = await anonymous.get('/AGENTS.md')
  expect(response.status()).toBe(200)
  expect(response.headers()['content-type']).toBe('text/markdown; charset=utf-8')
  const text = await response.text()
  expect(text).toMatch(/^# Set up Docket\n/)
  expect(text).toContain(`claude mcp add --transport http --scope user docket ${baseURL}/mcp\n`)
  expect(text).toContain('Ask before turning on automatic capture')
  expect(text).not.toMatch(/\{\{|\[new\]|<!--/)
  await anonymous.dispose()
})

test('the hub offers both ways in, signed out', async ({ page, baseURL }) => {
  await page.goto('/quickstart')
  await expect(page.getByRole('heading', { name: 'Your AI forgets. Docket keeps the record.' })).toBeVisible()
  await expect(page.getByTestId('way-website')).toContainText('Start here')
  await expect(page.getByTestId('hub-one-line')).toContainText(`Set up Docket using ${new URL(baseURL ?? '').host}/AGENTS.md`)
  await page.getByTestId('way-agent').getByRole('button', { name: 'Copy' }).click()
  await expect(page).toHaveURL(/\/quickstart$/)
})

test('website first: sign in, a personal account with Me at once, pick Claude Code, copy one line, consent, and Me fills', async ({ page, request, baseURL }) => {
  const login = `sam${unique()}`
  await page.goto('/quickstart')
  await page.getByTestId('way-website').click()
  await expect(page).toHaveURL(/\/quickstart\/signin$/)
  await expect(page.getByRole('heading', { name: 'Give your AI a memory you can check.' })).toBeVisible()
  await page.getByTestId('quickstart-github').click()
  await authorizeAtGitHub(page, login)

  // Opening their case file: the account at their login, and Me, then on to picking the assistant.
  await expect(page.getByTestId('making')).toContainText(`/a/${login}`)
  await expect(page).toHaveURL(/\/quickstart\/assistant$/, { timeout: 15_000 })
  await expect(page.getByTestId('me-ready')).toHaveText('Me docket ready')
  await page.getByTestId('agent-claude').click()
  await page.getByTestId('surface-tool').click()
  await page.getByTestId('continue').click()

  await expect(page).toHaveURL(/\/quickstart\/connect\?agent=claude&surface=tool$/)
  await expect(page.getByRole('heading', { name: 'Connect Claude Code' })).toBeVisible()
  await expect(page.getByTestId('one-line')).toContainText(`Set up Docket using ${new URL(baseURL ?? '').host}/AGENTS.md`)
  await page.getByText('Rather run it yourself?').click()
  await expect(page.locator('pre.code')).toHaveText(`claude mcp add --transport http --scope user docket ${baseURL}/mcp`)
  await expect(page.getByTestId('connection-status')).toContainText('Waiting for Claude Code to sign in')

  // Claude Code signs in at the bare address, in this browser: the simpler consent screen, Me already ticked.
  const resource = `${baseURL}/mcp`
  const clientId = await register(request, 'Claude Code')
  const verifier = randomBytes(32).toString('base64url')
  const popup = await page.context().newPage()
  await popup.goto(authorizeUrl(clientId, resource, verifier))
  await expect(popup.getByTestId('consent-personal')).toBeVisible()
  await expect(popup.getByRole('heading', { name: 'Let Claude Code use your Docket?' })).toBeVisible()
  await expect(popup.getByRole('checkbox', { name: /Me/ })).toBeChecked()
  await expect(popup.getByTestId('redirect-host')).toContainText('127.0.0.1')
  // Naming it and read-only wait under More options, already filled in.
  await expect(popup.getByTestId('connection-name')).toBeHidden()
  await popup.getByText('More options').click()
  await expect(popup.getByTestId('connection-name')).toHaveValue(/^Claude Code/)
  await expect(popup.getByTestId('connection-read-only')).not.toBeChecked()
  const token = await allowAndExchange(popup, request, clientId, verifier, resource)
  await popup.close()

  // The connect step sees it sign in.
  await expect(page.getByTestId('connection-status')).toContainText('Connected: Claude Code', { timeout: 15_000 })
  await page.getByTestId('continue').click()
  await expect(page).toHaveURL(/\/quickstart\/remember\?agent=claude&surface=tool$/)
  await expect(page.getByTestId('capture-auto')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('what-happens')).toContainText('ask your permission')
  await expect(page.getByTestId('what-happens')).toContainText('~/.claude/settings.json')
  await page.getByTestId('continue').click()

  await expect(page).toHaveURL(/\/quickstart\/done\?agent=claude&surface=tool&capture=auto$/)
  await expect(page.getByRole('heading', { name: 'You’re on the record.' })).toBeVisible()
  await expect(page.getByTestId('me-empty')).toBeVisible()

  // The assistant remembers something through the bare address; Me shows it.
  const listed = await mcp(request, '/mcp', token, 'tools/call', { name: 'docket_list', arguments: {} })
  expect(listed.status()).toBe(200)
  expect(JSON.stringify(await listed.json())).toContain('"docket":"me"')
  // Me starts from the personal-knowledge template, which has notes.
  const remembered = await mcp(request, '/mcp', token, 'tools/call', {
    name: 'docket_remember',
    arguments: { docket: 'me', id: `note.quickstart-${login}`, type: 'note', title: 'Set up Docket', body: 'Sam set up Docket today.', evidence: [{ note: 'They said so while setting it up.' }] },
  })
  expect(remembered.status()).toBe(200)
  const body = (await remembered.json()) as { result?: { isError?: boolean; content?: { text: string }[] } }
  expect(body.result?.isError, JSON.stringify(body)).toBeFalsy()
  await expect(page.getByTestId('record-count')).toHaveText('1 record', { timeout: 15_000 })
  await expect(page.getByTestId('me-docket')).toContainText('Set up Docket')
})

test('agent first: the assistant connects the bare address; a first-time person signs in, has their Docket made, and allows it with Me ticked', async ({ browser, request, baseURL }) => {
  const login = `pat${unique()}`
  const resource = `${baseURL}/mcp`
  // Unauthenticated, the bare address points the client at its own metadata, which names this server.
  const anonymous = await request.post('/mcp', { data: { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} } })
  expect(anonymous.status()).toBe(401)
  expect(anonymous.headers()['www-authenticate']).toContain(`resource_metadata="${baseURL}/.well-known/oauth-protected-resource/mcp"`)
  const prm = (await (await request.get('/.well-known/oauth-protected-resource/mcp')).json()) as Record<string, unknown>
  expect(prm).toMatchObject({ resource, authorization_servers: [baseURL] })

  const clientId = await register(request, 'Codex')
  const verifier = randomBytes(32).toString('base64url')
  const page = await (await browser.newContext()).newPage()
  await page.goto(authorizeUrl(clientId, resource, verifier))
  await expect(page).toHaveURL(/\/signin\?next=%2Foauth%2Fconsent%2F/)
  await page.getByRole('link', { name: 'Continue with GitHub' }).click()
  await authorizeAtGitHub(page, login)

  // First time: "Opening your case file", then the question, with Me ticked.
  await expect(page.getByRole('heading', { name: 'Let Codex use your Docket?' })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole('checkbox', { name: /Me/ })).toBeChecked()
  const token = await allowAndExchange(page, request, clientId, verifier, resource)

  const listed = await mcp(request, '/mcp', token, 'tools/call', { name: 'docket_list', arguments: {} })
  expect(listed.status()).toBe(200)
  expect((await listed.json()) as unknown).toMatchObject({ result: { structuredContent: { dockets: [{ docket: 'me', name: 'Me', can: expect.arrayContaining(['read', 'write']) }] } } })
  // The same token at the account's own address reaches the same Docket; another account's address refuses it.
  expect((await mcp(request, `/mcp/${login}`, token, 'tools/list')).status()).toBe(200)
  expect((await mcp(request, '/mcp/someone-else', token, 'tools/list')).status()).toBe(401)
  await page.context().close()
})

test('agent first, seen in the assistant: a click-through of Claude Code following AGENTS.md, asking before capture', async ({ page }) => {
  await page.goto('/quickstart/agent')
  await expect(page.getByRole('heading', { name: /^Already talking to an AI\? Just ask it/ })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Read exactly what your assistant reads' })).toHaveAttribute('href', '/AGENTS.md')
  await page.getByRole('link', { name: 'Claude Code' }).click()
  await expect(page).toHaveURL(/\/quickstart\/agent\/claude\/tool$/)
  const chat = page.getByTestId('simulation')
  await page.getByTestId('advance').click()
  await chat.getByRole('button', { name: 'Go ahead' }).click()
  await expect(chat).toContainText('claude mcp add --transport http --scope user docket')
  await chat.getByRole('button', { name: 'Continue with GitHub' }).click()
  await chat.getByRole('button', { name: 'Allow' }).click()
  await chat.getByRole('button', { name: 'Yes' }).click()
  await expect(chat).toContainText('Turn it on?')
  await chat.getByRole('button', { name: 'Turn it on' }).click()
  await expect(chat).toContainText('npx -y @chrisjowen/docket@0.17.0 capture --event session-end --agent claude-code')
  await expect(page.getByText('That’s the whole flow.')).toBeVisible({ timeout: 10_000 })
})

test('a first sign-in from the sign-in page starts the quick start; Set up a team keeps the wizard', async ({ page }) => {
  const login = `newcomer${unique()}`
  await page.goto('/signin')
  await page.getByRole('link', { name: 'Continue with GitHub' }).click()
  await authorizeAtGitHub(page, login)
  await expect(page).toHaveURL(/\/quickstart\/assistant$/, { timeout: 15_000 })
  await page.getByRole('link', { name: 'Set up a team' }).click()
  await expect(page).toHaveURL(/\/start$/)
  // Their personal account is not counted against the one account a person may own: a team can still be made.
  await expect(page.getByRole('button', { name: 'Create account' })).toBeVisible()
})
