# HGVM development releases

This repository is a **temporary staging area for development releases** of
Slang's Host-Graph Virtual Machine (HGVM). The plan is to ship HGVM as part
of [Slang's standard releases](https://github.com/shader-slang/slang/releases).

HGVM development happens on the
[`h-slang` branch of `shader-slang/slang`](https://github.com/shader-slang/slang/tree/h-slang).
That repository contains the compiler, interpreter and Node-API binding.
Please [report compiler and runtime issues there](https://github.com/shader-slang/slang/issues).

## Release staging

The [manual review workflow](.github/workflows/review.yml) builds an
**unsigned Windows x64 candidate** from a full source commit and a proposed
version. It keeps the ZIP and manifest for seven days. The workflow has
read-only repository permissions and no signing key. It creates no tags or
releases.

The selected commit on `h-slang` must include the native Node-API binding
and implement window frame version 1.

## Contents

- `bin/slangi.exe`, `bin/slangvm.node` and its source revision sidecar
- Slang compiler, runtime and platform libraries with an embedded core module
- The versioned Slang standard modules listed in [modules.txt](scripts/modules.txt)
- Slang and dependency notices under `licenses/`

The package uses Node-API 8. Executing a program through the addon requires
a Vulkan device. The build includes support for sharing Vulkan images on Windows.
The build tools copy only the paths in [runtime.mjs](scripts/runtime.mjs) and
the standard module list. Review both lists and the included notices when
updating the source pin or dependencies.

## Build a candidate

Use a new working directory on Windows x64 with Visual Studio 2022 C++ tools,
CMake, Python 3, Git, PowerShell 7.3+, a Vulkan SDK and Node.js 24.11.1.
Use the same Node.js version for packaging and signing so the compressor
produces identical bytes. Set `$commit` to a reviewed, full lowercase commit
on `h-slang`, and `$tag` to the proposed version, for example `v1.0.0-rc.1`.

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
git clone https://github.com/shader-slang/slang.git slang
git -C slang checkout --detach $commit
git -C slang merge-base --is-ancestor $commit refs/remotes/origin/h-slang
git -C slang submodule update --init --recursive
npm ci --ignore-scripts --no-audit --no-fund
node --test test/runtime.test.mjs
./scripts/build.ps1 -Source slang
node scripts/package.mjs --source slang --bin build/Release/bin --tag $tag --out dist
```

The workflow uses the Windows runner's [vcpkg Vulkan loader](https://github.com/microsoft/vcpkg/tree/master/ports/vulkan-loader)
for the development headers and import library. Locally `build.ps1` defaults
to `VULKAN_SDK`. The packager requires a clean source tree, a matching
revision recorded when the addon was linked and a fresh output directory.
The Release build links the MSVC runtime statically, disables debug information
and trims the checkout prefix from compiler-generated file names. The archive
inspection checks the resulting bytes even if a toolchain ignores these flags.

## Disclosure checks

The packager scans uncompressed file names and contents before creating the
ZIP. It also checks the manifest and any signed envelope. The workflow runs
the check again after the load test, immediately before saving the candidate.
Offline signing independently reconstructs and checks the ZIP before reading
the signing key.

[inspect.mjs](scripts/inspect.mjs) checks ASCII and UTF-16LE strings for drive
paths, network shares, common home and build directories, project metadata,
credential-bearing URLs, private keys and common access token formats. It also
checks the debug directory in each x64 image and rejects CodeView records,
even when they contain only a symbol file name. A finding stops the operation.
Diagnostics identify the rule, zero-based file index and
byte offset without printing the matched data. Rebuild with the offending path
or metadata removed. Compare the index to the ordered list in the manifest if
one has already been created.

These checks cover the original bytes of ZIP entries. They cannot identify
all secrets or interpret every nested binary encoding. Keep a separate review
of the source, embedded data and final artifact before distribution. To repeat
the checks without loading any native code, run the following after extraction.

```powershell
node scripts/smoke.mjs --in dist --runtime review --commit $commit --tag $tag --inspect-only
```

## Review the candidate

Set `$commit` and `$tag` from the approved source and proposed version.
Put the two unsigned candidate files in `dist`. Use a new extraction directory
on an isolated test machine with no access to the signing key.

```powershell
Expand-Archive -LiteralPath dist/hgvm-windows-x64.zip -DestinationPath review
node scripts/smoke.mjs --in dist --runtime review --commit $commit --tag $tag
node scripts/smoke.mjs --in dist --runtime review --commit $commit --tag $tag --gpu
```

The first command after extraction checks the file list and hashes, rebuilds
the ZIP from the extracted files, loads the addon and checks the interpreter
help. The GPU check opens a Vulkan VM and imports the packaged standard library.
It writes a field through a JavaScript reference, invokes a Slang function
and checks the result through the same reference. The hosted workflow runs
the load check. Run the GPU check separately on a Vulkan host before signing.

Inspect the source pin, build logs, archive contents and dependency notices.
Record the approved archive SHA-256 separately from the files.

## Offline signing

Use a trusted copy of these scripts on a separate signing machine. Transfer
only the reviewed ZIP and its unsigned manifest. Compare the ZIP hash with
the approved digest before extracting. Keep the Ed25519 PKCS#8 PEM key outside
the checkout and build systems. Distribute the corresponding public key
independently to verifiers.

```powershell
if ((Get-FileHash dist/hgvm-windows-x64.zip -Algorithm SHA256).Hash -ne $approvedHash) { throw 'Unexpected ZIP' }
Expand-Archive -LiteralPath dist/hgvm-windows-x64.zip -DestinationPath review
node scripts/sign.mjs --in dist --runtime review --commit $commit --tag $tag --key $keyPath
```

The signer checks every extracted file, the ZIP bytes, the source revision,
the version and all manifest fields without executing the candidate. It writes
`dist/hgvm-windows-x64.json` and refuses to replace an existing signature.
The distribution pair consists of that JSON and `hgvm-windows-x64.zip`.
The unsigned JSON is for review only.

The envelope is `{manifest, signature}`. The signature is standard Base64
Ed25519 over UTF-8 `JSON.stringify(manifest)` in the supplied field order,
with no trailing newline. The `hgvm-runtime/1` manifest binds repository,
commit, tag, platform, architecture, Node-API level, window frame version,
archive name, byte length, SHA-256 and the same sizes and hashes for each file.
Verify a signed package on a test host by adding `--public $publicKeyPath`
to the smoke commands.

## Local review without publication

Use a separate, clean Git snapshot with a real source commit and a fresh
Release build to check changes that have yet to reach the public branch.
Build from that checkout using the same configuration and dependencies.
The following example assumes the checkout is in `slang` and the build lives
in `build`. Choose a proposed `$tag` and unused output directories.

```powershell
$commit = git -C slang rev-parse HEAD
node scripts/package.mjs --source slang --bin build/Release/bin --tag $tag --out candidate --local-review
Expand-Archive -LiteralPath candidate/hgvm-windows-x64.zip -DestinationPath local-runtime
node scripts/smoke.mjs --in candidate --runtime local-runtime --commit $commit --tag $tag --local-review --inspect-only
node scripts/smoke.mjs --in candidate --runtime local-runtime --commit $commit --tag $tag --local-review --gpu
```

`--local-review` skips remote and ancestry checks and retains the clean tree,
matching commit, embedded core, file list and disclosure checks. It requires no
key. Its `hgvm-windows-x64.local.json` uses the `hgvm-local-review/1` format
and a `local` source identifier. The normal signer rejects this format, even
if the manifest is renamed. Keep the ZIP and local manifest together for
review. Use a fresh build from the reviewed public commit for distribution.

## Local compatibility fixtures

For local testing only, add `--fixture --key $disposableKeyPath` to the
package command and `--fixture --public $disposablePublicKeyPath` to the
smoke command. This permits an uncommitted build and a separate development
core cache. Disclosure checks still apply. Use an isolated directory and a
throwaway key pair. Keep fixtures local. The review workflow rejects fixture
mode, and the offline signer rejects dirty builds.
