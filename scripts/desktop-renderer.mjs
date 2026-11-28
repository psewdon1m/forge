import { access, cp, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import path from 'node:path';

export async function stageDesktopRenderer(source, sessions) {
  await mkdir(sessions, { recursive: true });
  const parent = await realpath(sessions);
  const directory = await mkdtemp(path.join(parent, 'renderer-session-'));
  async function cleanup() {
    const target = await realpath(directory).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!target) return;
    if (target !== directory || path.dirname(target) !== parent) {
      throw new Error('The Forge renderer session path changed.');
    }
    await rm(target, { recursive: true, force: true });
  }
  try {
    await cp(source, directory, { recursive: true });
    await Promise.all(['index.html', 'tray-menu.html'].map(name => access(path.join(directory, name))));
  } catch (error) {
    await cleanup();
    throw error;
  }
  return { directory, cleanup };
}
