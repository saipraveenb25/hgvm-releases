import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import {
    checkId, checkSourceOrigin, describe, expectedPaths, hash, json, name, provenance, signManifest, standardDir,
} from '../scripts/runtime.mjs';
import { inspect, inspectEntries } from '../scripts/inspect.mjs';
import { review } from '../scripts/review.mjs';
import { zip } from '../scripts/zip.mjs';

const tag = 'v1.0.0-rc.1';
const commit = 'a'.repeat(40);

test('release manifests and source checkouts use the upstream Slang repository', () => {
    assert.equal(provenance(false).repository, 'shader-slang/slang');
    assert.equal(provenance(true).repository, 'local');
    checkSourceOrigin('https://github.com/shader-slang/slang');
    checkSourceOrigin('https://github.com/shader-slang/slang.git');
    assert.throws(() => checkSourceOrigin('https://github.com/other/slang.git'), /public source repository/);
    assert.throws(() => checkSourceOrigin('https://github.com/shader-slang/slang-extra'), /public source repository/);
});

test('only valid release ids and a full source pin are accepted', () => {
    checkId(tag, commit);
    for (const invalid of ['main', 'v1.2', 'v01.2.3', 'v1.2.3-x/y', 'v1.2.3-' + 'a'.repeat(97)]) {
        assert.throws(() => checkId(invalid, commit));
    }
    assert.throws(() => checkId(tag, commit.slice(1)));
    assert.throws(() => standardDir('../2.3'));
});

function image(debugType = 13, signature = 'RSDS') {
    // One file-backed section. Place a benign POGO entry first to ensure
    // inspection reaches later entries even in a mixed debug directory.
    const bytes = Buffer.alloc(1024);
    bytes.write('MZ');
    bytes.writeUInt32LE(64, 60);
    bytes.write('PE', 64);
    bytes.writeUInt16LE(0x8664, 68);
    bytes.writeUInt16LE(1, 70);
    bytes.writeUInt16LE(240, 84);
    const optional = 88;
    bytes.writeUInt16LE(0x20b, optional);
    bytes.writeUInt32LE(512, optional + 60);
    bytes.writeUInt32LE(16, optional + 108);
    bytes.writeUInt32LE(0x1020, optional + 160);
    bytes.writeUInt32LE(56, optional + 164);
    const section = optional + 240;
    bytes.writeUInt32LE(512, section + 8);
    bytes.writeUInt32LE(0x1000, section + 12);
    bytes.writeUInt32LE(512, section + 16);
    bytes.writeUInt32LE(512, section + 20);
    const debug = 512 + 32;
    bytes.writeUInt32LE(13, debug + 12);
    bytes.writeUInt32LE(debugType, debug + 28 + 12);
    bytes.writeUInt32LE(48, debug + 28 + 16);
    bytes.writeUInt32LE(0x1080, debug + 28 + 20);
    bytes.writeUInt32LE(640, debug + 28 + 24);
    bytes.write(signature, 640);
    bytes.write('sample.pdb', 640 + (signature === 'RSDS' ? 24 : 16));
    return bytes;
}

test('PE inspection rejects pathless CodeView records, independent of the signature bytes', () => {
    const check = data => inspectEntries([{ path: 'bin/sample.node', data }]);
    for (const signature of ['RSDS', 'NB10']) {
        check(image(13, signature));
        assert.throws(() => check(image(2, signature)), /CodeView debug record/);
    }
    const outside = image(2);
    outside.writeUInt32LE(0x7fffffff, 88 + 160);
    assert.throws(() => check(outside), /Invalid x64 image/);
    const short = image(2);
    short.writeUInt32LE(29, 88 + 164);
    assert.throws(() => check(short), /Invalid x64 image/);
});

function candidate(t, { payload, localReview = false } = {}) {
    const prefix = join(resolve(tmpdir()), 'hgvm-package-test-');
    const root = mkdtempSync(prefix);
    t.after(() => {
        assert.equal(dirname(root), dirname(prefix));
        assert(root.startsWith(prefix) && root.length === prefix.length + 6);
        rmSync(root, { recursive: true });
    });
    const input = join(root, 'candidate');
    const runtime = join(root, 'extracted');
    mkdirSync(input);
    const version = '2026.1-test';
    const entries = expectedPaths(standardDir(version)).map(path => {
        const content = path === 'bin/slangvm.node.json' ?
            JSON.stringify({ version, commit, dirty: false }) : path === 'bin/slangi.exe' && payload ? payload :
            /\.(exe|dll|node)$/.test(path) ? image() : 'test data for ' + path;
        const data = Buffer.from(content);
        mkdirSync(dirname(join(runtime, path)), { recursive: true });
        writeFileSync(join(runtime, path), data);
        return { path, data };
    });
    const archive = zip(entries);
    const manifest = {
        ...provenance(localReview), commit, tag, platform: 'win32', arch: 'x64',
        napi: 8, windowFrameVersion: 1, archive: name + '.zip',
        size: archive.length, sha256: hash(archive),
        files: entries.map(({ path, data }) => describe(path, data)),
    };
    writeFileSync(join(input, manifest.archive), archive);
    json(join(input, name + (localReview ? '.local.json' : '.unsigned.json')), manifest);
    return { input, runtime, tag, commit };
}

test('review, offline signature and verification for synthetic data', t => {
    const options = candidate(t);
    const { manifest } = review(options);
    const keys = generateKeyPairSync('ed25519');
    const key = join(options.input, 'key.pem');
    const publicKey = join(options.input, 'public.pem');
    writeFileSync(key, keys.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    writeFileSync(publicKey, keys.publicKey.export({ type: 'spki', format: 'pem' }));
    signManifest(options.input, manifest, key);
    assert.deepEqual(review({ ...options, publicKey }).manifest, manifest);
    writeFileSync(publicKey, generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }));
    assert.throws(() => review({ ...options, publicKey }), /Invalid manifest signature/);
});

test('a dirty sidecar, unexpected files and changed archives fail review', t => {
    const options = candidate(t);
    assert.throws(() => review({ ...options, tag: 'v2.0.0' }), /Unexpected manifest/);
    writeFileSync(join(options.input, name + '.zip'), 'different');
    assert.throws(() => review(options), /Archive differs/);
    writeFileSync(join(options.runtime, 'extra.dll'), 'extra');
    assert.throws(() => review(options), /Unexpected runtime layout/);
    writeFileSync(join(options.runtime, 'bin/slangvm.node.json'),
        JSON.stringify({ version: '2026.1-test', commit, dirty: true }));
    assert.throws(() => review(options), /Dirty builds/);
});

test('disclosure checks reject narrow and wide paths without echoing the matched value', () => {
    for (const text of [
        'D:\\test-user\\work\\runtime.pdb',
        'X:/builds/test-user/source/util.cpp',
        '\\\\test-user\\work\\runtime.pdb',
        '/Users/test-user/projects',
        '/home/test-user/sample',
        '/tmp/test-user/code',
        'node_modules/test-user/node.h',
        'https' + '://test-user:password@example.invalid/example',
        '-----BEGIN ' + 'PRIVATE KEY-----\ntest-user',
        'ghp' + '_' + 'x'.repeat(36) + ' test-user',
    ]) {
        for (const [encoding, alignment] of [['utf8', 0], ['utf16le', 0], ['utf16le', 1]]) {
            const bytes = Buffer.concat([Buffer.alloc(4 + alignment), Buffer.from(text, encoding), Buffer.alloc(8)]);
            assert.throws(() => inspect(bytes, 'image'), error =>
                /Disclosure check failed in image at byte/.test(error.message) && !error.message.includes('test-user'));
        }
    }
    inspect(Buffer.from('https://example.invalid/include/test.h'), 'URL');
    inspect(Buffer.from('../../../build/Release/module'), 'relative module import');
    inspect(Buffer.from('benchmark:\\nrun'), 'escaped newline');
    assert.throws(() => inspectEntries([{ path: 'D:\\source\\file', data: Buffer.alloc(2) }]), /entry name/);
});

test('offline review rejects a leaking binary even when all declared hashes agree', t => {
    const options = candidate(t, { payload: 'D:\\test-user\\build\\debug.pdb' });
    assert.throws(() => review(options), /Disclosure check failed in entry/);
});

test('the manifest and signed envelope are also checked for disclosure', t => {
    const options = candidate(t);
    const { manifest } = review(options);
    const path = join(options.input, name + '.unsigned.json');
    const contaminated = { ...manifest, extra: 'C:\\test-user\\secret.txt' };
    writeFileSync(path, JSON.stringify(contaminated));
    assert.throws(() => review(options), /Disclosure check failed in manifest/);
    const publicKey = join(options.input, 'unused.pem');
    writeFileSync(join(options.input, name + '.json'), JSON.stringify({ manifest: contaminated }));
    assert.throws(() => review({ ...options, publicKey }), /Disclosure check failed in manifest/);
    writeFileSync(path, JSON.stringify(manifest).replace('{', '{"hidden":"unapproved","hidden":"visible",'));
    assert.throws(() => review(options), /Unexpected manifest representation/);
    assert.throws(() => json(join(options.input, 'rejected.json'), contaminated), /Disclosure check failed in manifest/);
    assert.throws(() => signManifest(options.input, contaminated, 'unused.pem'), /Disclosure check failed in manifest/);
    assert.throws(() => inspect(Buffer.from(JSON.stringify('\\\\test-user\\docs')), 'JSON'), /network path/);
});

test('a local snapshot cannot be signed as a public candidate', t => {
    const options = candidate(t, { localReview: true });
    if (process.env.GITHUB_ACTIONS) {
        assert.throws(() => review({ ...options, localReview: true }), /must stay local/);
    } else {
        const { manifest } = review({ ...options, localReview: true });
        assert.equal(manifest.repository, 'local');
        assert.throws(() => signManifest(options.input, manifest, 'unused.pem'), /Cannot sign a local review/);
    }
    // Even a rename cannot turn a local manifest into a public release.
    renameSync(join(options.input, name + '.local.json'), join(options.input, name + '.unsigned.json'));
    assert.throws(() => review(options), /Unexpected manifest/);
});
