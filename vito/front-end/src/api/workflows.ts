import type { DeleteWorkflowResponse, ParsedWorkflow, SaveWorkflowInput, SaveWorkflowResponse, SaveWorkflowGraphInput, ValidateWorkflowGraphResponse, WorkflowGraph, WorkflowNodeCatalogResponse } from '@open-mercato/cezar-api-client'
import { queryScope } from '@open-mercato/cezar-api-client'
import { type ReadOptions } from './errors'
import { init } from './helpers'
import { cez, unwrap } from './transport'

/** Save an approved plan as a reusable chain. A 409 carries `exists: true` on the ApiError —
 *  ask the user, then retry with `overwrite: true`. */
export async function createWorkflow(input: SaveWorkflowInput): Promise<SaveWorkflowResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].workflows.$post({
      param: { projectId: queryScope() },
      json: input,
    }),
    '/workflows',
  )
}

/** Graph workflows (spec 2026-09-30-workflow-node-editor): the palette's node catalog. */
export async function getWorkflowNodes(opts?: ReadOptions): Promise<WorkflowNodeCatalogResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].workflows.nodes.$get({ param: { projectId: queryScope() } }, init(opts)),
    '/workflows/nodes',
  )
}

/** Structural problems of a graph (`[]` when sound) — the editor calls it as you edit. */
export async function validateWorkflowGraph(graph: WorkflowGraph): Promise<ValidateWorkflowGraphResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].workflows.validate.$post({
      param: { projectId: queryScope() },
      json: { graph },
    }),
    '/workflows/validate',
  )
}

/** Save a `version: 2` graph workflow. A 409 carries `exists: true` like `createWorkflow`. */
export async function saveWorkflowGraph(input: SaveWorkflowGraphInput): Promise<SaveWorkflowResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].workflows.graph.$post({
      param: { projectId: queryScope() },
      json: input,
    }),
    '/workflows/graph',
  )
}

/** Import support for the builder (spec 012): the server parses + validates pasted workflow
 *  YAML (either form) and answers the normalized definition. */
export async function parseWorkflow(yaml: string): Promise<ParsedWorkflow> {
  return unwrap(
    await cez.api.v1.p[':projectId'].workflows.parse.$post({
      param: { projectId: queryScope() },
      json: { yaml },
    }),
    '/workflows/parse',
  )
}

/** Delete a saved workflow file (spec 012 follow-up). Built-ins answer 400 — they have no
 *  file and always come back. */
export async function deleteWorkflow(name: string): Promise<DeleteWorkflowResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].workflows[':name'].$delete({
      param: { projectId: queryScope(), name: encodeURIComponent(name) },
    }),
    `/workflows/${encodeURIComponent(name)}`,
  )
}
