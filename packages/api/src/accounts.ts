import { z } from 'zod'

import { acct, op, SESSION, withAcct } from './define.js'

/**
 * The account's own pages - its users, settings, roles, system accounts,
 * templates and audit log - beside the resource operations in
 * operations.ts: what each page reads in one call, with the checks the page
 * makes. A page view answers in the page's own shape (its fields camelCase,
 * as the page's components read them); the resources it shows are changed
 * through the resource operations (invites, grants, members...).
 */

const timestamp = z.iso.datetime({ offset: true })
/** Described by the view that draws it, not here. */
const loose = z.record(z.string(), z.unknown())

/**
 * Users, as its page shows them (`members.overview`): the people of the
 * account, each with their role on the whole account and every grant they
 * hold (as `grants.list` describes a grant, in the page's words); grants to
 * everyone; for whoever manages access somewhere, the places they may invite
 * to and the invites they may manage; emails only for whoever manages access
 * on the whole account; the seats used.
 */
export const MembersOverview = z.object({
  me: z.string().nullable(),
  manage: z.boolean(),
  manageAccount: z.boolean(),
  isOwner: z.boolean(),
  limit: z.number().int(),
  seats: z.number().int(),
  systemAccounts: z.number().int(),
  roles: z.array(loose),
  invitePlaces: z.array(z.object({ key: z.string(), label: z.string() })),
  everyone: z.array(loose),
  people: z.array(
    z
      .object({
        id: z.string(),
        login: z.string(),
        name: z.string().nullable(),
        email: z.string().nullable(),
        owner: z.boolean(),
        guest: z.boolean(),
        role: z.string(),
        accountRole: z.string().nullable(),
        grants: z.array(loose),
        joinedAt: timestamp.nullable(),
        lastSeenAt: timestamp.nullable(),
      })
      .loose(),
  ),
  invites: z.array(loose),
  accountPlace: z.string(),
})

/** Settings › System accounts, as its page shows it (`system-accounts.overview`). */
export const SystemAccountsOverview = z.object({
  roles: z.array(loose),
  /** Where the caller may give a new one access, named as the API names places. */
  places: z.array(z.object({ key: z.string(), label: z.string() })),
  accounts: z.array(loose),
  /** For the account's owners: tokens about to expire or just expired. */
  notices: z.array(loose),
})

/** One system account, as its page shows it (`system-accounts.detail`). */
export const SystemAccountDetail = z.object({
  created: z.boolean(),
  account: loose,
  mayChange: z.boolean(),
  grants: z.array(loose),
  roles: z.array(loose),
  places: z.array(z.object({ key: z.string(), label: z.string() })),
  /** The dockets a new token may name: those it reaches now. */
  reachable: z.array(z.object({ id: z.string(), slug: z.string(), name: z.string(), readOnly: z.boolean() })),
  expiryChoices: z.array(z.number().int()),
  defaultDays: z.number().int(),
  tokens: z.array(loose),
  notices: z.array(loose),
})

/**
 * The audit log, as its page shows it (`audit.overview`): in full, with the hash chain's verdict, for whoever sees
 * audit on the account; the caller's own entries otherwise; one request's with `request`.
 */
export const AuditOverview = z.object({
  full: z.boolean(),
  verdict: loose.nullable(),
  request: z.string().nullable(),
  events: z.array(
    z.object({
      id: z.string(),
      at: timestamp,
      actor: z.string(),
      action: z.string(),
      target: z.array(z.string()),
      outcome: z.string(),
      ip: z.string().nullable(),
      latencyMs: z.number().nullable(),
    }),
  ),
})

/**
 * The account's ontology templates, as their page shows them (`templates.overview`): its own (saved from a docket's
 * published ontology, never its documents), the built-in ones read-only, and the dockets one may be saved from.
 */
export const TemplatesOverview = z.object({
  templates: z.array(loose),
  builtIn: z.array(loose),
  dockets: z.array(z.object({ id: z.string(), name: z.string(), slug: z.string() })),
  max: z.number().int(),
})

const templateDetails = {
  name: z.string().max(80).optional(),
  description: z.string().max(500).optional(),
  tags: z.string().max(300).optional().describe('Comma-separated'),
}
const template = withAcct({ id: z.string().min(1).max(80) })

/** A space's Dockets tab (`spaces.overview`): every docket in it the caller sees, how far each is filed, and their access there. */
export const SpaceOverview = z.object({
  inSpace: z.array(
    z.object({
      slug: z.string(),
      name: z.string(),
      /** False for one they see but may not read: listed, never opened. */
      open: z.boolean(),
      documents: z.number().int().nullable(),
      standing: z.enum(['active', 'dormant']).nullable(),
      updatedAt: timestamp.nullable(),
    }),
  ),
  /** Their access on the space, in a word: Owner, Admin, Can write... */
  you: z.string(),
})

/** The account's casebook (`accounts.casebook`): every docket the caller reads, its documents and its filings month by month. */
export const Casebook = z.object({
  casebook: z.array(
    z.object({
      slug: z.string(),
      documents: z.number().int(),
      /** Filings (activity log entries) a month, oldest first, up to this month. */
      filings: z.array(z.number().int()),
      standing: z.enum(['active', 'dormant']),
      updatedAt: timestamp,
    }),
  ),
  /** How many members the account has. */
  members: z.number().int(),
})

/**
 * New docket in a space, as its page offers it (`dockets.new`): the templates to start from (built-in and the
 * account's own), the dockets whose ontology may be copied, the caller's AI drafts waiting for review there, and
 * whom they may give initial access - beside everyone who reaches every docket in the space already.
 */
export const NewDocket = z.object({
  catalogue: z.array(loose),
  copyable: z.array(z.object({ id: z.string(), slug: z.string(), name: z.string() })),
  drafts: z.array(z.object({ id: z.string(), name: z.string(), slug: z.string(), updatedAt: timestamp })),
  manageTemplates: z.boolean(),
  maxDescription: z.number().int(),
  full: z.boolean(),
  limit: z.number().int(),
  initialAccess: z.object({
    gives: z.boolean(),
    people: z.array(z.object({ id: z.string(), label: z.string() })),
    roles: z.array(z.object({ id: z.string(), name: z.string() })),
    already: z.array(z.object({ id: z.string(), name: z.string(), kind: z.string(), summary: z.string() })),
  }),
})

const inSpace = withAcct({ space: z.string().min(1).max(40) })

const systemAccount = withAcct({ id: z.string().min(1).max(80) })

const draft = withAcct({ id: z.string().min(1).max(100) })
const draftYaml = z.string().max(512 * 1024)

/**
 * A new docket's AI-drafted ontology, as its review page shows it in the
 * schema editor before the docket exists (`docket-drafts.get`): the draft,
 * what the account attests about evidence (no documents use anything yet),
 * and what the editor offers.
 */
export const DocketDraftView = z.object({
  pending: z.object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    yaml: z.string(),
    message: z.string().nullable(),
    source: z.string(),
    author: z.string(),
    /** The space New docket was opened from. */
    space: z.object({ slug: z.string(), name: z.string() }).nullable(),
    /** How many grants of initial access making it gives. */
    access: z.number().int(),
  }),
  usage: z.object({ types: z.record(z.string(), z.number().int()), relationships: z.record(z.string(), z.number().int()) }),
  trust: z.object({ people: z.array(loose), registered: z.array(loose), repositories: z.array(loose), records: z.array(loose), manage: z.boolean() }),
  vocabulary: z.object({ icons: z.array(z.string()), attributeTypes: z.array(z.string()), locationFields: z.array(z.string()) }),
})

const draftNeeds = { capability: 'create', on: 'space', text: 'Its author, while they may still create dockets on its space' } as const

export const ACCOUNT_OPERATIONS = [
  op({
    id: 'members.overview',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/members/overview',
    tag: 'Users',
    summary: 'The Users page: the people of the account with their grants, the invites you may manage, and where you may invite to.',
    params: acct,
    auth: SESSION,
    needs: { capability: 'member', on: 'account', text: 'A member who is not a guest; invites and emails where you manage access' },
    response: MembersOverview,
    status: 200,
  }),
  op({
    id: 'accounts.casebook',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/casebook',
    tag: 'Accounts',
    summary: 'The casebook: every docket you read, with its documents and its filings month by month.',
    params: acct,
    needs: { capability: 'member', text: 'A member; only the dockets you read' },
    response: Casebook,
    status: 200,
  }),
  op({
    id: 'spaces.overview',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/spaces/{space}/overview',
    tag: 'Spaces',
    summary: "A space's Dockets tab: every docket in it you see, with its documents and when it last had a filing.",
    params: withAcct({ space: z.string().min(1).max(40) }),
    needs: { capability: 'member', on: 'space', text: 'Seeing the space' },
    response: SpaceOverview,
    status: 200,
  }),
  op({
    id: 'dockets.new',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/spaces/{space}/new-docket',
    tag: 'Dockets',
    summary: 'What New docket offers in a space: templates, dockets to copy, your AI drafts there, and whom you may give initial access.',
    params: inSpace,
    needs: { capability: 'create', on: 'space', text: 'Create dockets on the space' },
    response: NewDocket,
    status: 200,
  }),
  op({
    id: 'docket-drafts.create',
    method: 'POST',
    path: '/api/v1/accounts/{acct}/spaces/{space}/docket-drafts',
    tag: 'Dockets',
    summary: "Describe your domain: AI drafts a new docket's ontology from the closest template, kept as a draft to review before the docket is made.",
    params: inSpace,
    body: z.object({
      name: z.string().trim().min(1).max(80),
      slug: z.string().min(1).max(40),
      description: z.string().max(4000),
      grants: z.array(z.object({ who: z.string().min(1).max(80), role: z.string().min(1).max(80) })).max(50).optional(),
    }),
    needs: { capability: 'create', on: 'space', text: 'Create dockets on the space; Manage access there to give initial access' },
    response: z.object({ id: z.string() }),
    status: 201,
  }),
  op({
    id: 'docket-drafts.get',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/docket-drafts/{id}',
    tag: 'Dockets',
    summary: "A new docket's drafted ontology to review, before the docket exists: for its author alone (404 for anyone else, as for a draft that is gone).",
    params: draft,
    needs: draftNeeds,
    response: DocketDraftView,
    status: 200,
  }),
  op({
    id: 'docket-drafts.update',
    method: 'PUT',
    path: '/api/v1/accounts/{acct}/docket-drafts/{id}',
    tag: 'Dockets',
    summary: "Saves the draft's text and message as its author edits it; the text must be a docket ontology.",
    params: draft,
    body: z.object({ yaml: draftYaml, message: z.string().max(500).nullable().optional() }),
    needs: draftNeeds,
    response: z.object({ id: z.string() }),
    status: 200,
  }),
  op({
    id: 'docket-drafts.delete',
    method: 'DELETE',
    path: '/api/v1/accounts/{acct}/docket-drafts/{id}',
    tag: 'Dockets',
    summary: 'Discards the draft: nothing was made.',
    params: draft,
    needs: draftNeeds,
    response: null,
    status: 204,
  }),
  op({
    id: 'docket-drafts.accept',
    method: 'POST',
    path: '/api/v1/accounts/{acct}/docket-drafts/{id}/accept',
    tag: 'Dockets',
    summary:
      "Create docket: makes the docket in the draft's space with the text (when given, else the draft's) as its first published version and the initial access chosen on New docket, and the draft goes.",
    params: draft,
    body: z.object({ yaml: draftYaml.optional(), message: z.string().max(500).nullable().optional() }),
    needs: draftNeeds,
    response: z.object({
      docket: z.string().describe('The new docket’s slug'),
      /** Initial access that could not be given (the docket is made regardless); its Access tab shows it. */
      problem: z.string().nullable(),
    }),
    status: 201,
  }),
  op({
    id: 'docket-drafts.check',
    method: 'POST',
    path: '/api/v1/accounts/{acct}/docket-drafts/{id}/check',
    tag: 'Dockets',
    summary: "The editor's dry run for a docket not made yet: the text against no documents and no head. Writes nothing.",
    params: draft,
    body: z.object({ yaml: draftYaml, migration: z.array(loose).max(200).optional() }),
    needs: draftNeeds,
    response: z.object({ ok: z.boolean(), check: loose.optional(), invalid: z.array(loose).optional(), migration: z.array(loose).optional() }),
    status: 200,
  }),
  op({
    id: 'docket-drafts.convert',
    method: 'POST',
    path: '/api/v1/accounts/{acct}/docket-drafts/{id}/convert',
    tag: 'Dockets',
    summary: "Rewrites the text's legacy evidence settings as sources and policies, as the Schema tab's convert does. Writes nothing.",
    params: draft,
    body: z.object({ yaml: draftYaml }),
    needs: draftNeeds,
    response: z.object({ ok: z.boolean(), yaml: z.string().optional(), problem: z.string().optional() }).loose(),
    status: 200,
  }),
  op({
    id: 'docket-drafts.score',
    method: 'POST',
    path: '/api/v1/accounts/{acct}/docket-drafts/{id}/score',
    tag: 'Dockets',
    summary: "The Policies tab's preview for a docket not made yet: what a sample observation would score. Writes nothing.",
    params: draft,
    body: z.object({ yaml: draftYaml, source: z.string().min(1).max(64), about: z.string().max(100).optional(), instance: z.string().max(500).optional() }).loose(),
    needs: draftNeeds,
    response: z.object({ ok: z.boolean() }).loose(),
    status: 200,
  }),
  op({
    id: 'templates.overview',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/templates',
    tag: 'Templates',
    summary: "The account's ontology templates, the built-in ones, and the dockets a template may be saved from.",
    params: acct,
    needs: { capability: 'settings', on: 'account', text: 'Change settings on the account' },
    response: TemplatesOverview,
    status: 200,
  }),
  op({
    id: 'templates.create',
    method: 'POST',
    path: '/api/v1/accounts/{acct}/templates',
    tag: 'Templates',
    summary: "Saves a docket's published ontology (never its documents) as one of the account's templates; New docket offers it.",
    params: acct,
    body: z.object({ ...templateDetails, docket: z.string().min(1).max(80).describe('The docket to save, by id or slug, one you read') }),
    needs: { capability: 'settings', on: 'account', text: 'Change settings on the account, reading the docket' },
    response: z.object({ id: z.string(), name: z.string() }),
    status: 201,
  }),
  op({
    id: 'templates.update',
    method: 'PATCH',
    path: '/api/v1/accounts/{acct}/templates/{id}',
    tag: 'Templates',
    summary: 'Renames or describes a template, or with `docket` makes it hold that docket’s published ontology now.',
    params: template,
    body: z.object({ ...templateDetails, docket: z.string().min(1).max(80).optional() }),
    needs: { capability: 'settings', on: 'account', text: 'Change settings on the account, reading the docket' },
    response: z.object({ id: z.string(), name: z.string() }),
    status: 200,
  }),
  op({
    id: 'templates.delete',
    method: 'DELETE',
    path: '/api/v1/accounts/{acct}/templates/{id}',
    tag: 'Templates',
    summary: 'Deletes a template; dockets started from it keep their ontology.',
    params: template,
    needs: { capability: 'settings', on: 'account', text: 'Change settings on the account' },
    response: null,
    status: 204,
  }),
  op({
    id: 'audit.overview',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/audit/overview',
    tag: 'Oversight',
    summary: "The audit log page: everyone's entries and the chain's verdict for whoever sees audit on the account, your own otherwise.",
    params: acct,
    auth: SESSION,
    query: z.object({ request: z.string().max(100).optional() }),
    needs: { capability: 'read', on: 'anywhere', text: 'Read somewhere in the account; See audit and usage on it for everyone’s' },
    response: AuditOverview,
    status: 200,
  }),
  op({
    id: 'system-accounts.overview',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/system-accounts/overview',
    tag: 'System accounts',
    summary: 'Settings › System accounts: those that reach where you manage system accounts or access, and where you may give a new one access.',
    params: acct,
    needs: { capability: 'system', on: 'anywhere', text: 'Manage system accounts (or access) somewhere in the account' },
    response: SystemAccountsOverview,
    status: 200,
  }),
  op({
    id: 'system-accounts.detail',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/system-accounts/{id}/overview',
    tag: 'System accounts',
    summary: "One system account's page: its grants, its tokens, the dockets a new token may name, and whether you may change it.",
    params: systemAccount,
    query: z.object({ created: z.string().max(5).optional() }),
    needs: { capability: 'system', on: 'system-account', text: 'Manage system accounts on a place it reaches' },
    response: SystemAccountDetail,
    status: 200,
  }),
  op({
    id: 'system-accounts.update',
    method: 'PATCH',
    path: '/api/v1/accounts/{acct}/system-accounts/{id}',
    tag: 'System accounts',
    summary: 'Describes a system account: what it is for.',
    params: systemAccount,
    body: z.object({ description: z.string().max(200).nullable() }),
    needs: { capability: 'system', on: 'system-account', text: 'Manage system accounts on every place it reaches' },
    response: null,
    status: 204,
  }),
  op({
    id: 'system-accounts.tokens.update',
    method: 'PATCH',
    path: '/api/v1/accounts/{acct}/system-accounts/{id}/tokens/{token}',
    tag: 'System accounts',
    summary: "Renames one of a system account's tokens.",
    params: withAcct({ id: z.string().min(1).max(80), token: z.string().min(1).max(80) }),
    body: z.object({ name: z.string().max(80) }),
    needs: { capability: 'system', on: 'system-account', text: 'Manage system accounts on every place it reaches' },
    response: null,
    status: 204,
  }),
] as const
