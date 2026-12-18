export const providerRunTypes = Object.freeze([
  "LLM",
  "TTS",
] as const);

export const providerRunCostTypes = Object.freeze([
  "LLM",
  "TTS",
] as const);

export const providerRunCostUnits = Object.freeze([
  "TOKEN",
  "CHARACTER",
] as const);

export const providerRunTerminalStatuses = Object.freeze([
  "SUCCEEDED",
  "FAILED",
  "UNKNOWN",
] as const);

export type ProviderRunTerminalStatus =
  (typeof providerRunTerminalStatuses)[number];

export const providerRunCostStatuses = Object.freeze([
  "CONFIRMED",
  "ESTIMATED",
] as const);

export type ProviderRunType =
  (typeof providerRunTypes)[number];

export type ProviderRunCostType =
  (typeof providerRunCostTypes)[number];

export type ProviderRunCostUnit =
  (typeof providerRunCostUnits)[number];

export type ProviderRunCostStatus =
  (typeof providerRunCostStatuses)[number];

export interface LLMProviderRunMetadataV1 {
  readonly version: 1;
  readonly model: string;
  readonly attemptNumber: number;
  readonly maxAttempts: number;
  readonly correlationId: string;
  readonly promptVersion: string;
  readonly inputHash: string;
}

export interface TTSProviderRunMetadataV1 {
  readonly version: 1;
  readonly family: string;
  readonly sku: string;
  readonly attemptNumber: number;
  readonly maxAttempts: number;
  readonly correlationId: string;
  readonly generationId: string;
  readonly scriptVersionId: string;
  readonly voiceConfigVersion: string;
  readonly voiceConfigHash: string;
  readonly ssmlHash: string;
  readonly countingPolicyId: string;
  readonly countingPolicyVersion: string;
  readonly countingPolicyHash: string;
  readonly pricingPolicyId: string;
  readonly pricingPolicyVersion: string;
  readonly pricingPolicyHash: string;
  readonly quotaPolicyId: string;
  readonly quotaPolicyVersion: string;
  readonly quotaPolicyHash: string;
  readonly inputCharacters: number;
  readonly billableCharacters: number;
}

export interface LLMProviderRunStartInput {
  readonly id: string;
  readonly workspaceId: string;
  readonly providerType: "LLM";
  readonly providerName: string;
  readonly operation: string;
  readonly requestFingerprint: string;
  readonly startedAt: Date;
  readonly metadata: LLMProviderRunMetadataV1;
}

export interface TTSProviderRunStartInput {
  readonly id: string;
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly providerType: "TTS";
  readonly providerName: string;
  readonly operation: string;
  readonly requestFingerprint: string;
  readonly startedAt: Date;
  readonly metadata: TTSProviderRunMetadataV1;
}

export type ProviderRunStartContract =
  | LLMProviderRunStartInput
  | TTSProviderRunStartInput;

export interface LLMProviderRunCostInput {
  readonly id: string;
  readonly costType: "LLM";
  readonly amountMinor: number;
  readonly currency: string;
  readonly quantity: number;
  readonly unit: "TOKEN";
  readonly status: ProviderRunCostStatus;
  readonly pricingVersion: string;
}

export interface TTSProviderRunCostInput {
  readonly id: string;
  readonly productionRunId: string;
  readonly costType: "TTS";
  readonly amountMinor: number;
  readonly currency: string;
  readonly quantity: number;
  readonly unit: "CHARACTER";
  readonly status: ProviderRunCostStatus;
  readonly pricingVersion: string;
}

export type ProviderRunCostContract =
  | LLMProviderRunCostInput
  | TTSProviderRunCostInput;

export interface LLMProviderRunFinalizeInput {
  readonly id: string;
  readonly workspaceId: string;
  readonly providerType: "LLM";
  readonly status: ProviderRunTerminalStatus;
  readonly externalRequestId: string | null;
  readonly inputUnits: number | null;
  readonly outputUnits: number | null;
  readonly latencyMs: number;
  readonly errorClassification: string | null;
  readonly errorCode: string | null;
  readonly finishedAt: Date;
  readonly cost: LLMProviderRunCostInput;
}

export interface TTSProviderRunFinalizeInput {
  readonly id: string;
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly providerType: "TTS";
  readonly status: ProviderRunTerminalStatus;
  readonly externalRequestId: string | null;
  readonly inputCharacters: number | null;
  readonly billableCharacters: number | null;
  readonly latencyMs: number;
  readonly errorClassification: string | null;
  readonly errorCode: string | null;
  readonly finishedAt: Date;
  readonly cost: TTSProviderRunCostInput;
}

export type ProviderRunFinalizeContract =
  | LLMProviderRunFinalizeInput
  | TTSProviderRunFinalizeInput;

export const providerRunContractInvalidCode =
  "PROVIDER_RUN_CONTRACT_INVALID";

export class ProviderRunContractError extends Error {
  public readonly code = providerRunContractInvalidCode;

  public constructor(message: string) {
    super(message);
    this.name = "ProviderRunContractError";
  }
}

type UnknownObject = Readonly<Record<string, unknown>>;

function invalid(message: string): never {
  throw new ProviderRunContractError(message);
}

function object(value: unknown, name: string): UnknownObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    invalid(`${name} must be an object`);
  }

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null) {
    invalid(`${name} must be a plain object`);
  }

  return value as UnknownObject;
}

function exactKeys(
  value: UnknownObject,
  allowed: readonly string[],
  name: string,
): void {
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") {
      invalid(`${name} must not contain symbol properties`);
    }

    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !("value" in descriptor)
    ) {
      invalid(`${name}.${key} must be an enumerable data property`);
    }

    if (!allowed.includes(key)) {
      invalid(`${name}.${key} is not allowed`);
    }
  }

  for (const key of allowed) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      invalid(`${name}.${key} is required`);
    }
  }
}

function text(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim() === "" || value.length > 1_024) {
    invalid(`${name} must be a non-blank bounded string`);
  }

  return value.trim();
}

function hash(value: unknown, name: string): string {
  const canonical = text(value, name);

  if (!/^[a-f0-9]{64}$/.test(canonical)) {
    invalid(`${name} must be a lowercase SHA-256 hash`);
  }

  return canonical;
}

function nonNegativeInteger(value: unknown, name: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    invalid(`${name} must be a non-negative safe integer`);
  }

  return value as number;
}

function positiveInteger(value: unknown, name: string): number {
  const result = nonNegativeInteger(value, name);
  if (result === 0) invalid(`${name} must be positive`);
  return result;
}

function date(value: unknown, name: string): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    invalid(`${name} must be a valid Date`);
  }

  return new Date(value.getTime());
}

function optionalText(value: unknown, name: string): string | null {
  return value === null ? null : text(value, name);
}

function status(value: unknown, name: string): ProviderRunTerminalStatus {
  if (value !== "SUCCEEDED" && value !== "FAILED" && value !== "UNKNOWN") {
    invalid(`${name} must be terminal`);
  }
  return value;
}

function costStatus(value: unknown): ProviderRunCostStatus {
  if (value !== "CONFIRMED" && value !== "ESTIMATED") {
    invalid("cost.status must be CONFIRMED or ESTIMATED");
  }
  return value;
}

function freeze<T>(value: T): T {
  return Object.freeze(value);
}

function llmMetadata(value: unknown): LLMProviderRunMetadataV1 {
  const source = object(value, "metadata");
  exactKeys(source, ["version", "model", "attemptNumber", "maxAttempts", "correlationId", "promptVersion", "inputHash"], "metadata");
  const attemptNumber = positiveInteger(source.attemptNumber, "metadata.attemptNumber");
  const maxAttempts = positiveInteger(source.maxAttempts, "metadata.maxAttempts");
  if (attemptNumber > maxAttempts) invalid("metadata.attemptNumber must not exceed metadata.maxAttempts");
  if (source.version !== 1) invalid("metadata.version must be 1");
  return freeze({ version: 1, model: text(source.model, "metadata.model"), attemptNumber, maxAttempts, correlationId: text(source.correlationId, "metadata.correlationId"), promptVersion: text(source.promptVersion, "metadata.promptVersion"), inputHash: hash(source.inputHash, "metadata.inputHash") });
}

function ttsMetadata(value: unknown): TTSProviderRunMetadataV1 {
  const source = object(value, "metadata");
  const keys = ["version", "family", "sku", "attemptNumber", "maxAttempts", "correlationId", "generationId", "scriptVersionId", "voiceConfigVersion", "voiceConfigHash", "ssmlHash", "countingPolicyId", "countingPolicyVersion", "countingPolicyHash", "pricingPolicyId", "pricingPolicyVersion", "pricingPolicyHash", "quotaPolicyId", "quotaPolicyVersion", "quotaPolicyHash", "inputCharacters", "billableCharacters"];
  exactKeys(source, keys, "metadata");
  if (source.version !== 1) invalid("metadata.version must be 1");
  const attemptNumber = positiveInteger(source.attemptNumber, "metadata.attemptNumber");
  const maxAttempts = positiveInteger(source.maxAttempts, "metadata.maxAttempts");
  const inputCharacters = nonNegativeInteger(source.inputCharacters, "metadata.inputCharacters");
  const billableCharacters = nonNegativeInteger(source.billableCharacters, "metadata.billableCharacters");
  if (attemptNumber > maxAttempts) invalid("metadata.attemptNumber must not exceed metadata.maxAttempts");
  if (billableCharacters > inputCharacters) invalid("metadata.billableCharacters must not exceed metadata.inputCharacters");
  return freeze({ version: 1, family: text(source.family, "metadata.family"), sku: text(source.sku, "metadata.sku"), attemptNumber, maxAttempts, correlationId: text(source.correlationId, "metadata.correlationId"), generationId: text(source.generationId, "metadata.generationId"), scriptVersionId: text(source.scriptVersionId, "metadata.scriptVersionId"), voiceConfigVersion: text(source.voiceConfigVersion, "metadata.voiceConfigVersion"), voiceConfigHash: hash(source.voiceConfigHash, "metadata.voiceConfigHash"), ssmlHash: hash(source.ssmlHash, "metadata.ssmlHash"), countingPolicyId: text(source.countingPolicyId, "metadata.countingPolicyId"), countingPolicyVersion: text(source.countingPolicyVersion, "metadata.countingPolicyVersion"), countingPolicyHash: hash(source.countingPolicyHash, "metadata.countingPolicyHash"), pricingPolicyId: text(source.pricingPolicyId, "metadata.pricingPolicyId"), pricingPolicyVersion: text(source.pricingPolicyVersion, "metadata.pricingPolicyVersion"), pricingPolicyHash: hash(source.pricingPolicyHash, "metadata.pricingPolicyHash"), quotaPolicyId: text(source.quotaPolicyId, "metadata.quotaPolicyId"), quotaPolicyVersion: text(source.quotaPolicyVersion, "metadata.quotaPolicyVersion"), quotaPolicyHash: hash(source.quotaPolicyHash, "metadata.quotaPolicyHash"), inputCharacters, billableCharacters });
}

function commonStart(source: UnknownObject) {
  return { id: text(source.id, "id"), workspaceId: text(source.workspaceId, "workspaceId"), providerName: text(source.providerName, "providerName"), operation: text(source.operation, "operation"), requestFingerprint: hash(source.requestFingerprint, "requestFingerprint"), startedAt: date(source.startedAt, "startedAt") };
}

export function createProviderRunStartContract(value: unknown): ProviderRunStartContract {
  const source = object(value, "start");
  const providerType = source.providerType;
  if (providerType === "LLM") {
    exactKeys(source, ["id", "workspaceId", "providerType", "providerName", "operation", "requestFingerprint", "startedAt", "metadata"], "start");
    return freeze({ ...commonStart(source), providerType, metadata: llmMetadata(source.metadata) });
  }
  if (providerType === "TTS") {
    exactKeys(source, ["id", "workspaceId", "productionRunId", "providerType", "providerName", "operation", "requestFingerprint", "startedAt", "metadata"], "start");
    return freeze({ ...commonStart(source), productionRunId: text(source.productionRunId, "productionRunId"), providerType, metadata: ttsMetadata(source.metadata) });
  }
  return invalid("start.providerType must be LLM or TTS");
}

function cost(value: unknown, providerType: ProviderRunType): ProviderRunCostContract {
  const source = object(value, "cost");
  const common = { id: text(source.id, "cost.id"), amountMinor: nonNegativeInteger(source.amountMinor, "cost.amountMinor"), currency: text(source.currency, "cost.currency"), quantity: nonNegativeInteger(source.quantity, "cost.quantity"), status: costStatus(source.status), pricingVersion: text(source.pricingVersion, "cost.pricingVersion") };
  if (providerType === "LLM") {
    exactKeys(source, ["id", "costType", "amountMinor", "currency", "quantity", "unit", "status", "pricingVersion"], "cost");
    if (source.costType !== "LLM" || source.unit !== "TOKEN") invalid("LLM cost must use LLM/TOKEN");
    return freeze({ ...common, costType: "LLM", unit: "TOKEN" });
  }
  exactKeys(source, ["id", "productionRunId", "costType", "amountMinor", "currency", "quantity", "unit", "status", "pricingVersion"], "cost");
  if (source.costType !== "TTS" || source.unit !== "CHARACTER") invalid("TTS cost must use TTS/CHARACTER");
  return freeze({ ...common, productionRunId: text(source.productionRunId, "cost.productionRunId"), costType: "TTS", unit: "CHARACTER" });
}

export function createProviderRunFinalizeContract(value: unknown): ProviderRunFinalizeContract {
  const source = object(value, "finalize");
  const providerType = source.providerType;
  const common = { id: text(source.id, "id"), workspaceId: text(source.workspaceId, "workspaceId"), status: status(source.status, "status"), externalRequestId: optionalText(source.externalRequestId, "externalRequestId"), latencyMs: nonNegativeInteger(source.latencyMs, "latencyMs"), errorClassification: optionalText(source.errorClassification, "errorClassification"), errorCode: optionalText(source.errorCode, "errorCode"), finishedAt: date(source.finishedAt, "finishedAt") };
  if (providerType === "LLM") {
    exactKeys(source, ["id", "workspaceId", "providerType", "status", "externalRequestId", "inputUnits", "outputUnits", "latencyMs", "errorClassification", "errorCode", "finishedAt", "cost"], "finalize");
    const inputUnits = source.inputUnits === null ? null : nonNegativeInteger(source.inputUnits, "inputUnits");
    const outputUnits = source.outputUnits === null ? null : nonNegativeInteger(source.outputUnits, "outputUnits");
    return freeze({ ...common, providerType, inputUnits, outputUnits, cost: cost(source.cost, providerType) as LLMProviderRunCostInput });
  }
  if (providerType === "TTS") {
    exactKeys(source, ["id", "workspaceId", "productionRunId", "providerType", "status", "externalRequestId", "inputCharacters", "billableCharacters", "latencyMs", "errorClassification", "errorCode", "finishedAt", "cost"], "finalize");
    const inputCharacters = source.inputCharacters === null ? null : nonNegativeInteger(source.inputCharacters, "inputCharacters");
    const billableCharacters = source.billableCharacters === null ? null : nonNegativeInteger(source.billableCharacters, "billableCharacters");
    if (inputCharacters !== null && billableCharacters !== null && billableCharacters > inputCharacters) invalid("billableCharacters must not exceed inputCharacters");
    const productionRunId = text(source.productionRunId, "productionRunId");
    const ttsCost = cost(source.cost, providerType) as TTSProviderRunCostInput;
    if (ttsCost.productionRunId !== productionRunId) invalid("cost.productionRunId must match productionRunId");
    return freeze({ ...common, productionRunId, providerType, inputCharacters, billableCharacters, cost: ttsCost });
  }
  return invalid("finalize.providerType must be LLM or TTS");
}
