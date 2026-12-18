import {
  PublishWorkflowDefinition,
  type StoredWorkflowDefinition,
} from "@mediapilot/application";
import {
  youtubeLongformWorkflowV1,
} from "@mediapilot/domain";
import type { Pool } from "pg";

import {
  PostgresWorkflowDefinitionRepository,
} from "./postgres-workflow-definition.repository.js";
import {
  YOUTUBE_LONGFORM_WORKFLOW_V1_ID,
} from "./youtube-longform-v1.constants.js";

export async function publishYoutubeLongformWorkflowV1(
  pool: Pool,
): Promise<StoredWorkflowDefinition> {
  const publisher = new PublishWorkflowDefinition(
    new PostgresWorkflowDefinitionRepository(pool),
  );

  return publisher.execute({
    id: YOUTUBE_LONGFORM_WORKFLOW_V1_ID,
    definition: youtubeLongformWorkflowV1,
  });
}
