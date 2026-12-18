import { PublishWorkflowDefinition, S11_PRIVATE_WORKFLOW_DEFINITION_ID, S11_UPLOAD_WORKFLOW_DEFINITION_ID_V2 } from "@mediapilot/application";
import { youtubeLongformS11PrivateWorkflowV1, youtubeLongformS11UploadWorkflowV2 } from "@mediapilot/domain";
import type { Pool } from "pg";
import { PostgresWorkflowDefinitionRepository } from "./postgres-workflow-definition.repository.js";

/** Explicit publisher; startup never publishes or changes an existing workflow. */
export function publishYoutubeLongformS11PrivateWorkflowV1(pool: Pool, version: 1 | 2 = 1) {
  if(version!==1&&version!==2)throw new Error('Unknown S11 upload workflow version.');
  return new PublishWorkflowDefinition(new PostgresWorkflowDefinitionRepository(pool)).execute({
    id: version === 2 ? S11_UPLOAD_WORKFLOW_DEFINITION_ID_V2 : S11_PRIVATE_WORKFLOW_DEFINITION_ID,
    definition: version === 2 ? youtubeLongformS11UploadWorkflowV2 : youtubeLongformS11PrivateWorkflowV1,
  });
}
