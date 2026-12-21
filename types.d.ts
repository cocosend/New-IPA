declare module 'troika-three-text' {
  export * from 'troika-types/packages/troika-three-text/dist/src/index';
}

declare module '*.jpg' {
  const src: string;
  export default src;
}

interface BuildMeta {
  readonly version: string;
  readonly builtAt: string;
  readonly releaseTag: string;
  readonly iosNativeBuild: boolean;
}

declare const __BUILD_META__: BuildMeta;
