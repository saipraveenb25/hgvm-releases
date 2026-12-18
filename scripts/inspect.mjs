// Inspect the original bytes of every file before compression. On review the ZIP
// must match a reconstruction of the checked files, including its headers.
// Report the rule and offset only. A match can itself contain a secret.
const rules = [
    // Match drive roots, UNC shares and common POSIX build and home paths.
    // Require a component or string terminator to avoid random drive-like bytes
    // in machine code and diagnostics containing an escaped newline.
    ['absolute drive path', /(?<!\w)[a-z]:[\\/]{1,2}(?:[^\\/:"*?<>|\0-\x1f]{1,256}[\\/.]|[^\\/:"*?<>|\0-\x1f]{3,256}(?=\0|$))/i],
    ['network path', /\\\\[\w.-]+\\{1,2}[\w$.-]+/],
    ['absolute build path', /(?<![\w.])\/(?:home|Users|Volumes|tmp|mnt|builds?|private\/var|var\/folders)\/[\w.-]+/],
    ['build metadata', /(?:node_modules|CMakeFiles)[\\/]|CMakeCache\.txt|\.vcxproj(?:\W|$)/i],
    ['private key', /-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----/],
    ['access token', /\b(?:gh[pousr]_[a-zA-Z0-9]{34,}|github_pat_[a-zA-Z0-9_]{50,}|glpat-[\w-]{18,}|AKIA[A-Z0-9]{16})\b/],
    ['authenticated URL', /https?:\/\/[^@\s/\0]{1,300}@/i],
];

export function inspect(data, label) {
    // UTF-8 and ASCII share the relevant delimiters. Inspect both possible byte
    // alignments of wide strings in native images, including resource sections.
    for (const [encoding, start] of [['latin1', 0], ['utf16le', 0], ['utf16le', 1]]) {
        const text = data.toString(encoding, start);
        for (const [reason, pattern] of rules) {
            const match = pattern.exec(text);
            if (match) {
                const offset = start + match.index * (encoding === 'latin1' ? 1 : 2);
                throw Error('Disclosure check failed in ' + label + ' at byte ' + offset + ' (' + reason + ')');
            }
        }
    }
}

// IMAGE_DEBUG_DIRECTORY entries reference native debug information. Reject
// CodeView records even when the linker used only a PDB basename. Searching
// for the RSDS or NB10 byte sequences alone would match compiler data.
function inspectNative(bytes, label) {
    function requireRange(valid) {
        if (!valid) throw Error('Invalid x64 image or debug directory in ' + label);
    }
    requireRange(bytes.length >= 64 && bytes.readUInt16LE(0) === 0x5a4d);
    const pe = bytes.readUInt32LE(60);
    const optional = pe + 24;
    requireRange(optional <= bytes.length && bytes.readUInt32LE(pe) === 0x4550 &&
        bytes.readUInt16LE(pe + 4) === 0x8664);
    const count = bytes.readUInt16LE(pe + 6);
    const size = bytes.readUInt16LE(pe + 20);
    const sections = optional + size;
    requireRange(size >= 112 && sections <= bytes.length && bytes.readUInt16LE(optional) === 0x20b);
    const headers = bytes.readUInt32LE(optional + 60);
    const directories = bytes.readUInt32LE(optional + 108);
    requireRange(count > 0 && sections + 40 * count <= headers && headers <= bytes.length &&
        112 + 8 * directories <= size);
    if (directories <= 6) return;
    const debug = optional + 112 + 6 * 8;
    const address = bytes.readUInt32LE(debug);
    const length = bytes.readUInt32LE(debug + 4);
    if (!address && !length) return;
    requireRange(address && length && length % 28 === 0);

    // Map the complete directory from an RVA to one file-backed range.
    let offset;
    if (address + length <= headers) offset = address;
    for (let i = 0; i < count; ++i) {
        const section = sections + i * 40;
        const delta = address - bytes.readUInt32LE(section + 12);
        const rawSize = bytes.readUInt32LE(section + 16);
        if (delta < 0 || delta + length > rawSize) continue;
        const raw = bytes.readUInt32LE(section + 20);
        requireRange(offset === undefined && raw >= headers && raw + rawSize <= bytes.length);
        offset = raw + delta;
    }
    requireRange(offset !== undefined);
    for (let entry = offset; entry < offset + length; entry += 28) {
        if (bytes.readUInt32LE(entry + 12) === 2)
            throw Error('Disclosure check failed in ' + label + ' at byte ' + entry + ' (CodeView debug record)');
    }
}

export function inspectEntries(entries) {
    for (const [index, { path, data }] of entries.entries()) {
        inspect(Buffer.from(path), 'entry name ' + index);
        inspect(data, 'entry ' + index);
        if (/\.(exe|dll|node)$/i.test(path)) inspectNative(data, 'entry ' + index);
    }
}
