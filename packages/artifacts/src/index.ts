/** Artifact identity, upload verification, and immutable version recording. */

export {
  ArtifactRejected,
  type UploadTicket,
  type VerificationFailure,
  type VerifiedUpload,
} from './internal/artifact-contracts.js';
export { beginUpload, objectKey, verifyUpload } from './internal/upload.js';
export { recordVersion, verifyRecordedVersion } from './internal/recording.js';
export {
  REPLICABLE_ROLES,
  STORAGE_ACTION_IDS,
  StoreAddressMismatch,
  StoreRegistry,
  createStorageActionAtoms,
  declareStore,
  hashLocation,
  locationsOf,
  normalizeStoreEndpoint,
  publishVersionCopy,
  readVersionBytes,
  replicateVersion,
  verifyLocation,
  type ArtifactLocationRole,
  type ArtifactLocationRow,
  type LocationVerification,
  type ReplicableRole,
  type StorageActionAtoms,
  type StoreAddress,
  type StoreRegistryOptions,
} from './locations.js';
export {
  InMemoryObjectStore,
  ObjectReadLimitExceeded,
  S3ObjectStore,
  digestOf,
  type ObjectStore,
  type S3Config,
  type StoredObject,
} from './store.js';
export {
  BackupCopyRefused,
  MAX_SINGLE_PUT_BYTES,
  S3BackupObjectStore,
  type BackupCopyRefusal,
  type CopiedObject,
  type PulledObject,
  type Retention,
  type RetentionMode,
} from './backup-object-store.js';
export {
  isAccessDenied,
  S3SweepableObjectStore,
  type CollectionPermissions,
  type ListedObject,
  type SweepableObjectStore,
} from './sweep-store.js';

export const PACKAGE = {
  name: '@kf/artifacts',
  role: 'Artifact identity and digest verification',
  owns: [],
} as const;
