import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Injectable, Logger } from '@nestjs/common';
import { LOCAL_UPLOAD_URL } from '../../common/constants/local-upload.constants.js';
import {
  type HlsArtifactsResult,
  type StorageFileMeta,
  type StorageMediaItem,
  StorageProvider,
} from '../interfaces/storage-provider.interface.js';
import type { UploadedFile } from '../interfaces/uploaded-file.interface.js';
import { mimetypeToExt } from '../mime-to-ext.js';

function extToContentType(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.m3u8':
      return 'application/vnd.apple.mpegurl';
    case '.ts':
      return 'video/MP2T';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.png':
      return 'image/png';
    case '.webp':
      return 'image/webp';
    case '.mp4':
      return 'video/mp4';
    default:
      return 'application/octet-stream';
  }
}

@Injectable()
export class LocalStorageProvider implements StorageProvider {
  private readonly logger = new Logger(LocalStorageProvider.name);
  private readonly uploadDir = path.resolve(process.cwd(), 'uploads');

  constructor() {
    this.logger.log(
      `Initializing LocalStorageProvider. Root uploads dir: ${this.uploadDir}`,
    );

    try {
      if (!fs.existsSync(this.uploadDir)) {
        this.logger.log(`Creating uploads directory: ${this.uploadDir}`);
        fs.mkdirSync(this.uploadDir, { recursive: true });
      }

      // Mandatory write test on startup
      const testFile = path.join(this.uploadDir, '.startup-test');
      fs.writeFileSync(testFile, 'CircleSfera Write Test');
      fs.unlinkSync(testFile);
      this.logger.log('Local uploads directory is verified as WRITABLE.');
    } catch (error: unknown) {
      this.logger.error(
        `CRITICAL FAILURE: Upload directory is NOT writable or cannot be created: ${this.uploadDir}`,
      );
      this.logger.error(error instanceof Error ? error.stack : String(error));
      // Re-throwing could crash the whole app provider, so we only log a critical warning
    }
  }

  async upload(file: UploadedFile): Promise<{ url: string; type: string }> {
    const isImage = file.mimetype.startsWith('image/');
    // Use MIME-derived extension only — never trust file.originalname for paths.
    const ext = mimetypeToExt(file.mimetype);
    const filename = `${randomUUID()}${ext}`;
    const filepath = path.join(this.uploadDir, filename);

    const buffer = file.buffer;

    try {
      this.logger.debug(`Writing file to local fs: ${filepath}`);
      await fs.promises.writeFile(filepath, buffer);

      const url = `/uploads/${filename}`;
      this.logger.log(`Stored file local successfully: ${filename}`);

      return {
        url,
        type: isImage
          ? 'image'
          : file.mimetype.startsWith('video')
            ? 'video'
            : 'other',
      };
    } catch (error: unknown) {
      this.logger.error(
        `Critical storage error writing ${filename} to ${this.uploadDir}`,
      );
      this.logger.error(error instanceof Error ? error.stack : String(error));

      const errMsg =
        error instanceof Error ? error.message : 'Unknown storage error';
      throw new Error(
        `LocalStorage Error: ${errMsg}. Please verify host disk permissions (chown 1000:1000).`,
      );
    }
  }

  ownsUrl(url: string): boolean {
    return LOCAL_UPLOAD_URL.test(url);
  }

  async delete(url: string): Promise<void> {
    // Only an address this storage answers for one of its own files is
    // deleted: any other shape (another folder, a trailing slash, a host)
    // could still name someone else's file by its base name.
    if (!this.ownsUrl(url)) {
      this.logger.warn(`Not deleting ${url}: not an address of this storage`);
      return;
    }
    try {
      const filename = path.basename(url);
      const filepath = path.join(this.uploadDir, filename);
      // A video's stream and cover live in a folder named after it.
      await fs.promises.rm(
        path.join(
          this.uploadDir,
          path.basename(filename, path.extname(filename)),
        ),
        { recursive: true, force: true },
      );
      await fs.promises.unlink(filepath);
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        return;
      }
      this.logger.error(
        `Failed to delete local file ${url}: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    }
  }

  async listFiles(): Promise<StorageFileMeta[]> {
    try {
      const filenames = await fs.promises.readdir(this.uploadDir);
      const results: StorageFileMeta[] = [];

      for (const filename of filenames) {
        if (filename.startsWith('.')) {
          continue;
        }
        const filepath = path.join(this.uploadDir, filename);
        try {
          const stat = await fs.promises.stat(filepath);
          if (stat.isFile()) {
            results.push({
              url: `/uploads/${filename}`,
              lastModified: stat.mtime,
              sizeBytes: stat.size,
            });
          }
        } catch {
          // File was removed concurrently
        }
      }

      return results;
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        return [];
      }
      this.logger.error(
        `Failed to list files in ${this.uploadDir}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return [];
    }
  }

  async storeHlsArtifacts(params: {
    baseName: string;
    outputDir: string;
  }): Promise<HlsArtifactsResult> {
    const targetDir = path.join(this.uploadDir, params.baseName);
    if (path.resolve(params.outputDir) !== path.resolve(targetDir)) {
      await fs.promises.mkdir(targetDir, { recursive: true });
      await fs.promises.cp(params.outputDir, targetDir, { recursive: true });
    }

    return this.hlsAddresses(params.baseName);
  }

  private hlsAddresses(baseName: string): HlsArtifactsResult {
    return {
      masterPlaylistUrl: `/uploads/${baseName}/master.m3u8`,
      thumbnailUrl: `/uploads/${baseName}/thumb.jpg`,
    };
  }

  // The playlist is the last file written of a stream: with it and the cover
  // on the disk, neither empty, the stream is whole.
  async findHlsArtifacts(baseName: string): Promise<HlsArtifactsResult | null> {
    const folder = path.join(this.uploadDir, path.basename(baseName));
    try {
      const files = await Promise.all(
        ['master.m3u8', 'thumb.jpg'].map((name) =>
          fs.promises.stat(path.join(folder, name)),
        ),
      );
      return files.every((file) => file.isFile() && file.size > 0)
        ? this.hlsAddresses(baseName)
        : null;
    } catch (error: any) {
      if (error?.code === 'ENOENT') return null;
      throw error;
    }
  }

  async getMediaArtifact(params: {
    baseFolder: string;
    relativePath: string;
  }): Promise<StorageMediaItem | null> {
    const baseDir = path.resolve(this.uploadDir, params.baseFolder);
    const absolutePath = path.resolve(baseDir, params.relativePath);

    // Enforce path confinement — reject traversal outside the base folder
    if (
      absolutePath !== baseDir &&
      !absolutePath.startsWith(`${baseDir}${path.sep}`)
    ) {
      return null;
    }

    try {
      const content = await fs.promises.readFile(absolutePath);
      const ext = path.extname(params.relativePath);
      return { content, contentType: extToContentType(ext) };
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        return null;
      }
      this.logger.error(
        `Failed to read media artifact at ${absolutePath}: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    }
  }
}
