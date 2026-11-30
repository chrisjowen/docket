// SPDX-License-Identifier: Apache-2.0
/** Confidence bands as the schema editor names and colours them. */

export type Band = 'established' | 'probable' | 'unverified'

export const BAND_LABELS: Record<Band, string> = { established: 'Established', probable: 'Probable', unverified: 'Unverified' }

/** The stamp colour each band is drawn in. */
export const BAND_STAMP: Record<Band, 'ok' | 'warn' | 'red'> = { established: 'ok', probable: 'warn', unverified: 'red' }
