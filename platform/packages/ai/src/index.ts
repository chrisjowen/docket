// SPDX-License-Identifier: AGPL-3.0-only
/**
 * AI via OpenRouter, with per-team caps (§11): one capped key per org (or a
 * shared platform key, capped by metering alone), every call metered, owners
 * warned at 80% and calls refused at 100%. Search never goes through here.
 */
export { AI_ALLOWANCE, DEFAULT_AI_ALLOWANCE, aiTierOf, configureAiAllowance, heavyAiRefusal, maxCapFor, usd } from './allowance.js'
export type { AiAllowance, AiTier, HeavyAiFeature } from './allowance.js'
export {
  AiCapReached,
  CapError,
  WARN_AT,
  aiCaps,
  capOf,
  setCap,
} from './caps.js'
export type { AiCaps, CapStatus, CapWarning, CapsDeps, SpaceCapStatus } from './caps.js'
export { AiNotConfigured, ProviderKeyError, openRouterKeys, orgAiKeys, spaceAiKeys } from './keys.js'
export type { AiKeyMode, KeyOutcome, OrgAiKeys, OrgAiKeysDeps, OrgKeys, SpaceAiKeys, SpaceAiKeysDeps, SpaceKey } from './keys.js'
export {
  MODEL_USES,
  MODEL_USE_INFO,
  NO_SETTINGS,
  PROVIDERS,
  PROVIDER_INFO,
  SettingsError,
  docketCapScope,
  isProvider,
  modelChoices,
  placeAiSettings,
  placesWithSettings,
  providerKeyInfo,
  providerModel,
  resolveAiSettings,
  resolveChain,
  saveAiSettings,
  settingsChain,
  spaceOfDocket,
} from './settings.js'
export type {
  AiPlace,
  AiSettingsAt,
  PlaceAiSettings,
  Provider,
  ProviderKeyInfo,
  ResolvedAiSettings,
  ResolvedModel,
  SaveAiSettings,
  SettingsChain,
  SettingsSource,
} from './settings.js'
export { auditCapWarning } from './notify.js'
export { MODEL_ALLOWLIST, chatOf, configureModels, meteredModel, meteredTurns, modelAllowlist, openRouterModels } from './models.js'
export type { AiDeps, MeteredCall, ModelClient, ModelUse, Models, TurnModel } from './models.js'
export { OPENROUTER_API, OpenRouterError, PRIVACY_ROUTING, openRouterClient } from './openrouter-client.js'
export type {
  ChatMessage,
  ChatResult,
  ChatUsage,
  OpenRouterClient,
  OpenRouterOptions,
  ProvisionedKey,
  ToolCall,
  TurnMessage,
  TurnResult,
  TurnTool,
} from './openrouter-client.js'
export { actorMonthSpend, monthOf, monthSpend, recordUsage, spaceMonthSpend } from './usage.js'
export type { PaidBy, Purpose, UsageRecord } from './usage.js'
