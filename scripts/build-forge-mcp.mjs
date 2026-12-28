import { rolldown } from 'rolldown';
import path from 'node:path';

export async function buildForgeMcp(file) {
  const bundle = await rolldown({ input: path.join(import.meta.dirname, 'forge-mcp.mjs'), platform: 'node' });
  try {
    const { output } = await bundle.write({ file, format: 'esm', codeSplitting: false });
    const packages = new Set();
    for (const chunk of output) {
      for (const id of chunk.moduleIds) {
        const entry = id.replaceAll('\\', '/').match(/node_modules\/(?:@[^/]+\/)?[^/]+/g)?.at(-1);
        if (entry) packages.add(entry);
      }
    }
    return packages;
  } finally {
    await bundle.close();
  }
}
