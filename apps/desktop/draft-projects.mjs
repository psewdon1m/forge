import { lstat, mkdir, readdir, readFile, realpath, rm } from 'node:fs/promises';
import path from 'node:path';

const draftName = /^Untitled(?:[1-9][0-9]*)?$/;
const projectId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export class DraftProjects {
  constructor(profile) {
    this.profile = profile;
    this.directory = path.join(profile, 'Draft Projects');
  }

  contains(directory) {
    if (!directory) return false;
    const relative = path.relative(this.directory, directory);
    return draftName.test(relative);
  }

  async nextTitle(occupied) {
    await mkdir(this.directory, { recursive: true });
    const used = new Set([...await readdir(this.directory), ...occupied].map(name => name.toLowerCase()));
    let title = 'Untitled';
    for (let index = 1; used.has(title.toLowerCase()); index++) title = 'Untitled' + index;
    return title;
  }

  async entries() {
    let roots;
    try {
      roots = await readdir(this.directory, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    return (await Promise.all(roots.filter(entry => entry.isDirectory() && draftName.test(entry.name)).map(async entry => {
      const directory = path.join(this.directory, entry.name);
      try {
        const manifest = await this.manifest(directory);
        return manifest && { id: manifest.id, title: entry.name, directory, openedAt: manifest.updatedAt };
      } catch { return null; }
    }))).filter(Boolean).sort((left, right) => right.openedAt.localeCompare(left.openedAt));
  }

  async manifest(directory) {
    if (!this.contains(directory)) return null;
    const [profile, root, target] = await Promise.all([realpath(this.profile), realpath(this.directory), realpath(directory)]);
    if (path.relative(profile, root) !== path.basename(this.directory) ||
      path.relative(root, target) !== path.basename(directory)) return null;
    const file = path.join(target, '.forge', 'project.json');
    const [metadata, stats] = await Promise.all([lstat(path.dirname(file)), lstat(file)]);
    if (!metadata.isDirectory() || metadata.isSymbolicLink() || !stats.isFile() || stats.isSymbolicLink() || stats.size > 4096) return null;
    const manifest = JSON.parse(await readFile(file, 'utf8'));
    if (manifest.format !== 'forge-project' || !projectId.test(manifest.projectId)) return null;
    return { id: manifest.projectId, target, updatedAt: stats.mtime.toISOString() };
  }

  async discard(directory, id) {
    const manifest = await this.manifest(directory);
    if (manifest?.id !== id) throw new Error('Draft folder no longer matches the original project');
    await rm(manifest.target, { recursive: true, force: false });
  }

  async includesParent(parent) {
    try {
      const [root, target] = await Promise.all([realpath(this.directory), realpath(parent)]);
      const relative = path.relative(root, target);
      return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  }
}
