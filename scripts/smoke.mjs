import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync, utimesSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { review } from './review.mjs';

const string = { type: 'string' };
const flag = { type: 'boolean' };
const { values } = parseArgs({ options: {
    in: string, runtime: string, tag: string, commit: string, public: string,
    fixture: flag, gpu: flag, 'local-review': flag, 'inspect-only': flag,
} });
const { manifest, directory, cached } = review({
    ...values, input: values.in, publicKey: values.public, localReview: values['local-review'],
});
if (values['inspect-only']) {
    assert(!values.gpu, 'Choose the inspection or GPU check');
    console.log('Checked manifest, disclosure rules and ZIP for', manifest.files.length, 'files', manifest.sha256);
    process.exit(0);
}
assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
assert(Number(process.versions.napi) >= manifest.napi);
const bin = resolve(values.runtime, 'bin');
if (cached) {
    // Development builds can use an external cache keyed to the DLL's mtime.
    // Restore its timestamp on this disposable extraction to avoid rewriting it.
    const timestamp = Number(readFileSync(join(bin, 'slang-core-module.bin')).readBigUInt64LE());
    utimesSync(join(bin, 'slang-compiler.dll'), timestamp, timestamp);
}
process.chdir(bin);
process.env.PATH = [bin, join(process.env.SystemRoot, 'System32'), process.env.SystemRoot].join(';');
delete process.env.SLANG_PATH;
const help = spawnSync(join(bin, 'slangi.exe'), ['--help'], { encoding: 'utf8', timeout: 15000 });
assert.equal(help.status, 0, help.error?.message ?? help.stderr);
assert.match(help.stdout + help.stderr, /Usage: slangi/);
const api = createRequire(import.meta.url)(join(bin, 'slangvm.node'));
assert.deepEqual(Object.keys(api).sort(), [
    'createVM', 'standardModulePath', 'supportsSharedTextures', 'windowFrameVersion',
]);
assert.equal(typeof api.createVM, 'function');
assert.equal(api.windowFrameVersion, manifest.windowFrameVersion);
assert.equal(api.supportsSharedTextures, true);
assert.equal(realpathSync.native(api.standardModulePath), realpathSync.native(join(bin, directory)));
if (values.gpu) {
    const vm = api.createVM();
    try {
        const library = vm.load(fileURLToPath(new URL('../test/counter.slang', import.meta.url)));
        const counter = library.Counter(40);
        const value = library.Counter.value(counter);
        value.value = 41;
        library.increment(counter);
        assert.equal(value.value, 42);
    } finally {
        vm.close();
    }
}
console.log('Verified HGVM', manifest.tag, manifest.commit, values.gpu ? 'with Vulkan' : 'load only');
