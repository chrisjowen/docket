// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from 'vitest/config'

// The suite runs with the beta's roomier limits; the free limits have tests of their own (tests/setup/beta-limits.ts).
export default defineConfig({ test: { setupFiles: ['../../tests/setup/beta-limits.ts'] } })
