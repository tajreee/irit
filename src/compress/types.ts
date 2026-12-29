import type { Strength } from './steps';

export type ImageType = 'same' | 'jpg' | 'webp';
export interface Settings {
  strength: Strength;
  /** Bytes, or null for no limit. */
  limit: number | null;
  imageType: ImageType;
}
export interface Output {
  blob: Blob;
  /** Empty when the original file was kept. */
  extension: string;
  meta?: string;
  /** Something the user should know about the result. */
  notice?: string;
}
export type Progress = (fraction: number) => void;

export type FailureCode = 'locked' | 'broken' | 'too-large';
export class Failure extends Error {
  constructor(readonly code: FailureCode) {
    super(code);
  }
}

export interface ZipEntry {
  path: string;
  file: File;
}
export type Request =
  | { type: 'compress'; file: File; settings: Settings }
  | { type: 'zip'; entries: ZipEntry[]; level: ZipLevel }
  | { type: 'preview'; file: File };
export type ZipLevel = 0 | 1 | 6 | 9;
export type Reply =
  | { type: 'progress'; fraction: number }
  | { type: 'done'; output: Output }
  | { type: 'preview'; picture: ImageBitmap; meta?: string }
  | { type: 'failed'; code: FailureCode };
