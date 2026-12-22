import type { UploadedFile } from './uploaded-file.interface.js';

export interface StorageFileMeta {
  url: string;
  lastModified?: Date;
  sizeBytes?: number;
}

export interface HlsArtifactsResult {
  masterPlaylistUrl: string;
  thumbnailUrl: string;
}

export interface StorageMediaItem {
  content: Buffer;
  contentType: string;
}

export interface StorageProvider {
  // Uploads a file and returns its public URL and metadata.
  upload(file: UploadedFile): Promise<{ url: string; type: string }>;

  // Deletes a file from storage.
  delete(url: string): Promise<void>;

  // (Optional) Whether an address is of a file this storage keeps, as its
  // uploads name them. The server reads only such files; without it, none.
  ownsUrl?(url: string): boolean;

  // (Optional) Generates a signed URL for secure access.
  getSignedUrl?(key: string): Promise<string>;

  // (Optional) Lists files stored in the provider for reconciliation and audit.
  listFiles?(): Promise<StorageFileMeta[]>;

  // (Optional) Stores transcoded HLS directory artifacts (master.m3u8, thumb.jpg, .ts segments)
  // and returns resolved public URLs.
  storeHlsArtifacts?(params: {
    baseName: string;
    outputDir: string;
  }): Promise<HlsArtifactsResult>;

  // (Optional) The addresses of a video's stream and cover once
  // storeHlsArtifacts has stored both whole; null while it has not. Once
  // `signal` is aborted no one waits for the answer.
  findHlsArtifacts?(
    baseName: string,
    signal?: AbortSignal,
  ): Promise<HlsArtifactsResult | null>;

  // (Optional) Retrieves a stored media artifact by base folder and relative path.
  // Returns null when the artifact does not exist in the provider.
  getMediaArtifact?(params: {
    baseFolder: string;
    relativePath: string;
  }): Promise<StorageMediaItem | null>;
}

export const STORAGE_PROVIDER = 'STORAGE_PROVIDER';
