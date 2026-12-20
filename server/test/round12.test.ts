import { describe, it, expect, beforeAll } from 'vitest';
import { household, upload, type Household } from './helpers';

let h: Household;
beforeAll(async () => {
  h = await household();
});

describe('Runde 12: Office-Dokumente hochladen', () => {
  const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(40, 1)]);
  const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(40, 1)]);

  it('Word/Excel/OpenOffice/Text werden angenommen und nur zum Herunterladen ausgeliefert', async () => {
    for (const [name, data, mime] of [
      ['vertrag.docx', zip, 'wordprocessingml'],
      ['liste.xlsx', zip, 'spreadsheetml'],
      ['brief.odt', zip, 'opendocument.text'],
      ['alt.doc', ole, 'msword'],
      ['notiz.txt', Buffer.from('Zählerstand 4711\nGrüße'), 'text/plain'],
    ] as const) {
      const f = await upload(h.a, '/api/files', {}, { name, type: 'application/octet-stream', data });
      expect(f.status, `${name}: ${JSON.stringify(f.body)}`).toBe(200);
      expect(f.body.mime).toContain(mime);
      const r = await h.a.get(`/api/files/${f.body.id}`);
      expect(r.status).toBe(200);
      expect(String(r.headers['content-disposition'])).toMatch(/^attachment/);
    }
  });

  it('falscher Inhalt oder unbekannte Endung wird abgelehnt', async () => {
    for (const [name, data] of [
      ['fake.docx', Buffer.from('<html><script>alert(1)</script></html>')],
      ['skript.html', Buffer.from('<html></html>')],
      ['binaer.txt', Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c])],
      ['programm.exe', zip],
    ] as const)
      expect((await upload(h.a, '/api/files', {}, { name, type: 'application/octet-stream', data })).status, name).toBe(400);
  });
});
