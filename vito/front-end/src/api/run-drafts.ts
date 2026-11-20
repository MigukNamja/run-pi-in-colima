import type { DeleteDraftResponse, DraftEntry, DraftImage, DraftImageContent, DraftImageInput, RunDraftsResponse, SetRunDraftInput, AttachmentInput, DeleteUploadResponse, StagedUpload } from '@open-mercato/cezar-api-client'
import { queryScope } from '@open-mercato/cezar-api-client'
import { type ReadOptions } from './errors'
import { KEEPALIVE_BODY_MAX, init, runPath } from './helpers'
import { cez, unwrap } from './transport'

/** Every surface of one run that holds a draft. */
export async function getRunDrafts(id: string, opts?: ReadOptions): Promise<RunDraftsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].drafts.$get(
      { param: { projectId: queryScope(), id: encodeURIComponent(id) } },
      init(opts),
    ),
    runPath(id, '/drafts'),
  )
}

/** Replace one surface's draft. `images` are the ids `postRunDraftImage` minted; an empty write
 *  (no text, no images) DELETES the entry — that is the server's rule, not a client courtesy. */
export async function putRunDraft(
  id: string,
  surface: string,
  body: SetRunDraftInput,
  opts?: { keepalive?: boolean },
): Promise<DraftEntry> {
  const keepalive =
    opts?.keepalive === true && new TextEncoder().encode(JSON.stringify(body)).length <= KEEPALIVE_BODY_MAX
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].drafts[':surface'].$put(
      {
        param: { projectId: queryScope(), id: encodeURIComponent(id), surface },
        json: body,
      },
      { init: { keepalive } },
    ),
    runPath(id, `/drafts/${surface}`),
  )
}

export async function deleteRunDraft(id: string, surface: string): Promise<DeleteDraftResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].drafts[':surface'].$delete({
      param: { projectId: queryScope(), id: encodeURIComponent(id), surface },
    }),
    runPath(id, `/drafts/${surface}`),
  )
}

/** Upload one attachment. Called when the image is ATTACHED, not when the message is sent, so a
 *  draft record only ever references bytes the server already holds. */
export async function postRunDraftImage(
  id: string,
  surface: string,
  image: DraftImageInput,
): Promise<DraftImage> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].drafts[':surface'].images.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id), surface },
      json: image,
    }),
    runPath(id, `/drafts/${surface}/images`),
  )
}

/** Stage one attachment the moment it is attached; the message then references it by id
 *  (telemetry 7054e5f2). Workspace-level, so it survives a project switch on `/new`. */
export async function stageUpload(input: AttachmentInput): Promise<StagedUpload> {
  return unwrap(await cez.api.v1.workspace.uploads.$post({ json: input }), '/workspace/uploads')
}

export async function deleteStagedUpload(uploadId: string): Promise<DeleteUploadResponse> {
  return unwrap(
    await cez.api.v1.workspace.uploads[':uploadId'].$delete({ param: { uploadId } }),
    `/workspace/uploads/${uploadId}`,
  )
}

/** The bytes behind a restored thumbnail, base64. */
export async function getRunDraftImage(
  id: string,
  surface: string,
  imageId: string,
  opts?: ReadOptions,
): Promise<DraftImageContent> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].drafts[':surface'].images[':imageId'].$get(
      { param: { projectId: queryScope(), id: encodeURIComponent(id), surface, imageId } },
      init(opts),
    ),
    runPath(id, `/drafts/${surface}/images/${imageId}`),
  )
}

export async function deleteRunDraftImage(
  id: string,
  surface: string,
  imageId: string,
): Promise<DeleteDraftResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].drafts[':surface'].images[':imageId'].$delete({
      param: { projectId: queryScope(), id: encodeURIComponent(id), surface, imageId },
    }),
    runPath(id, `/drafts/${surface}/images/${imageId}`),
  )
}
