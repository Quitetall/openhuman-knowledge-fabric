/**
 * Document composition.
 *
 * Public interface stays small. Private atoms under internal/ own parsing, authority,
 * persistence, and action orchestration.
 */

export * from './compiler.js';
export * from './lamquant-compat.js';
export * from './liminal-adapter.js';
export * from './proposal.js';
export * from './adr.js';
export * from './workbench.js';
export * from './master-record.js';
export * from './master-record-boundary.js';
export * from './master-record-renderer.js';
export { verifyMasterRecordLinkToken, type MasterRecordLinkClaims } from './master-record-links.js';
export {
  deriveMasterRecordSections,
  enumeratePermissionSet,
  enumeratePermittedSet,
  enumerateRelevanceGraph,
  latestMasterRecord,
  masterRecordItems,
  masterRecordById,
  masterRecordWithholdings,
  readPermittedSubtractions,
} from './master-record-repository.js';
export {
  claimMemberCount,
  claimMembers,
  claimMemberCountAmong,
  claimMembersAmong,
  CURRENCY_RECHECK_LIMIT,
  currencyFromRecord,
  enumerateNeighbourhoodGraph,
  latestMasterRecordClaim,
  masterRecordCurrency,
  type ClaimCurrency,
  type ClaimMembersSource,
  type MasterRecordClaim,
} from './master-record-reading.js';

export { createDocumentActionAtoms } from './internal/action-atoms.js';
export {
  ORGANIZATION_OVERVIEW_ACTION_IDS,
  ORGANIZATION_OVERVIEW_EFFECTS,
  ORGANIZATION_OVERVIEW_FORMAT,
  ORGANIZATION_OVERVIEW_MATERIALIZERS,
  countPermitted,
  overviewStatementText,
  readOrganizationOverview,
  type OrganizationOverviewReading,
  type OverviewAnswer,
  type OverviewReader,
  type OverviewSection,
  type OverviewStatement,
} from './organization-overview.js';
export {
  MASTER_DOCUMENT_SUBJECTS,
  readAssignedTo,
  readParentCandidates,
  readRecordWords,
  recordWords,
  type FieldLink,
  type MasterDocumentSubjects,
  type RecordField,
  type RecordWords,
  type RelationLink,
  type SubjectLink,
} from './master-document-subjects.js';
export {
  isExportLinkBase,
  markdownText,
  MASTER_DOCUMENT_EXPORT_FORMATS,
  MasterDocumentPdfRefused,
  PdfRenderSlots,
  pdfSafeMarkdown,
  renderMasterDocumentMarkdown,
  renderMasterDocumentPdf,
  type MasterDocumentExportFormat,
  type MasterDocumentExportOptions,
  type MasterDocumentPdfFailure,
  type MasterDocumentPdfOptions,
} from './master-document-export.js';
export {
  MASTER_DOCUMENT_FORMAT,
  type CatalogueSection,
  type CitationChange,
  type CitationCheck,
  type CitationNeed,
  type MasterDocumentCitation,
  type MasterDocumentOutline,
  type MasterDocumentReading,
  type OutlinePart,
  type OutlineSubject,
} from './master-document.js';
export { DOCUMENT_ACTION_IDS, type DocumentActionAtoms } from './internal/action-types.js';
export {
  EVIDENCE_KEY_NAMESPACES,
  evidenceStorageKey,
  type EvidenceKeyNamespace,
} from './internal/evidence-storage-key.js';
export {
  artifactKindForDocumentClass,
  mediaTypeForDocumentFile,
  PandocDocumentParser,
  pandocReadsMediaType,
  type PandocParserOptions,
} from './internal/pandoc-parser.js';
export {
  atomsFromPdftotext,
  isPdfMediaType,
  PDF_MEDIA_TYPE,
  PDFTOTEXT_PROJECTION_CONTRACT,
  PdftotextDocumentParser,
  type PdftotextParserOptions,
} from './internal/pdf-parser.js';
export {
  createDocumentParser,
  parsedTextState,
  parsesMediaType,
  type DocumentParserOptions,
  type ParsedTextState,
} from './internal/document-parser.js';
export { atomsFromPandoc, projectionFromPandoc } from './internal/pandoc-projection.js';
export {
  DocumentParseIntegrityError,
  DocumentParseRefused,
  DOCUMENT_ATOM_FORMAT,
  DOCUMENT_CONVERSION_LOSS_FORMAT,
  DOCUMENT_LOSS_SOURCE_FORMAT,
  DOCUMENT_PARSE_DIGEST_FORMAT,
  DOCUMENT_PROJECTION_FORMAT,
  documentAtomDigest,
  documentAtomPreimage,
  documentConversionLossDigest,
  documentConversionLossPreimage,
  documentLossSourceDigest,
  documentProjectionDigest,
  documentProjectionPreimage,
  PANDOC_PROJECTION_CONTRACT,
  validateParsedDocument,
  type DocumentAtomClaim,
  type DocumentAtom,
  type DocumentAtomKind,
  type DocumentParseLoss,
  type DocumentParseRefusalReason,
  type DocumentParser,
  type ParsedDocument,
} from './internal/parse-contract.js';
export {
  activePreparsedDocuments,
  preparseDocument,
  withPreparsedDocuments,
  type PreparsedDocument,
} from './internal/preparse.js';
export {
  getDocument,
  listDocuments,
  type DocumentDetail,
  type DocumentSummary,
  type ParsedBlock,
} from './internal/readers.js';

export const PACKAGE = {
  name: '@kf/documents',
  role: 'Document parsing, composition, and controlled-document action atoms',
  owns: [],
} as const;

export {
  assembleBriefing,
  growBriefing,
  renderBriefing,
  type Briefing,
  type BriefingEntry,
  type BriefingSource,
} from './citation/assemble.js';
export {
  CitationSyntaxError,
  parseCitation,
  type Citation,
  type SectionSelector,
} from './citation/parse.js';
export { resolveCitation, type ResolvedExcerpt } from './citation/resolve.js';
export {
  compareSectionPaths,
  indexSections,
  isWithinSection,
  type SectionSpan,
} from './citation/sections.js';
