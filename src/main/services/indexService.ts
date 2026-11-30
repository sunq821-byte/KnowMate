import { getDb } from '../db/connection'
import {
  backfillPublishedActiveFts as backfillImpl,
  checkFtsIntegrity as checkImpl,
  deleteFtsByDocument,
  deleteFtsByDocumentGeneration,
  deleteChunkFts,
  upsertChunkFts,
  type FtsChunkRow,
  type FtsIntegrityReport
} from '../db/ftsSync'

export type { FtsChunkRow, FtsIntegrityReport }
export { upsertChunkFts, deleteChunkFts, deleteFtsByDocument, deleteFtsByDocumentGeneration }

export function backfillPublishedActiveFts(): { inserted: number } {
  return backfillImpl(getDb())
}

export function checkFtsIntegrity(): FtsIntegrityReport {
  return checkImpl(getDb())
}
