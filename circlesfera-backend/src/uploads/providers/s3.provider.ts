import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  type HlsArtifactsResult,
  type StorageFileMeta,
  type StorageMediaItem,
  StorageProvider,
} from '../interfaces/storage-provider.interface.js';

import { UploadedFile } from '../interfaces/uploaded-file.interface.js';
import { mimetypeToExt } from '../mime-to-ext.js';

@Injectable()
export class S3Provider implements StorageProvider {
  private readonly logger = new Logger(S3Provider.name);
  private readonly s3Client: S3Client;
  private readonly bucket: string;
  private readonly region: string;
  private readonly cdnUrl?: string;

  constructor(private readonly configService: ConfigService) {
    this.bucket = this.configService.getOrThrow<string>('AWS_S3_BUCKET');
    this.region = this.configService.getOrThrow<string>('AWS_S3_REGION');
    this.cdnUrl = this.configService.get<string>('CDN_URL');

    this.s3Client = new S3Client({
      region: this.region,
      credentials: {
        accessKeyId: this.configService.getOrThrow<string>('AWS_ACCESS_KEY_ID'),
        secretAccessKey: this.configService.getOrThrow<string>(
          'AWS_SECRET_ACCESS_KEY',
        ),
      },
    });
  }

  async upload(file: UploadedFile): Promise<{ url: string; type: string }> {
    const isImage = file.mimetype.startsWith('image/');
    const type = isImage
      ? 'image'
      : file.mimetype.startsWith('video')
        ? 'video'
        : 'other';

    // Generate an opaque key — never use file.originalname to avoid path manipulation.
    const key = `circlesfera/${randomUUID()}${mimetypeToExt(file.mimetype)}`;

    try {
      this.logger.debug(`Uploading file to S3: ${key}`);

      const parallelUploads3 = new Upload({
        client: this.s3Client,
        params: {
          Bucket: this.bucket,
          Key: key,
          Body: file.buffer,
          ContentType: file.mimetype,
          ACL: 'public-read', // Ensure it's publicly readable by default for social media
        },
      });

      await parallelUploads3.done();

      // Generate the URL. Use CDN URL if configured, otherwise standard S3 URL.
      const url = this.cdnUrl
        ? `${this.cdnUrl}/${key}`
        : `https://${this.bucket}.s3.${this.region}.amazonaws.com/${key}`;

      this.logger.log(`File uploaded successfully to S3: ${url}`);

      return {
        url,
        type,
      };
    } catch (error: unknown) {
      this.logger.error(`S3 Upload Error for ${key}:`, error);
      throw new Error(
        `Failed to upload to S3: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  // The address its uploads answer with: behind the CDN when there is one.
  private get base(): string {
    return this.cdnUrl
      ? this.cdnUrl
      : `https://${this.bucket}.s3.${this.region}.amazonaws.com`;
  }

  ownsUrl(url: string): boolean {
    if (!url.startsWith(`${this.base}/circlesfera/`)) return false;
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{2,5}$/i.test(
      url.slice(`${this.base}/circlesfera/`.length),
    );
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
      // An address it owns is its base followed by the key.
      const key = url.slice(`${this.base}/`.length);

      // A video's stream and cover live in a folder named after it, as on
      // local storage. They go first: if that fails, the file is still there
      // and the next attempt deletes both.
      await this.deleteFolder(
        `circlesfera/hls/${path.basename(key, path.extname(key))}/`,
      );

      this.logger.debug(`Deleting file from S3: ${key}`);
      await this.s3Client.send(
        new DeleteObjectCommand({
          Bucket: this.bucket,
          Key: key,
        }),
      );
    } catch (error: any) {
      if (
        error?.name === 'NoSuchKey' ||
        error?.$metadata?.httpStatusCode === 404
      ) {
        return;
      }
      this.logger.error(`S3 Delete Error for ${url}:`, error);
      throw error;
    }
  }

  /** Deletes every object under a prefix, a page of at most 1000 at a time. */
  private async deleteFolder(prefix: string): Promise<void> {
    let token: string | undefined;
    do {
      const page = await this.s3Client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          ContinuationToken: token,
        }),
      );
      const keys = (page.Contents ?? [])
        .map((item) => item.Key)
        .filter((key): key is string => !!key);
      if (keys.length > 0) {
        const result = await this.s3Client.send(
          new DeleteObjectsCommand({
            Bucket: this.bucket,
            Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
          }),
        );
        if (result.Errors?.length) {
          throw new Error(
            `S3 could not delete ${result.Errors.length} objects under ${prefix}`,
          );
        }
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  }

  async listFiles(): Promise<StorageFileMeta[]> {
    try {
      const response = await this.s3Client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: 'circlesfera/',
        }),
      );

      if (!response.Contents) {
        return [];
      }

      return response.Contents.map((item) => {
        const key = item.Key ?? '';
        const url = this.cdnUrl
          ? `${this.cdnUrl}/${key}`
          : `https://${this.bucket}.s3.${this.region}.amazonaws.com/${key}`;

        return {
          url,
          lastModified: item.LastModified,
          sizeBytes: item.Size,
        };
      });
    } catch (error: unknown) {
      this.logger.error(
        `Failed to list files in S3 bucket ${this.bucket}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return [];
    }
  }

  async storeHlsArtifacts(params: {
    baseName: string;
    outputDir: string;
  }): Promise<HlsArtifactsResult> {
    const files = await fs.promises.readdir(params.outputDir);

    for (const file of files) {
      const filePath = path.join(params.outputDir, file);
      const stat = await fs.promises.stat(filePath);
      if (!stat.isFile()) continue;

      const buffer = await fs.promises.readFile(filePath);
      const ext = path.extname(file).toLowerCase();
      const contentType =
        ext === '.m3u8'
          ? 'application/vnd.apple.mpegurl'
          : ext === '.ts'
            ? 'video/MP2T'
            : ext === '.jpg' || ext === '.jpeg'
              ? 'image/jpeg'
              : 'application/octet-stream';

      const key = `circlesfera/hls/${params.baseName}/${file}`;

      const upload = new Upload({
        client: this.s3Client,
        params: {
          Bucket: this.bucket,
          Key: key,
          Body: buffer,
          ContentType: contentType,
          ACL: 'public-read',
        },
      });

      await upload.done();
    }

    return this.hlsAddresses(params.baseName);
  }

  private hlsAddresses(baseName: string): HlsArtifactsResult {
    return {
      masterPlaylistUrl: `${this.base}/circlesfera/hls/${baseName}/master.m3u8`,
      thumbnailUrl: `${this.base}/circlesfera/hls/${baseName}/thumb.jpg`,
    };
  }

  // The files of a stream are uploaded one after the other in the order of
  // their names, the cover last: with it and the playlist there, the stream
  // is whole.
  async findHlsArtifacts(
    baseName: string,
    signal?: AbortSignal,
  ): Promise<HlsArtifactsResult | null> {
    try {
      await Promise.all(
        ['master.m3u8', 'thumb.jpg'].map((name) =>
          this.s3Client.send(
            new HeadObjectCommand({
              Bucket: this.bucket,
              Key: `circlesfera/hls/${baseName}/${name}`,
            }),
            { abortSignal: signal },
          ),
        ),
      );
      return this.hlsAddresses(baseName);
    } catch (error: any) {
      if (
        error?.name === 'NotFound' ||
        error?.$metadata?.httpStatusCode === 404
      ) {
        return null;
      }
      throw error;
    }
  }

  async getMediaArtifact(params: {
    baseFolder: string;
    relativePath: string;
  }): Promise<StorageMediaItem | null> {
    const key = `circlesfera/hls/${params.baseFolder}/${params.relativePath}`;

    // Infer content type from extension
    const ext = path.extname(params.relativePath).toLowerCase();
    let contentType: string;
    switch (ext) {
      case '.m3u8':
        contentType = 'application/vnd.apple.mpegurl';
        break;
      case '.ts':
        contentType = 'video/MP2T';
        break;
      case '.jpg':
      case '.jpeg':
        contentType = 'image/jpeg';
        break;
      case '.png':
        contentType = 'image/png';
        break;
      case '.webp':
        contentType = 'image/webp';
        break;
      default:
        contentType = 'application/octet-stream';
    }

    try {
      this.logger.debug(`Fetching media artifact from S3: ${key}`);
      const response = await this.s3Client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      );

      if (!response.Body) {
        return null;
      }

      // Convert the readable stream to a Buffer
      const chunks: Uint8Array[] = [];
      for await (const chunk of response.Body as AsyncIterable<Uint8Array>) {
        chunks.push(chunk);
      }
      const content = Buffer.concat(chunks);

      return { content, contentType };
    } catch (error: any) {
      if (
        error?.name === 'NoSuchKey' ||
        error?.$metadata?.httpStatusCode === 404
      ) {
        return null;
      }
      this.logger.error(
        `Failed to fetch media artifact from S3 (${key}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw error;
    }
  }
}
