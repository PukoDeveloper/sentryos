declare module 'virtual:sentryos-core-trust' {
  const trust: {
    manifests: Record<string, string>;
    applications: Record<string, { manifestPath: string; mainPath: string; digest: string }>;
  };
  export default trust;
}
