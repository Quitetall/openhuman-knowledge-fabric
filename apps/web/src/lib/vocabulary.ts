/**
 * Plain words for the codes a record carries. The table lives in `@kf/domain` (vocabulary.ts),
 * because the API writes the same words into the master document and its exports (KF-ADR-0045);
 * one table, so a page and a downloaded file never name one state two ways.
 */

export {
  actSentence,
  humanize,
  plainLabel,
  VOCABULARY_CODES,
  type VocabularyGroup,
} from '@kf/domain';
