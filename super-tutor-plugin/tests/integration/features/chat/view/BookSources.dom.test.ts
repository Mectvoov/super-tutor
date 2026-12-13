/** @vitest-environment jsdom */
import { deflateRawSync } from 'node:zlib';

import { epubChapters } from '@/features/chat/view/BookSources';

function fixture(files: Record<string, string>) {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [path, value] of Object.entries(files)) {
    const name = Buffer.from(path);
    const payload = deflateRawSync(value);
    const record = Buffer.alloc(30);
    record.writeUInt32LE(0x04034b50);
    record.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(payload.length, 20);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    local.push(record, name, payload);
    offset += record.length + name.length + payload.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}

it('reads local EPUB spine order, paths and paragraph boundaries without executing markup', () => {
  const bytes = fixture({
    'META-INF/container.xml': '<container><rootfile full-path="O/book.opf"/></container>',
    'O/book.opf': '<package><manifest><item id="a" href="a.xhtml"/><item id="b" href="b.xhtml"/></manifest>'
      + '<spine><itemref idref="b"/><itemref idref="a"/></spine></package>',
    'O/a.xhtml': '<html><h1>A</h1></html>',
    'O/b.xhtml': '<html><h1>B</h1><p>1</p><p>2</p><script>bad()</script></html>',
  });
  expect(epubChapters(bytes)).toMatchObject([{ chapter: 'O/b.xhtml', body: 'B\n\n1\n\n2' }, { chapter: 'O/a.xhtml' }]);
});

it('refuses invalid archives', () => {
  expect(() => epubChapters(new Uint8Array())).toThrow();
});
