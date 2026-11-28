// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A docket's graph as the API serves it (`dockets.graph`): docket-ui's
 * `UiGraph`, each record with its standing, and the trust bands and pending
 * proposals. Types only: the pages that draw it read it from the API.
 */
export type { CloudEntity, CloudGraph, Explained } from '@docket/platform-canonical-store'
