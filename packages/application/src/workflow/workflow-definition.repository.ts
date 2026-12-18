import type {
  WorkflowDefinitionGraph,
} from "@mediapilot/domain";

export interface PublishWorkflowDefinitionRecord {
  id: string;
  key: string;
  versionNumber: number;
  status: "PUBLISHED";
  graph: WorkflowDefinitionGraph;
  contentHash: string;
}

export interface StoredWorkflowDefinition
  extends PublishWorkflowDefinitionRecord {
  createdAt: Date;
}

export interface WorkflowDefinitionRepository {
  publish(
    input: PublishWorkflowDefinitionRecord,
  ): Promise<StoredWorkflowDefinition>;
}
