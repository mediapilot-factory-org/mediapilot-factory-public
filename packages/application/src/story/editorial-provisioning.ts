import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { DomainError } from "@mediapilot/domain";

import type {
  CreateEditorialSourceInput,
  CreateEditorialSourceItemInput,
  CreateVerifiedStoryFactInput,
  DecideSourceItemSafetyInput,
  EditorialProvisioningRepository,
  MarkStoryReadyForReviewInput,
  StartStoryResearchInput,
  VerifyStorySourceInput,
} from "./editorial-provisioning.repository.js";

function invalid(message: string, field: string): never {
  throw new DomainError("EDITORIAL_PROVISIONING_INVALID", message, { field });
}

function nonBlank(value: unknown, field: string, maximum = 10_000): string {
  if (typeof value !== "string" || value.trim() === "" || value.length > maximum) {
    return invalid(`The field "${field}" must be non-blank and at most ${maximum} characters.`, field);
  }
  return value.trim();
}

function nullableNonBlank(value: string | null, field: string, maximum = 2_000): string | null {
  return value === null ? null : nonBlank(value, field, maximum);
}

function httpsUrl(value: string, field: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return invalid(`The field "${field}" must be an absolute HTTPS URL.`, field);
  }
  if (
    parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "" ||
    parsed.hash !== "" || isIP(parsed.hostname) !== 0 ||
    !parsed.hostname.includes(".") || parsed.hostname === "localhost" ||
    parsed.hostname.endsWith(".localhost") || parsed.hostname.endsWith(".local") ||
    parsed.hostname.endsWith(".internal") || parsed.hostname.endsWith(".home.arpa")
  ) {
    return invalid(`The field "${field}" must be a credential-free absolute HTTPS URL.`, field);
  }
  return parsed.toString();
}

function assertVersion(value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    invalid("expectedStoryVersion must be a positive integer.", "expectedStoryVersion");
  }
}

export class CreateEditorialSource {
  public constructor(private readonly repository: EditorialProvisioningRepository) {}
  public execute(input: CreateEditorialSourceInput) {
    if (!Number.isInteger(input.trustScore) || input.trustScore < 0 || input.trustScore > 100) {
      invalid("trustScore must be an integer between 0 and 100.", "trustScore");
    }
    return this.repository.createSource({
      ...input,
      name: nonBlank(input.name, "name", 300),
      baseUrl: input.baseUrl === null ? null : httpsUrl(input.baseUrl, "baseUrl"),
      language: nullableNonBlank(input.language, "language", 35),
    });
  }
}

export class CreateEditorialSourceItem {
  public constructor(private readonly repository: EditorialProvisioningRepository) {}
  public execute(input: Omit<CreateEditorialSourceItemInput, "contentHash">) {
    const contentText = nonBlank(input.contentText, "contentText", 1_000_000);
    return this.repository.createSourceItem({
      ...input,
      externalId: nullableNonBlank(input.externalId, "externalId", 500),
      canonicalUrl: httpsUrl(input.canonicalUrl, "canonicalUrl"),
      title: nonBlank(input.title, "title", 500),
      contentText,
      contentHash: createHash("sha256").update(contentText, "utf8").digest("hex"),
    });
  }
}

export class DecideSourceItemSafety {
  public constructor(private readonly repository: EditorialProvisioningRepository) {}
  public execute(input: DecideSourceItemSafetyInput) {
    return this.repository.decideSourceItemSafety(input);
  }
}

export class StartStoryResearch {
  public constructor(private readonly repository: EditorialProvisioningRepository) {}
  public execute(input: StartStoryResearchInput) {
    assertVersion(input.expectedStoryVersion);
    return this.repository.startStoryResearch(input);
  }
}

export class VerifyStorySource {
  public constructor(private readonly repository: EditorialProvisioningRepository) {}
  public execute(input: VerifyStorySourceInput) {
    assertVersion(input.expectedStoryVersion);
    return this.repository.verifyStorySource({
      ...input,
      claimNotes: nullableNonBlank(input.claimNotes, "claimNotes", 2_000),
    });
  }
}

export class CreateVerifiedStoryFact {
  public constructor(private readonly repository: EditorialProvisioningRepository) {}
  public execute(input: CreateVerifiedStoryFactInput) {
    assertVersion(input.expectedStoryVersion);
    if (!Number.isFinite(input.confidence) || input.confidence < 0 || input.confidence > 1) {
      invalid("confidence must be between 0 and 1.", "confidence");
    }
    const sourceRefs = [...new Set(input.sourceRefs)];
    if (sourceRefs.length === 0 || sourceRefs.length !== input.sourceRefs.length) {
      invalid("sourceRefs must contain at least one unique SourceItem id.", "sourceRefs");
    }
    return this.repository.createVerifiedStoryFact({
      ...input,
      statement: nonBlank(input.statement, "statement", 10_000),
      sourceRefs,
    });
  }
}

export class MarkStoryReadyForReview {
  public constructor(private readonly repository: EditorialProvisioningRepository) {}
  public execute(input: MarkStoryReadyForReviewInput) {
    assertVersion(input.expectedStoryVersion);
    return this.repository.markStoryReadyForReview(input);
  }
}
