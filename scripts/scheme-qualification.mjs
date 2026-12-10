import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { catalog, loadCatalog } from './release-policy.mjs';
import { commitFormat, fileDigest, schemeAssetName, schemeManifestName, schemeVersion, verifySchemeManifest } from './release-format.mjs';

const version = JSON.parse(await readFile(new URL('../packages/scheme-editor/package.json', import.meta.url), 'utf8')).version;
if (!schemeVersion.test(version ?? '') || version === '0.0.0') throw new Error('Invalid releasable Scheme version');
const tag = 'scheme-v' + version;
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const revision = git('rev-parse', 'HEAD');
const ref = 'refs/tags/' + tag;
const { GITHUB_REF, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_OUTPUT, KERNEL_COMPAT_REVISION } = process.env;

if (GITHUB_REF?.startsWith('refs/tags/scheme-v')) {
  if (GITHUB_REPOSITORY !== 'psewdon1m/forge' || GITHUB_REF !== ref) throw new Error('Unexpected Scheme release ref');
  const refs = new Map(git('ls-remote', '--exit-code', 'https://github.com/psewdon1m/forge.git',
    'refs/heads/main', ref, ref + '^{}').split(/\r?\n/).map(line => line.split('\t').reverse()));
  if (refs.get('refs/heads/main') !== revision || (refs.get(ref + '^{}') ?? refs.get(ref)) !== revision) {
    throw new Error('Scheme tag, remote main and checked-out revision must identify the same commit');
  }
}

if (process.argv[2] === 'identity') {
  console.log(tag);
} else {
  const directory = process.argv[2];
  if (!directory || !commitFormat.test(KERNEL_COMPAT_REVISION ?? '') || !/^\d+$/.test(GITHUB_RUN_ID ?? '')) {
    throw new Error('Qualification requires the exact Kernel compatibility revision and CI run');
  }
  if (GITHUB_REF === ref) {
    const kernelTag = process.env.KERNEL_COMPAT_TAG ?? '';
    if (!kernelTag.startsWith('kernel-v') || !schemeVersion.test(kernelTag.slice(8))) {
      throw new Error('Configure the published Kernel compatibility tag before releasing Scheme');
    }
    const root = 'https://api.github.com/repos/psewdon1m-exocortex/kernel';
    const github = async endpoint => {
      const headers = process.env.GH_TOKEN ? { Authorization: 'Bearer ' + process.env.GH_TOKEN } : undefined;
      const response = await fetch(root + endpoint, { headers, redirect: 'error', signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error('Published Kernel compatibility release is unavailable');
      return response.json();
    };
    const [release, commit] = await Promise.all([github('/releases/tags/' + kernelTag), github('/commits/' + kernelTag)]);
    if (release.tag_name !== kernelTag || release.draft !== false || release.prerelease !== false ||
        commit.sha !== KERNEL_COMPAT_REVISION) {
      throw new Error('The published Stable Kernel compatibility tag must match the tested revision');
    }
  }
  await verifySchemeManifest(directory, tag, revision);
  const candidateSha256 = await fileDigest(path.join(directory, schemeAssetName));
  const manifestSha256 = await fileDigest(path.join(directory, schemeManifestName));
  if (catalog.catalog_revision !== '4449e65d732ca44b91cec5a6f3ca16c2c618578f') {
    throw new Error('Review Scheme applicability against the new Part 12 catalog revision');
  }
  const { ids } = await loadCatalog();
  const evidence = [`https://github.com/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`];
  const verified = {
    'REL-01': 'Validation and publication jobs have separate permissions and only exact module tags enter signing.',
    'REL-02': 'The Scheme release uses its own version-qualified tag.',
    'REL-03': 'The checkout is bound to the release tag and main on a tag run.',
    'REL-04': 'The module version, exact tag, signed manifest subjects and Kernel selection are checked together.',
    'REL-05': 'The exact browser candidate was exercised with Kernel and is retained by digest for signing.',
    'REL-08': 'The candidate passed the pinned Kernel browser contract and Forge Desktop Scheme checks.',
    'REL-10': 'CI validated the pinned documentation catalog and every catalog link.',
    'REL-11': 'A failed stage preserves the active artifact and allows an explicit retry.',
    'TRUST-04': 'Validation uses a test signing key and the protected signing step reads the production key from standard input.',
    'TRUST-06': 'The Kernel host rejects invalid manifest signatures and artifact digests before activation.',
    'OPS-04': 'Both host contracts and the real candidate browser interaction, save and rollback were exercised.',
    'OPS-05': 'The CI run, exact host revision, source revision, tag and artifact digest accompany qualification.',
  };
  const deferred = new Map([['REL-06', 'signed-artifact'], ['TRUST-03', 'signed-artifact'], ['REL-09', 'release-ready']]);
  const hostReasons = {
    BST: 'Scheme contains browser assets and has no host bootstrap or configuration lifecycle.',
    PERM: 'Scheme ships no host files, OS service or container permissions.',
    CTR: 'The module release ships no containers or deployment manifests.',
    NET: 'Kernel and Forge own networking and deployment. The Scheme frame has no network capability.',
    HLT: 'Scheme runs inside its host and has no separate service health or monitoring endpoints.',
    INT: 'The module defines an editor bridge and document contract. Host enrollments and external service interfaces are outside this delivery.',
    DATA: 'Kernel and Forge handle map persistence and backup. The module owns no storage or upload service.',
  };
  const otherReasons = {
    'REL-07': 'The module has no bootstrap entry point.',
    'REL-12': 'The asset is a versioned browser payload. Neither host consumes it as an installer archive.',
    'TRUST-01': 'The module uses a dedicated Forge release trust key and no SSH or SFTP credentials.',
    'TRUST-02': 'The module uses no SSH or SFTP connection.',
    'TRUST-05': 'The module introduces no runtime service token.',
    'TRUST-07': 'The module has no service secret registry or external provider credentials.',
    'OPS-01': 'The module release has no host maintenance command.',
    'OPS-02': 'The module ships no operator shell commands.',
    'OPS-03': 'The module adds no host deployment procedure.',
    'OPS-06': 'Scheme browser delivery has no host installer or manual host fix.',
    'OPS-07': 'The module exposes no HTTP callback route.',
    'OPS-08': 'The module has no process or container replacement. Kernel qualifies its own manual editor rollback.',
    'OPS-09': 'Scheme has no first-install host transaction. Kernel owns staging and local selection.',
    'OPS-10': 'The module has no enrollment jobs or service credentials.',
    'OPS-11': 'Scheme activation selects a local editor asset without redeploying the Kernel service.',
  };
  const checks = [...ids].map(id => {
    if (verified[id]) return { id, status: 'PASS', reason: verified[id], evidence };
    if (deferred.has(id)) return { id, status: 'UNKNOWN', deferred_until: deferred.get(id), evidence };
    const reason = otherReasons[id] ?? hostReasons[id.split('-')[0]];
    if (!reason) throw new Error('Unclassified Part 12 check ' + id);
    return { id, status: 'N/A', reason, evidence };
  });
  await writeFile(path.join(directory, 'known-problems-report.json'), JSON.stringify({
    schema_version: 1, service: 'scheme', revision, release_tag: tag, candidate_sha256: candidateSha256,
    kernel_compat_revision: KERNEL_COMPAT_REVISION, ...catalog, checks,
  }, null, 2) + '\n');
  const reportSha256 = await fileDigest(path.join(directory, 'known-problems-report.json'));
  await writeFile(GITHUB_OUTPUT, `tag=${tag}\nrevision=${revision}\nasset=${candidateSha256}\nmanifest=${manifestSha256}\nreport=${reportSha256}\n`, { flag: 'a' });
}
