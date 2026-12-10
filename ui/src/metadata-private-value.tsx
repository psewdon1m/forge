const localPath = /(?:^|[^\p{L}\p{N}])[a-z]:[\\/]|\\\\|(?:\/home\/|\/Users\/|\/tmp\/|\/var\/|\/etc\/|\/private\/|file:\/\/)/iu;
const networkUrl = /(?:^|[^\p{L}\p{N}+.-])(?!file:\/\/)[a-z][a-z0-9+.-]+:\/\/\S/iu;

export function PrivatePathValue({ value, protection }: {
  value: string; protection?: import('./project-api').MetadataProtection;
}) {
  const url = value === 'Private URL present' || networkUrl.test(value);
  if (protection || url || localPath.test(value)) {
    return <span data-protection="source_embedded_path">{url ? 'Private URL present' : 'Private path present'}</span>;
  }
  return <>{value}</>;
}
