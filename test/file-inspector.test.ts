import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';
import { ConfigService } from '@nestjs/config';
import { MediaKind } from '@prisma/client';
import { StorageService } from '../src/storage/storage.service';
import {
  buildZipBuffer,
  computeFileSha256,
  extractZipEntryBuffer,
  inspectArchiveFile,
  inspectTextFile,
} from '../src/storage/file-inspector.util';

function buildMinimalTar(entries: Array<{ name: string; content: string }>): Buffer {
  const blocks: Buffer[] = [];
  for (const e of entries) {
    const data = Buffer.from(e.content, 'utf-8');
    const header = Buffer.alloc(512, 0);
    header.write(e.name, 0, 'utf-8');
    header.write('0000644\0', 100, 'ascii');
    header.write('0000000\0', 108, 'ascii');
    header.write('0000000\0', 116, 'ascii');
    header.write(data.length.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
    header.write('00000000000\0', 136, 'ascii');
    header.write('        ', 148, 'ascii');
    header.write('0', 156, 'ascii');
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += header[i];
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
    blocks.push(header);
    const padLen = Math.ceil(data.length / 512) * 512;
    const padded = Buffer.alloc(padLen, 0);
    data.copy(padded);
    blocks.push(padded);
  }
  blocks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(blocks);
}

async function run() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lmh-test-'));
  try {
    const storage = new StorageService(new ConfigService({ UPLOAD_DIR: tmpDir }));

    // 1. MediaKind detection across all 7 kinds
    assert.strictEqual(storage.detectMediaKind('image/heic', 'photo.heic'), MediaKind.IMAGE);
    assert.strictEqual(storage.detectMediaKind(undefined, 'clip.mkv'), MediaKind.VIDEO);
    assert.strictEqual(storage.detectMediaKind(undefined, 'voice.amr'), MediaKind.AUDIO);
    assert.strictEqual(storage.detectMediaKind('application/pdf', 'spec.pdf'), MediaKind.DOCUMENT);
    assert.strictEqual(storage.detectMediaKind(undefined, 'report.docx'), MediaKind.DOCUMENT);
    assert.strictEqual(storage.detectMediaKind(undefined, 'notes.md'), MediaKind.TEXT);
    assert.strictEqual(storage.detectMediaKind(undefined, 'config.yaml'), MediaKind.TEXT);
    assert.strictEqual(storage.detectMediaKind(undefined, 'Dockerfile'), MediaKind.TEXT);
    assert.strictEqual(storage.detectMediaKind(undefined, 'backup.tar.gz'), MediaKind.ARCHIVE);
    assert.strictEqual(storage.detectMediaKind(undefined, 'bundle.zip'), MediaKind.ARCHIVE);
    assert.strictEqual(storage.detectMediaKind(undefined, 'app-release.apk'), MediaKind.ARCHIVE);
    assert.strictEqual(storage.detectMediaKind(undefined, 'firmware.bin'), MediaKind.BINARY);
    assert.strictEqual(storage.detectMediaKind(undefined, 'model.glb'), MediaKind.BINARY);

    // 2. Text file inspection + SHA-256
    const mdPath = path.join(tmpDir, 'plan.md');
    await fs.writeFile(mdPath, '# Lemon Hub\n\nУниверсальное файловое хранилище\n', 'utf-8');
    const sha = await computeFileSha256(mdPath);
    assert.strictEqual(sha.length, 64);
    const textMeta = await inspectTextFile(mdPath, 'plan.md');
    assert.strictEqual(textMeta.language, 'markdown');
    assert.strictEqual(textMeta.lineCount, 4);
    assert.ok(textMeta.searchText.includes('Универсальное'));

    // 3. ZIP build + inspect + extract single entry
    const zipBuf = buildZipBuffer([
      { name: 'docs/readme.txt', data: Buffer.from('Hello Lemon Hub! '.repeat(25), 'utf-8') },
      { name: 'заметки/тест.md', data: Buffer.from('# Привет мир', 'utf-8') },
    ]);
    const zipPath = path.join(tmpDir, 'test.zip');
    await fs.writeFile(zipPath, zipBuf);

    const zipInfo = await inspectArchiveFile(zipPath, 'test.zip');
    assert.strictEqual(zipInfo.format, 'zip');
    assert.strictEqual(zipInfo.entryCount, 2);
    assert.strictEqual(zipInfo.entries[0].path, 'docs/readme.txt');

    const extracted = await extractZipEntryBuffer(zipPath, 'docs/readme.txt');
    assert.strictEqual(extracted.filename, 'readme.txt');
    assert.strictEqual(extracted.buffer.toString('utf-8'), 'Hello Lemon Hub! '.repeat(25));

    const extractedUtf8 = await extractZipEntryBuffer(zipPath, 'заметки/тест.md');
    assert.strictEqual(extractedUtf8.buffer.toString('utf-8'), '# Привет мир');

    // 4. TAR.GZ inspect
    const tarGzBuf = zlib.gzipSync(
      buildMinimalTar([
        { name: 'src/index.ts', content: 'export const ok = true;\n' },
        { name: 'package.json', content: '{"name":"demo"}' },
      ]),
    );
    const tgzPath = path.join(tmpDir, 'release.tar.gz');
    await fs.writeFile(tgzPath, tarGzBuf);

    const tgzInfo = await inspectArchiveFile(tgzPath, 'release.tar.gz');
    assert.strictEqual(tgzInfo.format, 'tar.gz');
    assert.strictEqual(tgzInfo.entryCount, 2);
    assert.strictEqual(tgzInfo.entries[0].path, 'src/index.ts');

    // 5. Disk stats check
    const disk = await storage.getDiskStats();
    assert.ok(disk.totalBytes === null || disk.totalBytes > 0);

    console.log('ALL UNIVERSAL FILE STORAGE TESTS PASSED!');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
