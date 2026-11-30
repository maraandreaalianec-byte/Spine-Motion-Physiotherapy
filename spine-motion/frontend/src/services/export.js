// Minimal Open XML workbook writer: numeric cells stay numeric, text is literal.
const enc = new TextEncoder();
const xml = s => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'
}[c]));
const crc32 = bytes => {
    let c = 0xffffffff;
    for (const b of bytes) {
        c ^= b;
        for (let j = 0; j < 8; j++)
            c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0);
    }
    return (c ^ 0xffffffff) >>> 0;
};
function zip(files) {
    const parts = [], central = [];
    let offset = 0, total = 0;
    for (const [name, content] of Object.entries(files)) {
        const n = enc.encode(name), b = enc.encode(content), crc = crc32(b), l = new Uint8Array(30 + n.length), v = new DataView(l.buffer);
        v.setUint32(0, 0x04034b50, true);
        v.setUint16(4, 20, true);
        v.setUint32(14, crc, true);
        v.setUint32(18, b.length, true);
        v.setUint32(22, b.length, true);
        v.setUint16(26, n.length, true);
        l.set(n, 30);
        const h = new Uint8Array(46 + n.length), d = new DataView(h.buffer);
        d.setUint32(0, 0x02014b50, true);
        d.setUint16(4, 20, true);
        d.setUint16(6, 20, true);
        d.setUint32(16, crc, true);
        d.setUint32(20, b.length, true);
        d.setUint32(24, b.length, true);
        d.setUint16(28, n.length, true);
        d.setUint32(42, offset, true);
        h.set(n, 46);
        parts.push(l, b);
        central.push(h);
        offset += l.length + b.length;
        total += h.length;
    }
    const e = new Uint8Array(22), v = new DataView(e.buffer);
    v.setUint32(0, 0x06054b50, true);
    v.setUint16(8, central.length, true);
    v.setUint16(10, central.length, true);
    v.setUint32(12, total, true);
    v.setUint32(16, offset, true);
    return new Blob([...parts, ...central, e], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
export function workbook(rows) {
    const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', pk = 'http://schemas.openxmlformats.org/package/2006/relationships';
    const sheet = rows.map((r, i) => `<row r="${i + 1}">${r.map((x, j) => {
        const addr = String.fromCharCode(65 + j) + (i + 1);
        if (x && typeof x === 'object' && x.format === 'currency'
            && /^-?\d+(?:\.\d+)?$/.test(String(x.value))) {
            return `<c r="${addr}" s="1"><v>${x.value}</v></c>`;
        }
        return typeof x === 'number' && Number.isFinite(x) ? `<c r="${addr}"><v>${x}</v></c>` : `<c r="${addr}" t="inlineStr"><is><t xml:space="preserve">${xml(x)}</t></is></c>`;
    }).join('')}</row>`).join('');
    return zip({
        '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
        '_rels/.rels': `<Relationships xmlns="${pk}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
        'xl/workbook.xml': `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="Report" sheetId="1" r:id="rId1"/></sheets></workbook>`,
        'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${pk}"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
        'xl/styles.xml': '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;₱&quot;#,##0.00;[Red]-&quot;₱&quot;#,##0.00"/></numFmts><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
        'xl/worksheets/sheet1.xml': `<worksheet xmlns="${ns}"><cols><col min="1" max="1" width="18" customWidth="1"/><col min="2" max="2" width="42" customWidth="1"/><col min="3" max="3" width="20" customWidth="1"/></cols><sheetData>${sheet}</sheetData></worksheet>`
    });
}
export function downloadWorkbook(rows, name) {
    const url = URL.createObjectURL(workbook(rows));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
