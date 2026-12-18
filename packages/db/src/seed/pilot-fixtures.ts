import {
  computeWorkflowContentHash,
} from "@mediapilot/application";
import {
  youtubeLongformWorkflowV1,
} from "@mediapilot/domain";

import {
  YOUTUBE_LONGFORM_WORKFLOW_V1_ID,
} from "../workflow/youtube-longform-v1.constants.js";

export const PILOT_FIXTURES = {
  workspace: {
    id: "00000000-0000-4000-8000-000000000701",
    name: "MediaPilot Pilot Workspace",
    slug: "mediapilot-pilot",
    status: "ACTIVE",
    defaultTimezone: "Europe/Paris",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },

  owner: {
    id: "00000000-0000-4000-8000-000000000702",
    email: "pilot-owner@example.invalid",
    displayName: "MediaPilot Pilot Owner",
    status: "ACTIVE",
    createdAt: "2026-01-01T00:00:00.000Z",
  },

  membership: {
    role: "OWNER",
    createdAt: "2026-01-01T00:00:00.000Z",
  },

  channelProfile: {
    id: "00000000-0000-4000-8000-000000000703",
    name: "MediaPilot Football Pilot",
    slug: "mediapilot-football-pilot",
    niche: "Football news and analysis",
    language: "fr",
    country: "FR",
    timezone: "Europe/Paris",
    status: "ACTIVE",
    automationLevel: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    version: 1,
  },

  sources: [
    {
      id: "00000000-0000-4000-8000-000000000704",
      name: "MediaPilot Primary Test Source",
      sourceType: "WEBSITE",
      baseUrl: "https://example.com/primary",
      language: "fr",
      trustScore: 90,
      fetchPolicy: {
        mode: "MANUAL",
      },
      status: "ACTIVE",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "00000000-0000-4000-8000-000000000705",
      name: "MediaPilot Corroborating Test Source",
      sourceType: "RSS",
      baseUrl: "https://example.com/corroborating",
      language: "fr",
      trustScore: 80,
      fetchPolicy: {
        mode: "MANUAL",
      },
      status: "ACTIVE",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  ],

  sourceItems: [
    {
      id: "00000000-0000-4000-8000-000000000706",
      sourceId: "00000000-0000-4000-8000-000000000704",
      externalId: "pilot-primary-001",
      canonicalUrl: "https://example.com/primary/pilot-primary-001",
      title: "Primary pilot source item",
      publishedAt: "2026-01-01T09:00:00.000Z",
      fetchedAt: "2026-01-01T10:00:00.000Z",
      contentText: "Primary factual material for the MediaPilot pilot Story.",
      contentHash:
        "1111111111111111111111111111111111111111111111111111111111111111",
      metadata: {
        fixture: true,
      },
      safetyStatus: "SAFE",
    },
    {
      id: "00000000-0000-4000-8000-000000000707",
      sourceId: "00000000-0000-4000-8000-000000000705",
      externalId: "pilot-corroborating-001",
      canonicalUrl:
        "https://example.com/corroborating/pilot-corroborating-001",
      title: "Corroborating pilot source item",
      publishedAt: "2026-01-01T09:05:00.000Z",
      fetchedAt: "2026-01-01T10:05:00.000Z",
      contentText:
        "Corroborating factual material for the MediaPilot pilot Story.",
      contentHash:
        "2222222222222222222222222222222222222222222222222222222222222222",
      metadata: {
        fixture: true,
      },
      safetyStatus: "SAFE",
    },
    {
      id: "00000000-0000-4000-8000-000000000708",
      sourceId: "00000000-0000-4000-8000-000000000704",
      externalId: "pilot-context-001",
      canonicalUrl: "https://example.com/primary/pilot-context-001",
      title: "Context pilot source item",
      publishedAt: "2026-01-01T09:10:00.000Z",
      fetchedAt: "2026-01-01T10:10:00.000Z",
      contentText: "Contextual material for the MediaPilot pilot Story.",
      contentHash:
        "3333333333333333333333333333333333333333333333333333333333333333",
      metadata: {
        fixture: true,
      },
      safetyStatus: "SAFE",
    },
  ],

  topicCandidate: {
    id: "00000000-0000-4000-8000-000000000709",
    title: "Pilot football topic",
    summary: "A deterministic topic candidate used by integration tests.",
    score: "0.95",
    noveltyScore: "0.90",
    relevanceScore: "0.95",
    riskScore: "0.10",
    status: "CONVERTED",
    createdAt: "2026-01-01T11:00:00.000Z",
    version: 1,
  },

  story: {
    id: "00000000-0000-4000-8000-000000000710",
    title: "Pilot football Story",
    angle: "Explain the event with verified facts and clear context.",
    promise: "Explain what the confirmed event changes.",
    whyNow: "The event has just been independently confirmed.",
    viewerValue: "Understand the event without speculation.",
    editorialOpportunityRef: null,
    differentiationStatement: null,
    audience: "French-speaking football viewers",
    summary: "A deterministic Story fixture ready for human review.",
    status: "READY_FOR_REVIEW",
    riskLevel: "LOW",
    factsVersion: 1,
    createdAt: "2026-01-01T12:00:00.000Z",
    updatedAt: "2026-01-01T12:00:00.000Z",
    version: 1,
  },

  storyFacts: [
    {
      id: "00000000-0000-4000-8000-000000000711",
      statement: "The pilot event occurred on 1 January 2026.",
      factType: "DATE",
      confidence: "1",
      status: "VERIFIED",
      sourceRefs: [
        "00000000-0000-4000-8000-000000000706",
      ],
      createdAt: "2026-01-01T12:05:00.000Z",
    },
    {
      id: "00000000-0000-4000-8000-000000000712",
      statement: "Two independent source items support the pilot Story.",
      factType: "NUMBER",
      confidence: "0.95",
      status: "VERIFIED",
      sourceRefs: [
        "00000000-0000-4000-8000-000000000706",
        "00000000-0000-4000-8000-000000000707",
      ],
      createdAt: "2026-01-01T12:06:00.000Z",
    },
  ],

  workflowDefinition: {
    id: YOUTUBE_LONGFORM_WORKFLOW_V1_ID,
    key: youtubeLongformWorkflowV1.key,
    versionNumber:
      youtubeLongformWorkflowV1.versionNumber,
    status: youtubeLongformWorkflowV1.status,
    graph: youtubeLongformWorkflowV1.graph,
    contentHash: computeWorkflowContentHash(
      youtubeLongformWorkflowV1.graph,
    ),
    createdAt: "2026-01-01T13:00:00.000Z",
  },
} as const;

export const PILOT_WORKSPACE_ID =
  PILOT_FIXTURES.workspace.id;
