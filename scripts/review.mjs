import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { inspect, inspectEntries } from './inspect.mjs';
import {
    buildInfo, checkId, describe, encodeJson, expectedPaths, hash, name, provenance, read, standardDir,
} from './runtime.mjs';
import { zip } from './zip.mjs';

function readManifest(input, publicKey, localReview) {
    const suffix = publicKey ? '.json' : localReview ? '.local.json' : '.unsigned.json';
    const bytes = read(input, name + suffix);
    inspect(bytes, 'manifest');
    let parsed;
    try { parsed = JSON.parse(bytes); }
    catch { throw Error('Invalid manifest JSON'); }
    // Reject duplicate properties, hidden fields and alternative encodings.
    assert(bytes.equals(encodeJson(parsed)), 'Unexpected manifest representation');
    if (!publicKey) return parsed;
    const { manifest, signature } = parsed;
    const key = createPublicKey(readFileSync(publicKey));
    assert.equal(key.asymmetricKeyType, 'ed25519');
    const proof = Buffer.from(signature, 'base64');
    assert(isDeepStrictEqual(parsed, { manifest, signature }) && proof.toString('base64') === signature &&
        verify(null, Buffer.from(JSON.stringify(manifest)), key, proof), 'Invalid manifest signature');
    return manifest;
}

// Reconstruct the complete candidate from the reviewed files. Matching the ZIP
// byte-for-byte also rejects extra entries, alternate names and links.
export function review({ input, runtime, tag, commit, publicKey, fixture = false, localReview = false }) {
    assert(input && runtime && tag && commit, 'Supply --in, --runtime, --tag and --commit');
    checkId(tag, commit);
    assert(!fixture || publicKey, 'Fixtures require a disposable public key');
    assert(!localReview || (!publicKey && !process.env.GITHUB_ACTIONS), 'Local reviews must stay local and unsigned');
    const manifest = readManifest(input, publicKey, localReview);
    const sidecar = buildInfo(read(runtime, 'bin/slangvm.node.json'));
    assert.equal(sidecar.commit, commit, 'Unexpected source revision');
    if (!fixture) assert.equal(sidecar.dirty, false, 'Dirty builds cannot be signed');
    const directory = standardDir(sidecar.version);
    const cached = fixture && existsSync(join(runtime, 'bin/slang-core-module.bin'));
    const paths = expectedPaths(directory, cached);
    const actualPaths = [];
    function visit(relative) {
        for (const item of readdirSync(join(runtime, relative), { withFileTypes: true })) {
            const path = relative + item.name;
            if (item.isDirectory()) visit(path + '/');
            else {
                assert(item.isFile(), 'Unexpected link or device in runtime');
                actualPaths.push(path);
            }
        }
    }
    visit('');
    assert(isDeepStrictEqual(actualPaths.sort(), paths), 'Unexpected runtime layout');
    const entries = paths.map(path => ({ path, data: read(runtime, path) }));
    inspectEntries(entries);
    const archive = read(input, name + '.zip');
    assert(zip(entries).equals(archive), 'Archive differs from reviewed files. Use the build Node version.');
    assert(isDeepStrictEqual(manifest, {
        ...provenance(localReview), commit, tag, platform: 'win32', arch: 'x64',
        napi: 8, windowFrameVersion: 1, archive: name + '.zip',
        size: archive.length, sha256: hash(archive),
        files: entries.map(({ path, data }) => describe(path, data)),
    }), 'Unexpected manifest');
    return { manifest, directory, cached };
}
