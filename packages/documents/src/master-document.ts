/**
 * The master document's shape, as the API reads it and every surface renders it (KF-ADR-0045).
 *
 * One reading, several surfaces: the web page renders it, and the Markdown and PDF exports are
 * made from the same object, so a downloaded file says what the page said. Everything a person
 * reads is here in words — kinds, states, who verified and when — and no surface needs an id, a
 * digest or a code to say it; the ids are present only to make each statement a link.
 */

import type { RecordVerification } from '@kf/domain';
import type { OverviewAnswer } from './organization-overview.js';
import type { RecordField } from './master-document-subjects.js';

export const MASTER_DOCUMENT_FORMAT = 'kf-master-document-v2' as const;

/** Whether, and how, somebody has verified a record — in words a reader reads. */
export interface CitationCheck {
  readonly verified: boolean;
  /** The verifier's name, when the reader may read the verifier's record; else null. */
  readonly by: string | null;
  /** When it was verified (an instant), or null. */
  readonly on: string | null;
  /** `reviewed individually`, `promoted in bulk`, `verified by policy`, or null. */
  readonly how: string | null;
}

/** What waits on the reader about a record, if anything. */
export type CitationNeed = 'verify' | 'proposal' | 'assigned';

/** What happened to a record since the reader's cursor (PR 2 of KF-ADR-0045 fills it). */
export type CitationChange = 'new' | 'changed' | 'added';

/** One statement of the document and the record it cites. */
export interface MasterDocumentCitation {
  readonly objectId: string;
  readonly objectType: string;
  /** The kind in words: "Nonconformity", "Initiative or Project". */
  readonly kind: string;
  /** The stored title, unchanged. */
  readonly title: string;
  /** The title as a person reads it (`displayTitle` in @kf/domain). */
  readonly displayTitle: string;
  readonly lifecycleState: string;
  /** The state in words: "Technically complete". */
  readonly state: string;
  readonly classification: string;
  /** The label every surface carries (KF-SAS-RQ-229): the contract, not the words. */
  readonly verification: RecordVerification;
  readonly checked: CitationCheck;
  /** The record's revision: its row version, which every write to it advances. */
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Hand-written text from the record's own fields, as its authors wrote it. */
  readonly text: readonly RecordField[];
  readonly facts: readonly RecordField[];
  /** An item of the open-issues part whose state has a declared way onward. */
  readonly open: boolean;
  readonly needs: CitationNeed | null;
  readonly change: CitationChange | null;
  /** A file's extracted text, folded under it when both are in the same part. */
  readonly extractedText?: { readonly objectId: string; readonly displayTitle: string };
  readonly extractedFrom?: { readonly objectId: string; readonly displayTitle: string };
}

export interface OutlinePart {
  readonly id: string;
  readonly title: string;
  /** Records in this part of this subject. */
  readonly count: number;
  readonly open: number;
  /** Open first, then by title. A page of them; `next` continues it. */
  readonly items: readonly MasterDocumentCitation[];
  readonly next: string | null;
}

export interface OutlineSubject {
  /** `organization` for the company, else the subject record's id. */
  readonly key: string;
  readonly kind: 'company' | 'subject';
  /** The subject's name: the organization's, a product's or a project's title. */
  readonly title: string;
  /** The subject's own record, cited; the company's is absent when the reader does not hold it. */
  readonly subject: MasterDocumentCitation | null;
  readonly count: number;
  readonly open: number;
  /** Only parts that hold records. */
  readonly parts: readonly OutlinePart[];
}

export type MasterDocumentOutline =
  | {
      readonly status: 'ready';
      readonly definition: { readonly id: string; readonly version: number };
      readonly subjectsVersion: number;
      /** The outline digest (`kf-outline-result-v1`): which record sits where, as labelled. */
      readonly digest: string;
      readonly subjects: readonly OutlineSubject[];
    }
  | {
      /** The claim holds more records than the outline's member budget: refused, not truncated. */
      readonly status: 'over_budget';
      readonly budget: number;
      readonly members: number;
    };

/** The catalogue by kind, read when the outline is over its budget: v1's sections. */
export interface CatalogueSection {
  readonly objectType: string;
  readonly title: string;
  readonly count: number;
  readonly items: readonly MasterDocumentCitation[];
  readonly noLongerInScope: number;
  /** The next page's position in the claim's index of this kind (`?type=&from=`), or null. */
  readonly next: string | null;
}

export interface MasterDocumentReading {
  readonly format: typeof MASTER_DOCUMENT_FORMAT;
  /** When this reading was made. */
  readonly asOf: string;
  readonly reader: {
    readonly name: string | null;
    /** The acting role in words: "Project owner". */
    readonly role: string | null;
    readonly organization: string | null;
  };
  readonly claim:
    | { readonly status: 'missing' }
    | {
        readonly status: 'compiled';
        readonly id: string;
        /** When the claim was first compiled: its own `compiled_at`. Not what the reader is told. */
        readonly compiledAt: string;
        /**
         * When the document was last put together, which the reader is told: the person's newest
         * compilation, which inserted the claim or reused it (SAS §58).
         */
        readonly lastCompiledAt: string;
        readonly corpusDigest: string;
        readonly memberCount: number;
        readonly currency: 'current' | 'unknown';
      };
  readonly scope: {
    /** Records the compiled claim holds. */
    readonly covers: number;
    /** Of those, records the reader may still read now: every one shown is re-read live. */
    readonly readable: number;
    /** Records the claim holds that the reader may no longer read: a count, never a title. */
    readonly noLongerInScope: number;
    /**
     * Records at or below the reader's ceiling that no grant reaches (ADR 0037): one count, computed
     * now, never a title, type or id, never per level, and nothing above the ceiling.
     */
    readonly withheld: number;
  };
  /** Records shown with something waiting on the reader, and open items, in the whole document. */
  readonly needsYou: number;
  readonly open: number;
  /** Changes since the reader's own cursor, which the reader's client keeps (PR 2). */
  readonly since: null | {
    readonly cursor: string;
    readonly changed: number;
    readonly added: number;
    readonly left: number;
  };
  /** Generated from the record (ADR 0040 decision 3); null unless the reader holds the overview. */
  readonly overview: Extract<OverviewAnswer, { status: 'ready' }> | null;
  readonly outline: MasterDocumentOutline | null;
  readonly catalogue: readonly CatalogueSection[];
}
