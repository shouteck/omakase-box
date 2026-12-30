// A stand-in for the R2 bucket of the bounty pictures: it holds the files in memory.
import type { Bucket } from '../src/picture.js';

export class StandinBucket implements Bucket {
  readonly files = new Map<string, { body: string; contentType: string; cacheControl: string }>();
  async put(key: string, value: string, options: { httpMetadata: { contentType: string; cacheControl: string } }): Promise<void> {
    this.files.set(key, { body: value, ...options.httpMetadata });
  }
  async delete(key: string): Promise<void> {
    this.files.delete(key);
  }
}
