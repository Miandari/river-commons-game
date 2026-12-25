// Where archives and backups are copied to. The server uses Google Cloud Storage when GCS_BUCKET
// is set; tests use a fake. Every object is written once and never replaced.

/** stored: this call wrote the object. exists: an object of that name was there already and is left as it was. */
export type PutResult = 'stored' | 'exists';

export interface ObjectStore {
  /** The bucket's name, as kept with each upload. */
  readonly bucket: string;
  /**
   * Copies a local file to `object`, unless an object of that name is there already ('exists'):
   * an earlier try of the same upload may have landed without being recorded, or another
   * database used the same name (the upload queue tells these apart).
   */
  put(file: string, object: string, contentType: string): Promise<PutResult>;
}

export function contentTypeOf(file: string): string {
  if (file.endsWith('.json')) return 'application/json';
  if (file.endsWith('.gz')) return 'application/gzip';
  return 'application/octet-stream';
}

/** How long one try may take before it counts as failed. */
const GCS_TIMEOUT_MS = 120_000;
/** The status Cloud Storage answers when ifGenerationMatch: 0 finds the object there already. */
const PRECONDITION_FAILED = 412;

/**
 * Google Cloud Storage with Application Default Credentials (the VM's service account, or
 * `gcloud auth application-default login` on a laptop). The client library is loaded on first use,
 * so a server without a bucket never loads it.
 */
export function gcsStore(bucketName: string): ObjectStore {
  let bucket: Promise<import('@google-cloud/storage').Bucket> | null = null;
  const open = async () => {
    const { Storage } = await import('@google-cloud/storage');
    // Few retries inside the library: the upload queue retries with its own backoff.
    return new Storage({ timeout: GCS_TIMEOUT_MS, retryOptions: { autoRetry: true, maxRetries: 2 } }).bucket(bucketName);
  };
  return {
    bucket: bucketName,
    async put(file, object, contentType) {
      bucket ??= open().catch((error: unknown) => {
        bucket = null;
        throw error;
      });
      try {
        await (await bucket).upload(file, {
          destination: object,
          contentType,
          resumable: false,
          validation: 'crc32c',
          preconditionOpts: { ifGenerationMatch: 0 },
        });
      } catch (error) {
        if ((error as { code?: unknown }).code === PRECONDITION_FAILED) return 'exists';
        throw error;
      }
      return 'stored';
    },
  };
}
