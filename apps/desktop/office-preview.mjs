import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const officeFormats = new Set(['pptx', 'docx', 'odt']);

export function officeRenderer(format) {
  if (!officeFormats.has(format)) return;
  const candidates = [process.env.FORGE_OFFICE_BIN,
    ...[process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean)
      .map(folder => path.join(folder, 'LibreOffice', 'program', 'soffice.com'))];
  return candidates.find(file => file && path.isAbsolute(file) && existsSync(file));
}

export async function renderOfficePdf(command, copy, workingDirectory) {
  const profile = await mkdtemp(path.join(workingDirectory, 'forge-office-'));
  try {
    const settings = path.join(profile, 'user');
    await mkdir(settings);
    await writeFile(path.join(settings, 'registrymodifications.xcu'), [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<oor:items xmlns:oor="http://openoffice.org/2001/registry">',
      '<item oor:path="/org.openoffice.Office.Common/Security/Scripting">',
      '<prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop>',
      '</item></oor:items>',
    ].join(''));
    await new Promise((resolve, reject) => {
      const process = spawn(command, [
        '-env:UserInstallation=' + pathToFileURL(profile).href,
        '--headless', '--norestore', '--nodefault', '--nofirststartwizard',
        '--convert-to', 'pdf', '--outdir', copy.directory, copy.file,
      ], { shell: false, windowsHide: true, stdio: 'ignore' });
      const deadline = setTimeout(() => process.kill(), 45_000);
      process.once('error', error => { clearTimeout(deadline); reject(error); });
      process.once('close', code => {
        clearTimeout(deadline);
        if (code === 0) resolve();
        else reject(new Error('Office rendering failed.'));
      });
    });
    const file = path.join(copy.directory, 'document.pdf');
    const info = await stat(file);
    if (!info.isFile() || !info.size) throw new Error('Office rendering produced no pages.');
    return { file, bytes: info.size };
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
  }
}
