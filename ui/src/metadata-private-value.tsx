const localPath = /(?:^|[^\p{L}\p{N}])[a-z]:[\\/]|\\\\|(?:\/home\/|\/Users\/|\/tmp\/|\/var\/|\/etc\/|\/private\/|file:\/\/)/iu;

export function PrivatePathValue({ value }: { value: string }) {
  if (!localPath.test(value)) return <>{value}</>;
  return <details>
    <summary>Private path present</summary>
    <span>{value}</span>
  </details>;
}
