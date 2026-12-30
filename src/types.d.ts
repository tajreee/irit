declare module 'upng-js' {
  const UPNG: { encode(images: ArrayBufferLike[], width: number, height: number, colours: number): ArrayBuffer };
  export default UPNG;
}
declare module 'libheif-js/libheif-wasm/libheif-bundle.mjs' {
  interface HeifImage {
    get_width(): number;
    get_height(): number;
    is_primary(): boolean;
    display(target: ImageData, done: (result: ImageData | null) => void): void;
    free(): void;
  }
  export default function createLibheif(): { HeifDecoder: new () => { decode(bytes: Uint8Array): HeifImage[] } };
}
