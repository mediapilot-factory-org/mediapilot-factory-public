import {
  PublishWorkflowDefinition,
  type StoredWorkflowDefinition,
} from "@mediapilot/application";
import {
  youtubeLongformPreS11WorkflowV2,
} from "@mediapilot/domain";
import type { Pool } from "pg";

import {
  PostgresWorkflowDefinitionRepository,
} from "./postgres-workflow-definition.repository.js";
import {
  YOUTUBE_LONGFORM_PRE_S11_WORKFLOW_V2_ID,
} from "./youtube-longform-pre-s11-v2.constants.js";

export async function publishYoutubeLongformPreS11WorkflowV2(
  pool: Pool,
): Promise<StoredWorkflowDefinition> {
  const publisher = new PublishWorkflowDefinition(
    new PostgresWorkflowDefinitionRepository(pool),
  );

  return publisher.execute({
    id: YOUTUBE_LONGFORM_PRE_S11_WORKFLOW_V2_ID,
    definition: youtubeLongformPreS11WorkflowV2,
  });
}
