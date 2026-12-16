declare module '*.png' {
  const src: string;
  export default src;
}

declare module '*.css';

declare module '*.svg?raw' {
  const svg: string;
  export default svg;
}
