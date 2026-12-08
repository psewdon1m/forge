import path from 'node:path';

export function nativeToolPath(filename) {
  // CreateProcess and some bundled tools still use the Win32 path limit.
  return filename.length >= 260 && path.isAbsolute(filename) ? path.toNamespacedPath(filename) : filename;
}
