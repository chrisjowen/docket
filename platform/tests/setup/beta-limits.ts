// SPDX-License-Identifier: AGPL-3.0-only
// A Vitest setup file: the platform's suites run with the beta's roomier limits and the full AI tier, as an
// operator who raised them would (DOCKET_ACCOUNT_SEATS and the rest), so a fixture with several dockets, people
// and models needs no limit of its own. The free limits every account gets by default have tests of their own,
// which configure them explicitly. Relative imports: the same modules the packages import, whatever depends on what.
import { configureAiAllowance } from '../../packages/ai/src/allowance.js'
import { configureLimits } from '../../packages/tenancy/src/limits.js'

configureLimits({ DOCKET_ACCOUNTS_PER_PERSON: '1000', DOCKET_ACCOUNT_SEATS: '25', DOCKET_ACCOUNT_DOCKETS: '5', DOCKET_DOCUMENTS_PER_DOCKET: '10000' })
configureAiAllowance({ DOCKET_AI_MONTHLY_USD: '20', DOCKET_AI_MAX_MONTHLY_USD: '100', DOCKET_AI_TIER: 'full' })
