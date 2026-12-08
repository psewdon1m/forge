const localPath = /(?:^|[^\p{L}\p{N}])[a-z]:[\\/]|\\\\|(?:\/home\/|\/Users\/|\/tmp\/|\/var\/|\/etc\/|\/private\/|file:\/\/)/iu;

export function PrivatePathValue({ value, protection }: {
  value: string; protection?: import('./project-api').MetadataProtection;
}) {
  if (protection || localPath.test(value)) {
    return <span data-protection="source_embedded_path">Private path present</span>;
  }
  return <>{value}</>;
}
