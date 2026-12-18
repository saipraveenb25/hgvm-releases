import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { review } from './review.mjs';
import { signManifest } from './runtime.mjs';

const string = { type: 'string' };
const { values } = parseArgs({ options: {
    in: string, runtime: string, tag: string, commit: string, key: string,
} });
assert(!process.env.GITHUB_ACTIONS, 'Sign reviewed files offline');
assert(values.key, 'Expected --key with an Ed25519 signing key');
const { manifest } = review({ ...values, input: values.in });
signManifest(values.in, manifest, values.key);
console.log('Signed', manifest.tag, manifest.commit, manifest.sha256);
