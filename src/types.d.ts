declare module 'upng-js' {
  const UPNG: { encode(images: ArrayBufferLike[], width: number, height: number, colours: number): ArrayBuffer };
  export default UPNG;
}
