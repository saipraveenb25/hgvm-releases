import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import {
    binaries, buildInfo, checkId, describe, expectedPaths, hash, json, modules, name,
    read, readNotices, provenance, signManifest, standardDir,
} from './runtime.mjs';
import { inspectEntries } from './inspect.mjs';
import { zip } from './zip.mjs';

const string = { type: 'string' };
const { values: { source, bin, out, tag, key, fixture, 'local-review': localReview } } = parseArgs({ options: {
    source: string, bin: string, out: string, tag: string, key: string, fixture: { type: 'boolean' },
    'local-review': { type: 'boolean' },
} });
assert(source && bin && out && tag, 'Expected --source, --bin, --tag and --out');
assert.equal(!!key, !!fixture, 'Use --key only with --fixture and a disposable key. Sign reviewed candidates separately.');
assert(!(fixture && localReview), 'Choose one local test mode');
assert(!localReview || !process.env.GITHUB_ACTIONS, 'Local reviews must stay local');
const { commit, version, dirty } = buildInfo(read(bin, 'slangvm.node.json'));
checkId(tag, commit);

if (fixture) {
    assert(!process.env.GITHUB_ACTIONS, 'Test fixtures must stay local');
    console.warn('TEST FIXTURE ONLY. Never distribute these files.');
} else {
    const git = (...args) => execFileSync('git', ['-C', source, ...args], { encoding: 'utf8' }).trim();
    assert.equal(dirty, false, 'Rebuild from a clean checkout');
    assert.equal(git('rev-parse', 'HEAD'), commit, 'Source and native addon revisions differ');
    assert(!git('status', '--porcelain', '--untracked-files=normal'), 'Source checkout has changes');
    if (localReview) {
        console.warn('LOCAL REVIEW ONLY. Never distribute these files.');
    } else {
        // A local remote URL can contain credentials. Keep it out of assertion output.
        const origin = git('remote', 'get-url', 'origin');
        assert(/^https:\/\/github\.com\/saipraveenb25\/slang(?:\.git)?$/.test(origin),
            'Use a fresh checkout of the public source repository');
        git('merge-base', '--is-ancestor', commit, 'refs/remotes/origin/h-slang');
    }
}

const cache = readFileSync(resolve(bin, '../../CMakeCache.txt'), 'utf8');
const headers = cache.match(/^SLANG_NODE_API_HEADERS:[^=]+=(.+)$/m)?.[1];
assert(headers, 'Missing SLANG_NODE_API_HEADERS in the build cache');
const cached = !/^SLANG_EMBED_CORE_MODULE:BOOL=ON$/m.test(cache);
assert(!cached || fixture, 'Release builds must embed the core module');
const directory = standardDir(version);
const entries = readNotices(source, headers);
for (const path of [...binaries(cached), ...modules.map(file => directory + '/' + file)]) {
    const data = read(bin, path);
    if (path === 'slangvm.node')
        assert(data.includes('windowFrameVersion'), 'Unsupported native window ABI');
    entries.push({ path: 'bin/' + path, data });
}
entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
inspectEntries(entries);
assert(isDeepStrictEqual(entries.map(entry => entry.path), expectedPaths(directory, cached)), 'Unexpected entry list');
const archive = zip(entries);
const manifest = {
    ...provenance(localReview), commit, tag, platform: 'win32', arch: 'x64',
    napi: 8, windowFrameVersion: 1, archive: name + '.zip',
    size: archive.length, sha256: hash(archive),
    files: entries.map(({ path, data }) => describe(path, data)),
};
mkdirSync(out, { recursive: true });
assert.equal(readdirSync(out).length, 0, 'Output directory must be empty');
if (fixture) signManifest(out, manifest, key);
else json(join(out, name + (localReview ? '.local.json' : '.unsigned.json')), manifest);
writeFileSync(join(out, manifest.archive), archive, { flag: 'wx' });
console.log(tag, commit, archive.length, manifest.sha256);
