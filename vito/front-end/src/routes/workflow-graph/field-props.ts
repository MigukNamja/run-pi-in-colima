import { type WorkflowGraphNode } from '@open-mercato/cezar-api-client'

export type FieldProps = {
  node: WorkflowGraphNode
  set: (patch: Record<string, unknown>) => void
}
