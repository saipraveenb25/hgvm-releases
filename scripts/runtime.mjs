import assert from 'node:assert/strict';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { inspect } from './inspect.mjs';

export const name = 'hgvm-windows-x64';
export const repository = 'shader-slang/slang';
export const binaries = cached => [
    'slangi.exe', 'slangvm.node', 'slangvm.node.json', 'slang-compiler.dll',
    ...(cached ? ['slang-core-module.bin'] : []), 'slang-glsl-module.dll', 'slang-glslang.dll',
    'slang-rt.dll', 'platform.dll',
];
export const modules = readFileSync(new URL('./modules.txt', import.meta.url), 'utf8').trim().split(/\r?\n/);
export const notices = {
    LICENSE: 'LICENSE',
    'Apache-2.0.txt': 'LICENSES/Apache-2.0.txt',
    'LLVM-exception.txt': 'LICENSES/LLVM-exception.txt',
    'BSD-3-Clause.txt': 'LICENSES/BSD-3-Clause.txt',
    'BSL-1.0.txt': 'LICENSES/BSL-1.0.txt',
    'MIT.txt': 'LICENSES/MIT.txt',
    'LicenseRef-UOI-NCSA.txt': 'LICENSES/LicenseRef-UOI-NCSA.txt',
    'Unlicense.txt': 'LICENSES/Unlicense.txt',
    'fast_float.txt': 'external/fast_float/LICENSE-MIT',
    'glm.txt': 'external/glm/copying.txt',
    'glslang.txt': 'external/glslang/LICENSE.txt',
    'imgui.txt': 'external/imgui/LICENSE.txt',
    'lz4.txt': 'external/lz4/lib/LICENSE',
    'mimalloc.txt': 'external/mimalloc/LICENSE',
    'miniz.txt': 'external/miniz/LICENSE',
    'nlohmann-json.txt': 'external/nlohmann-json/LICENSE.MIT',
    'replxx.txt': 'external/replxx/LICENSE.md',
    'slang-rhi.txt': 'external/slang-rhi/LICENSE',
    'SPIRV-Headers.txt': 'external/spirv-headers/LICENSE',
    'SPIRV-Tools.txt': 'external/spirv-tools/LICENSE',
    'tinyexr.txt': 'external/tinyexr/LICENSE',
    'unordered_dense.txt': 'external/unordered_dense/LICENSE',
    'Vulkan-Headers.txt': 'external/vulkan/LICENSE.md',
};
const extracts = {
    'vma.txt': ['external/slang-rhi/external/vma/vk_mem_alloc.h', /^\/\/[\s\S]*?\/\/ THE SOFTWARE\./],
    'd3d12ma.txt': ['external/slang-rhi/external/d3d12ma/D3D12MemAlloc.h', /^\/\/[\s\S]*?\/\/ THE SOFTWARE\./],
    'stb.txt': ['external/stb/stb_image.h', /ALTERNATIVE A - MIT License[\s\S]*?THE SOFTWARE\./],
};

export const hash = data => createHash('sha256').update(data).digest('hex');
export const describe = (path, data) => ({ path, size: data.length, sha256: hash(data) });
export const encodeJson = data => Buffer.from(JSON.stringify(data, null, 2) + '\n');
export function json(path, data) {
    const bytes = encodeJson(data);
    inspect(bytes, 'manifest');
    writeFileSync(path, bytes, { flag: 'wx' });
}

// A local source pin has no public provenance. Keep it distinct at every step.
export function provenance(localReview) {
    return localReview ? { format: 'hgvm-local-review/1', repository: 'local' } :
        { format: 'hgvm-runtime/1', repository };
}

export function checkSourceOrigin(origin) {
    const url = 'https://github.com/' + repository;
    // A remote URL can contain credentials. Keep it out of assertion output.
    assert(origin === url || origin === url + '.git', 'Use a fresh checkout of the public source repository');
}

export function checkId(tag, commit) {
    assert(typeof tag === 'string' && tag.length <= 96);
    assert(/^v(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}(?:-[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?$/.test(tag), 'Invalid release tag');
    assert(typeof commit === 'string' && /^[0-9a-f]{40}$/.test(commit), 'Invalid source pin');
}

export function buildInfo(bytes) {
    inspect(bytes, 'build metadata');
    let info;
    try { info = JSON.parse(bytes); }
    catch { throw Error('Invalid build metadata JSON'); }
    assert(isDeepStrictEqual(Object.keys(info).sort(), ['commit', 'dirty', 'version']) &&
        typeof info.version === 'string' && typeof info.dirty === 'boolean' &&
        typeof info.commit === 'string' && /^[0-9a-f]{40}$/.test(info.commit), 'Unexpected build metadata');
    return info;
}

export function read(root, relative) {
    let path = root;
    for (const part of relative.split('/')) {
        assert(!['.', '..', ''].includes(part) && /^[a-zA-Z0-9+_.-]+$/.test(part));
        path = join(path, part);
        assert(!lstatSync(path).isSymbolicLink(), 'Links are unsupported: ' + relative);
    }
    const data = readFileSync(path);
    assert(data.length, 'Empty file: ' + relative);
    return data;
}

export function standardDir(version) {
    const numeric = /^(\d+\.\d+(?:\.\d+)?)(?:-[A-Za-z0-9.-]+)?$/.exec(version);
    assert(numeric, 'Invalid Slang version');
    return 'slang-standard-module-' + numeric[1];
}

export function expectedPaths(directory, cached) {
    return [
        ...binaries(cached).map(file => 'bin/' + file),
        ...modules.map(file => 'bin/' + directory + '/' + file),
        ...[...Object.keys(notices), ...Object.keys(extracts), 'node-api-headers.txt'].map(file => 'licenses/' + file),
    ].sort();
}

export function readNotices(source, headers) {
    assert.equal(JSON.parse(read(headers, 'package.json')).version, '1.9.0');
    const entries = [{ path: 'licenses/node-api-headers.txt', data: read(headers, 'LICENSE') }];
    for (const [file, path] of Object.entries(notices))
        entries.push({ path: 'licenses/' + file, data: read(source, path) });
    for (const [file, [path, pattern]] of Object.entries(extracts)) {
        const text = read(source, path).toString('utf8').match(pattern)?.[0];
        assert(text && text.length < 4096 && text.includes('Copyright'), 'Review license in ' + path);
        entries.push({ path: 'licenses/' + file, data: Buffer.from(text + '\n') });
    }
    return entries;
}

export function signManifest(out, manifest, keyPath) {
    assert(manifest.format === 'hgvm-runtime/1' && manifest.repository === repository, 'Cannot sign a local review');
    inspect(encodeJson(manifest), 'manifest');
    const key = createPrivateKey(readFileSync(keyPath));
    assert.equal(key.asymmetricKeyType, 'ed25519');
    const signature = sign(null, Buffer.from(JSON.stringify(manifest)), key).toString('base64');
    json(join(out, name + '.json'), { manifest, signature });
}
