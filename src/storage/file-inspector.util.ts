import { spawn } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as fsPromises from 'fs/promises';
import * as path from 'path';
import * as zlib from 'zlib';

export interface ArchiveEntryInfo {
  path: string;
  size: number;
  compressedSize: number;
  isDirectory: boolean;
  encrypted: boolean;
}

export interface ArchiveInspectionResult {
  format: 'zip' | 'tar' | 'tar.gz' | 'unknown';
  entryCount: number;
  totalUncompressedBytes: number;
  encrypted: boolean;
  truncated: boolean;
  entries: ArchiveEntryInfo[];
}

export interface TextInspectionResult {
  lineCount: number;
  wordCount: number;
  charCount: number;
  language: string;
  encoding: string;
  truncated: boolean;
  searchText: string;
}

export interface PdfInspectionResult {
  pageCount: number | null;
  previewImagePath: string | null;
}

const LANGUAGE_BY_EXT: Record<string, string> = {
  '.md': 'markdown',
  '.mdx': 'markdown',
  '.txt': 'plaintext',
  '.log': 'log',
  '.json': 'json',
  '.jsonc': 'json',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.toml': 'toml',
  '.xml': 'xml',
  '.ini': 'ini',
  '.env': 'dotenv',
  '.conf': 'ini',
  '.properties': 'properties',
  '.csv': 'csv',
  '.tsv': 'tsv',
  '.ts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript',
  '.jsx': 'jsx',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.py': 'python',
  '.rs': 'rust',
  '.go': 'go',
  '.java': 'java',
  '.kt': 'kotlin',
  '.c': 'c',
  '.cpp': 'cpp',
  '.h': 'c',
  '.hpp': 'cpp',
  '.cs': 'csharp',
  '.php': 'php',
  '.rb': 'ruby',
  '.sh': 'bash',
  '.bash': 'bash',
  '.zsh': 'bash',
  '.ps1': 'powershell',
  '.bat': 'batch',
  '.cmd': 'batch',
  '.sql': 'sql',
  '.html': 'html',
  '.htm': 'html',
  '.css': 'css',
  '.scss': 'scss',
  '.less': 'less',
  '.prisma': 'prisma',
  '.graphql': 'graphql',
  '.gql': 'graphql',
  '.dockerfile': 'dockerfile',
  '.tex': 'latex',
  '.rst': 'restructuredtext',
  '.org': 'org',
};

export function detectTextLanguage(filename: string): string {
  const lower = filename.toLowerCase();
  const base = path.basename(lower);
  if (base === 'dockerfile') return 'dockerfile';
  if (base === 'makefile') return 'makefile';
  if (base.startsWith('.env')) return 'dotenv';
  const ext = path.extname(lower);
  return LANGUAGE_BY_EXT[ext] || 'plaintext';
}

export async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

export async function inspectTextFile(
  filePath: string,
  filename: string,
  maxBytes = 256 * 1024,
): Promise<TextInspectionResult> {
  const stat = await fsPromises.stat(filePath);
  const toRead = Math.min(stat.size, maxBytes);
  const fh = await fsPromises.open(filePath, 'r');
  let buf: Buffer;
  try {
    buf = Buffer.alloc(toRead);
    if (toRead > 0) {
      await fh.read(buf, 0, toRead, 0);
    }
  } finally {
    await fh.close();
  }

  const text = buf.toString('utf-8');
  const lines = text.length === 0 ? 0 : text.split(/\r?\n/).length;
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;

  return {
    lineCount: lines,
    wordCount: words,
    charCount: text.length,
    language: detectTextLanguage(filename),
    encoding: 'utf-8',
    truncated: stat.size > maxBytes,
    searchText: text.slice(0, 16_000),
  };
}

export async function readTextFileSnippet(
  filePath: string,
  maxBytes = 2 * 1024 * 1024,
): Promise<{ content: string; truncated: boolean; totalBytes: number }> {
  const stat = await fsPromises.stat(filePath);
  const toRead = Math.min(stat.size, maxBytes);
  const fh = await fsPromises.open(filePath, 'r');
  let buf: Buffer;
  try {
    buf = Buffer.alloc(toRead);
    if (toRead > 0) {
      await fh.read(buf, 0, toRead, 0);
    }
  } finally {
    await fh.close();
  }
  return {
    content: buf.toString('utf-8'),
    truncated: stat.size > maxBytes,
    totalBytes: stat.size,
  };
}

function sanitizeArchivePath(raw: string): string {
  return raw
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .join('/');
}

interface ParsedZipEntry extends ArchiveEntryInfo {
  compressionMethod: number;
  localHeaderOffset: number;
}

async function parseZipCentralDirectory(
  filePath: string,
  maxEntries = 500,
): Promise<{
  entries: ParsedZipEntry[];
  totalCount: number;
  totalUncompressedBytes: number;
  encrypted: boolean;
  truncated: boolean;
}> {
  const stat = await fsPromises.stat(filePath);
  const fileSize = stat.size;
  if (fileSize < 22) {
    throw new Error('File too small to be a valid ZIP archive');
  }

  const tailSize = Math.min(fileSize, 65557);
  const fh = await fsPromises.open(filePath, 'r');
  try {
    const tail = Buffer.alloc(tailSize);
    await fh.read(tail, 0, tailSize, fileSize - tailSize);

    let eocdOffset = -1;
    for (let i = tailSize - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset === -1) {
      throw new Error('ZIP End of Central Directory not found');
    }

    const totalCount = tail.readUInt16LE(eocdOffset + 10);
    const cdSize = tail.readUInt32LE(eocdOffset + 12);
    const cdOffset = tail.readUInt32LE(eocdOffset + 16);

    if (cdOffset + cdSize > fileSize || cdSize > 64 * 1024 * 1024) {
      throw new Error('ZIP Central Directory bounds invalid or unsupported ZIP64');
    }

    const cdBuf = Buffer.alloc(cdSize);
    await fh.read(cdBuf, 0, cdSize, cdOffset);

    const entries: ParsedZipEntry[] = [];
    let pos = 0;
    let totalUncompressedBytes = 0;
    let anyEncrypted = false;
    let parsedCount = 0;

    while (pos + 46 <= cdBuf.length) {
      const sig = cdBuf.readUInt32LE(pos);
      if (sig !== 0x02014b50) break;

      const flags = cdBuf.readUInt16LE(pos + 8);
      const compressionMethod = cdBuf.readUInt16LE(pos + 10);
      const compressedSize = cdBuf.readUInt32LE(pos + 20);
      const uncompressedSize = cdBuf.readUInt32LE(pos + 24);
      const nameLen = cdBuf.readUInt16LE(pos + 28);
      const extraLen = cdBuf.readUInt16LE(pos + 30);
      const commentLen = cdBuf.readUInt16LE(pos + 32);
      const localHeaderOffset = cdBuf.readUInt32LE(pos + 42);

      const rawName = cdBuf.subarray(pos + 46, pos + 46 + nameLen).toString('utf-8');
      const cleanName = sanitizeArchivePath(rawName);
      const isDirectory = rawName.endsWith('/') || rawName.endsWith('\\');
      const encrypted = (flags & 0x01) !== 0;

      if (encrypted) anyEncrypted = true;
      totalUncompressedBytes += uncompressedSize;
      parsedCount++;

      if (cleanName && entries.length < maxEntries) {
        entries.push({
          path: cleanName,
          size: uncompressedSize,
          compressedSize,
          isDirectory,
          encrypted,
          compressionMethod,
          localHeaderOffset,
        });
      }

      pos += 46 + nameLen + extraLen + commentLen;
    }

    return {
      entries,
      totalCount: Math.max(totalCount, parsedCount),
      totalUncompressedBytes,
      encrypted: anyEncrypted,
      truncated: parsedCount > maxEntries,
    };
  } finally {
    await fh.close();
  }
}

export async function extractZipEntryBuffer(
  filePath: string,
  targetEntryPath: string,
  maxBytes = 50 * 1024 * 1024,
): Promise<{ filename: string; buffer: Buffer }> {
  const cleanTarget = sanitizeArchivePath(targetEntryPath);
  if (!cleanTarget) {
    throw new Error('Invalid archive entry path');
  }

  const cd = await parseZipCentralDirectory(filePath, 10000);
  const entry = cd.entries.find((e) => !e.isDirectory && e.path === cleanTarget);
  if (!entry) {
    throw new Error(`Entry '${cleanTarget}' not found in ZIP archive`);
  }
  if (entry.encrypted) {
    throw new Error('Cannot extract encrypted ZIP entry');
  }
  if (entry.size > maxBytes) {
    throw new Error(`Entry exceeds max extraction size (${Math.round(maxBytes / 1024 / 1024)} MB)`);
  }

  const fh = await fsPromises.open(filePath, 'r');
  try {
    const lh = Buffer.alloc(30);
    await fh.read(lh, 0, 30, entry.localHeaderOffset);
    if (lh.readUInt32LE(0) !== 0x04034b50) {
      throw new Error('Invalid ZIP local file header');
    }
    const nameLen = lh.readUInt16LE(26);
    const extraLen = lh.readUInt16LE(28);
    const dataOffset = entry.localHeaderOffset + 30 + nameLen + extraLen;

    const compBuf = Buffer.alloc(entry.compressedSize);
    if (entry.compressedSize > 0) {
      await fh.read(compBuf, 0, entry.compressedSize, dataOffset);
    }

    let out: Buffer;
    if (entry.compressionMethod === 0) {
      out = compBuf;
    } else if (entry.compressionMethod === 8) {
      out = zlib.inflateRawSync(compBuf);
    } else {
      throw new Error(`Unsupported ZIP compression method: ${entry.compressionMethod}`);
    }

    return {
      filename: path.basename(entry.path),
      buffer: out,
    };
  } finally {
    await fh.close();
  }
}

async function inspectTarBuffer(
  tarBuffer: Buffer,
  format: 'tar' | 'tar.gz',
  maxEntries = 500,
): Promise<ArchiveInspectionResult> {
  const entries: ArchiveEntryInfo[] = [];
  let pos = 0;
  let totalCount = 0;
  let totalUncompressedBytes = 0;

  while (pos + 512 <= tarBuffer.length) {
    const header = tarBuffer.subarray(pos, pos + 512);
    // Check for empty end-of-archive block
    if (header.every((b) => b === 0)) break;

    const nameRaw = header.subarray(0, 100).toString('utf-8').replace(/\0.*$/, '');
    const prefixRaw = header.subarray(345, 500).toString('utf-8').replace(/\0.*$/, '');
    const sizeOctal = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
    const typeFlag = header.subarray(156, 157).toString('ascii');

    const size = parseInt(sizeOctal || '0', 8) || 0;
    const fullName = prefixRaw ? `${prefixRaw}/${nameRaw}` : nameRaw;
    const cleanName = sanitizeArchivePath(fullName);
    const isDirectory = typeFlag === '5' || fullName.endsWith('/');

    if (cleanName && typeFlag !== 'x' && typeFlag !== 'g') {
      totalCount++;
      totalUncompressedBytes += size;
      if (entries.length < maxEntries) {
        entries.push({
          path: cleanName,
          size,
          compressedSize: size,
          isDirectory,
          encrypted: false,
        });
      }
    }

    const blocks = Math.ceil(size / 512);
    pos += 512 + blocks * 512;
  }

  return {
    format,
    entryCount: totalCount,
    totalUncompressedBytes,
    encrypted: false,
    truncated: totalCount > maxEntries,
    entries,
  };
}

export async function inspectArchiveFile(
  filePath: string,
  filename: string,
  maxEntries = 500,
): Promise<ArchiveInspectionResult> {
  const lower = filename.toLowerCase();

  if (lower.endsWith('.zip') || lower.endsWith('.jar') || lower.endsWith('.apk') || lower.endsWith('.whl')) {
    const cd = await parseZipCentralDirectory(filePath, maxEntries);
    return {
      format: 'zip',
      entryCount: cd.totalCount,
      totalUncompressedBytes: cd.totalUncompressedBytes,
      encrypted: cd.encrypted,
      truncated: cd.truncated,
      entries: cd.entries.map((e) => ({
        path: e.path,
        size: e.size,
        compressedSize: e.compressedSize,
        isDirectory: e.isDirectory,
        encrypted: e.encrypted,
      })),
    };
  }

  const stat = await fsPromises.stat(filePath);
  // Cap in-memory tar inspection at 100 MB to protect RAM
  if (stat.size <= 100 * 1024 * 1024) {
    if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
      const gzBuf = await fsPromises.readFile(filePath);
      const tarBuf = zlib.gunzipSync(gzBuf);
      return inspectTarBuffer(tarBuf, 'tar.gz', maxEntries);
    }
    if (lower.endsWith('.tar')) {
      const tarBuf = await fsPromises.readFile(filePath);
      return inspectTarBuffer(tarBuf, 'tar', maxEntries);
    }
  }

  return {
    format: 'unknown',
    entryCount: 0,
    totalUncompressedBytes: stat.size,
    encrypted: false,
    truncated: false,
    entries: [],
  };
}

// CRC32 table for pure-Node ZIP creation (bulk download)
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function buildZipBuffer(files: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  const usedNames = new Set<string>();

  for (const file of files) {
    let cleanName = sanitizeArchivePath(file.name) || 'file.bin';
    if (usedNames.has(cleanName)) {
      const ext = path.extname(cleanName);
      const stem = cleanName.slice(0, cleanName.length - ext.length);
      let idx = 2;
      while (usedNames.has(`${stem}-${idx}${ext}`)) idx++;
      cleanName = `${stem}-${idx}${ext}`;
    }
    usedNames.add(cleanName);

    const nameBuf = Buffer.from(cleanName, 'utf-8');
    const crc = crc32(file.data);
    // Use Deflate for compressible files under 20MB, Store for larger/binary speed
    const shouldCompress = file.data.length > 128 && file.data.length < 20 * 1024 * 1024;
    const compData = shouldCompress ? zlib.deflateRawSync(file.data, { level: 6 }) : file.data;
    const method = shouldCompress ? 8 : 0;

    // Local File Header (30 bytes + name)
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4); // version needed
    lh.writeUInt16LE(0x0800, 6); // UTF-8 flag
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(0, 10); // mod time
    lh.writeUInt16LE(0, 12); // mod date
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compData.length, 18);
    lh.writeUInt32LE(file.data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28); // extra len

    localParts.push(lh, nameBuf, compData);

    // Central Directory Header (46 bytes + name)
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4); // version made by
    cd.writeUInt16LE(20, 6); // version needed
    cd.writeUInt16LE(0x0800, 8); // UTF-8 flag
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compData.length, 20);
    cd.writeUInt32LE(file.data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);

    centralParts.push(cd, nameBuf);
    offset += lh.length + nameBuf.length + compData.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function runOptionalCommand(bin: string, args: string[], timeoutMs = 15_000): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'ignore'] });
      const chunks: Buffer[] = [];
      let done = false;
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          child.kill('SIGKILL');
          resolve(null);
        }
      }, timeoutMs);

      child.stdout.on('data', (c: Buffer) => chunks.push(c));
      child.on('error', () => {
        clearTimeout(timer);
        if (!done) {
          done = true;
          resolve(null);
        }
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (!done) {
          done = true;
          resolve(code === 0 ? Buffer.concat(chunks).toString('utf-8') : null);
        }
      });
    } catch {
      resolve(null);
    }
  });
}

export async function inspectPdfFile(
  filePath: string,
  previewOutPrefix?: string,
): Promise<PdfInspectionResult> {
  let pageCount: number | null = null;
  let previewImagePath: string | null = null;

  const infoOut = await runOptionalCommand('pdfinfo', [filePath]);
  if (infoOut) {
    const match = /Pages:\s+(\d+)/i.exec(infoOut);
    if (match) pageCount = Number(match[1]);
  } else {
    // Lightweight fallback: scan up to 512KB for /Type /Page markers
    try {
      const stat = await fsPromises.stat(filePath);
      if (stat.size < 20 * 1024 * 1024) {
        const raw = await fsPromises.readFile(filePath, 'latin1');
        const matches = raw.match(/\/Type\s*\/Page\b/g);
        if (matches && matches.length > 0) {
          pageCount = matches.length;
        }
      }
    } catch {
      // Ignore fallback failure
    }
  }

  if (previewOutPrefix) {
    const ppmOut = await runOptionalCommand('pdftoppm', [
      '-png',
      '-f',
      '1',
      '-l',
      '1',
      '-singlefile',
      '-scale-to',
      '720',
      filePath,
      previewOutPrefix,
    ]);
    if (ppmOut !== null) {
      const candidate = `${previewOutPrefix}.png`;
      try {
        await fsPromises.access(candidate);
        previewImagePath = candidate;
      } catch {
        previewImagePath = null;
      }
    }
  }

  return { pageCount, previewImagePath };
}
