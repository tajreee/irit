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
export type ImageKind = 'jpg' | 'png' | 'webp';
export interface ConvertSettings {
  to: 'pdf' | ImageKind;
  /** All images in one PDF, instead of one PDF each. */
  together: boolean;
  a4: boolean;
  /** For pages turned into images. */
  dpi: number;
}
export interface Converted {
  files: File[];
  meta?: string;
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
  | { type: 'convert'; file: File; settings: ConvertSettings }
  /** Gets one image ready for a shared PDF. */
  | { type: 'prepare'; file: File }
  | { type: 'bind'; pictures: File[]; name: string; a4: boolean }
  | { type: 'preview'; file: File }
  | EditRequest;

export interface PageRef {
  source: number;
  index: number;
}
export interface PageSize {
  width: number;
  height: number;
}
/** What the page editor asks for. The answer carries the same ticket. */
export type EditRequest = { ticket: number } & (
  | { type: 'open'; id: number; file: File }
  | { type: 'new-page'; id: number; size: PageSize; file?: File }
  | { type: 'draw'; page: PageRef; height: number }
  | { type: 'save'; parts: PageRef[][]; names: string[] }
);
export type EditReply = { ticket: number } & ({ value: unknown } | { code: FailureCode } | { done: number });
export type ZipLevel = 0 | 1 | 6 | 9;
export type Reply =
  | { type: 'progress'; fraction: number }
  | { type: 'done'; output: Output | Converted }
  | { type: 'preview'; picture: ImageBitmap; meta?: string; pages?: number }
  | { type: 'failed'; code: FailureCode };
