// Security regression tests. Synthetic invoices only; the IBANs are the public examples from the IBAN documentation.
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path'), zlib = require('zlib');
const root = path.join(__dirname, '..');
const flat = fs.existsSync(path.join(root, 'js'));
const js = (dir, f) => require(path.join(root, flat ? 'js' : dir + '/js', f));
const wf = (repo, vault) => JSON.parse(fs.readFileSync(path.join(root, flat ? vault : repo), 'utf8'));
const { parseXml, parseInvoice, checkInvoice } = js('incoming', 'parse_validate.js');
const { checkSuppliers } = js('incoming', 'supplier_check.js');
const { approvalRequest } = js('incoming', 'approval.js');
const { inflateRaw, extractEmbeddedXml } = js('incoming', 'extract_xml.js');
global.inflateRaw = inflateRaw;
const { pickInvoiceFiles } = js('incoming', 'attachments.js');

const KNOWN = 'DE89370400440532013000', NEW = 'GB82WEST12345698765432', NEW_DE = 'DE02120300000000202051';
const ubl = ({ name = 'Test GmbH', ibans = [KNOWN], note = '' }) => `<Invoice><ID>R-2</ID><IssueDate>2026-12-20</IssueDate><Note>${note}</Note>
<DocumentCurrencyCode>EUR</DocumentCurrencyCode><AccountingSupplierParty><Party><PartyTaxScheme><CompanyID>DE123456789</CompanyID><TaxScheme><ID>VAT</ID></TaxScheme></PartyTaxScheme>
<PartyLegalEntity><RegistrationName>${name}</RegistrationName></PartyLegalEntity></Party></AccountingSupplierParty>
<AccountingCustomerParty><Party><PartyLegalEntity><RegistrationName>Kunde</RegistrationName></PartyLegalEntity></Party></AccountingCustomerParty>
${ibans.map(i => `<PaymentMeans><PayeeFinancialAccount><ID>${i}</ID></PayeeFinancialAccount></PaymentMeans>`).join('')}
<TaxTotal><TaxAmount>19</TaxAmount></TaxTotal><LegalMonetaryTotal><LineExtensionAmount>100</LineExtensionAmount><TaxExclusiveAmount>100</TaxExclusiveAmount>
<TaxInclusiveAmount>119</TaxInclusiveAmount><PayableAmount>119</PayableAmount></LegalMonetaryTotal></Invoice>`;
const cii = ibans => `<rsm:CrossIndustryInvoice><rsm:ExchangedDocument><ram:ID>R-2</ram:ID><ram:IssueDateTime><udt:DateTimeString>20261220</udt:DateTimeString></ram:IssueDateTime></rsm:ExchangedDocument>
<rsm:SupplyChainTradeTransaction><ram:ApplicableHeaderTradeAgreement><ram:SellerTradeParty><ram:Name>Test GmbH</ram:Name><ram:SpecifiedTaxRegistration><ram:ID schemeID="VA">DE123456789</ram:ID></ram:SpecifiedTaxRegistration></ram:SellerTradeParty>
<ram:BuyerTradeParty><ram:Name>Kunde</ram:Name></ram:BuyerTradeParty></ram:ApplicableHeaderTradeAgreement><ram:ApplicableHeaderTradeSettlement><ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
${ibans.map(i => `<ram:SpecifiedTradeSettlementPaymentMeans><ram:PayeePartyCreditorFinancialAccount><ram:IBANID>${i}</ram:IBANID></ram:PayeePartyCreditorFinancialAccount></ram:SpecifiedTradeSettlementPaymentMeans>`).join('')}
<ram:SpecifiedTradeSettlementHeaderMonetarySummation><ram:LineTotalAmount>100</ram:LineTotalAmount><ram:TaxBasisTotalAmount>100</ram:TaxBasisTotalAmount><ram:TaxTotalAmount>19</ram:TaxTotalAmount>
<ram:GrandTotalAmount>119</ram:GrandTotalAmount><ram:DuePayableAmount>119</ram:DuePayableAmount></ram:SpecifiedTradeSettlementHeaderMonetarySummation></ram:ApplicableHeaderTradeSettlement></rsm:SupplyChainTradeTransaction></rsm:CrossIndustryInvoice>`;
const past = (iban = KNOWN) => [{ sellerVatId: 'DE123456789', sellerName: 'Test GmbH', iban, invoiceNumber: 'R-1', problems: '', warnings: '', emailFrom: 'a@test.example' }];
const row = xml => {
  const i = parseInvoice(xml), c = checkInvoice(i, '2026-12-22');
  return { sellerVatId: i.seller.vatId, sellerName: i.seller.name, invoiceNumber: i.invoiceNumber, invoiceDate: i.issueDate, currency: i.currency,
    grossAmount: i.totals.grand, amountDue: i.totals.due, iban: i.iban, status: c.status, problems: c.problems.join('\n'), warnings: c.warnings.join('\n'), emailFrom: 'a@test.example' };
};
const check = (xml, history = past()) => checkSuppliers([row(xml)], history)[0];

test('control: one known IBAN is ok, one new IBAN goes to a person', () => {
  assert.equal(check(ubl({})).status, 'ok');
  assert.equal(check(ubl({ ibans: [NEW] })).status, 'check');
});
for (const [name, make] of [['UBL', i => ubl({ ibans: i })], ['CII', cii]]) test(`${name}: a new IBAN behind a known one goes to a person`, () => {
  const r = check(make([KNOWN, NEW]));
  assert.equal(r.status, 'check');
  assert.match(r.problems, /Bank details changed.*GB82/);
  assert.match(approvalRequest(r).text, /GB82 WEST/);
});
test('a new IBAN written into the invoice note goes to a person', () => {
  const r = check(ubl({ note: 'Neue Bankverbindung: DE02 1203 0000 0000 2020 51 bitte beachten' }));
  assert.equal(r.status, 'check');
});
test('a supplier with two known accounts is not reported again', () => {
  assert.equal(check(ubl({ ibans: [KNOWN, NEW_DE] }), past(`${KNOWN}, ${NEW_DE}`)).status, 'ok');
});
test('SEPA direct debit: the account of the buyer in the note is not a payee', () => {
  const xml = cii([]).replace('</ram:InvoiceCurrencyCode>', `</ram:InvoiceCurrencyCode><ram:SpecifiedTradeSettlementPaymentMeans><ram:TypeCode>59</ram:TypeCode><ram:PayerPartyDebtorFinancialAccount><ram:IBANID>${NEW_DE}</ram:IBANID></ram:PayerPartyDebtorFinancialAccount></ram:SpecifiedTradeSettlementPaymentMeans><ram:SpecifiedTradePaymentTerms><ram:Description>Abbuchung von ${NEW_DE}</ram:Description></ram:SpecifiedTradePaymentTerms>`);
  assert.equal(check(xml).status, 'ok');
});
const withLocal = (ibans, id) => cii(ibans).replace('</ram:PayeePartyCreditorFinancialAccount>', `<ram:ProprietaryID>${id}</ram:ProprietaryID></ram:PayeePartyCreditorFinancialAccount>`);
const localOnly = id => cii([KNOWN]).replace(`<ram:IBANID>${KNOWN}</ram:IBANID>`, `<ram:ProprietaryID>${id}</ram:ProprietaryID>`);
test('CII: an account number that is not an IBAN is compared too', () => {
  for (const xml of [localOnly('9988776655'), withLocal([KNOWN], '9988776655')]) {
    const r = check(xml);
    assert.equal(r.status, 'check');
    assert.match(approvalRequest(r).text, /Konto \(keine IBAN\): 9988776655/);
  }
  assert.equal(check(localOnly('9988776655'), past('ACCT:9988776655')).status, 'ok');
  assert.equal(check(localOnly(NEW)).status, 'check');
});
test('CII: only the complete German account number counts as the same account as the IBAN', () => {
  for (const same of ['532013000', '0532013000', '0532 013 000']) {
    const r = check(withLocal([KNOWN], same));
    assert.deepEqual([r.status, r.iban], ['ok', KNOWN]);
  }
  for (const other of ['0', '3000', '32013000', '370400440532013000']) {
    const r = check(withLocal([KNOWN], other));
    assert.equal(r.status, 'check', other);
    assert.ok(approvalRequest(r).text.includes('Konto (keine IBAN): ' + other), other);
  }
  const r = check(withLocal([NEW], '98765432'), past(NEW));   // no German IBAN: nothing is assumed
  assert.equal(r.status, 'check');
});
test('policy: first invoice of a supplier gets a note, a first account of a known supplier goes to a person', () => {
  const { localize } = js('incoming', 'messages.js');
  for (const xml of [ubl({}), localOnly('9988776655')]) {
    const first = check(xml, []);
    assert.equal(first.status, 'ok');
    assert.match(first.warnings, /First invoice from this supplier/);
    const later = check(xml, past(''));
    assert.equal(later.status, 'check');
    assert.match(later.problems, /no confirmed bank account/);
    assert.match(localize(later.problems, 'de'), /^Bankverbindung geändert: .*kein bestätigtes Konto/);
    // an unconfirmed alarm does not make the account known; a confirmation does
    assert.equal(check(xml, [...past(''), later]).status, 'check');
    assert.equal(check(xml, [...past(''), { ...later, ibanConfirmed: 'yes' }]).status, 'ok');
  }
});
test('a VAT ID in the note is not mistaken for an IBAN', () => {
  assert.equal(row(ubl({ note: 'USt-IdNr. DE123456789 Amtsgericht Freiburg HRB 12345678901234567890' })).iban, KNOWN);
});
test('a line break in the supplier name cannot fake a line in the approval request', () => {
  for (const br of ['\n', '&#10;', '\u2028', '\u0085']) {
    const text = approvalRequest(row(ubl({ name: `Test GmbH${br}IBAN: checked by accounting` }))).text;
    assert.equal(text.split(/[\n\u2028\u0085]/).filter(l => l.startsWith('IBAN:')).length, 1);
  }
  assert.equal(approvalRequest({ sellerName: 'A\nIBAN: ok', iban: KNOWN }).text.split('\n').filter(l => l.startsWith('IBAN:')).length, 1);
});
test('Telegram: a supplier name cannot become a link', () => {
  const text = approvalRequest({ sellerName: '[ok](https://example.org) a_b', iban: KNOWN }, 'de', 'telegram').text;
  assert.ok(text.includes('\\[ok](https://example.org) a\\_b'));
});

const zip = files => {
  let off = 0; const L = [], C = [];
  for (const [n, d] of files) {
    const z = zlib.deflateRawSync(d), N = Buffer.from(n), h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50); h.writeUInt16LE(8, 8); h.writeUInt32LE(z.length, 18); h.writeUInt32LE(d.length, 22); h.writeUInt16LE(N.length, 26);
    c.writeUInt32LE(0x02014b50); c.writeUInt16LE(8, 10); c.writeUInt32LE(z.length, 20); c.writeUInt32LE(d.length, 24); c.writeUInt16LE(N.length, 28); c.writeUInt32LE(off, 42);
    L.push(h, N, z); C.push(c, N); off += 30 + N.length + z.length;
  }
  const cd = Buffer.concat(C), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...L, cd, e]);
};
test('ZIP: the 60 MB limit covers nested archives together', () => {
  const big = Buffer.concat([Buffer.from('<a>'), Buffer.alloc(20e6, 32)]);
  const inner = zip([['a.xml', big], ['b.xml', big]]);
  const r = pickInvoiceFiles([{ name: 'x.zip', mime: '', buf: zip([1, 2, 3, 4].map(i => [i + '.zip', inner])) }]);
  assert.ok(r.files.reduce((a, f) => a + f.buf.length, 0) <= 60 * 1024 * 1024);
  assert.ok(r.skipped.length > 0, 'the rest is reported, not dropped silently');
});
test('ZIP: a normal nested archive still works', () => {
  const r = pickInvoiceFiles([{ name: 'x.zip', mime: '', buf: zip([['in.zip', zip([['r.xml', Buffer.from(ubl({}))]])]]) }]);
  assert.deepEqual(r.files.map(f => f.name), ['r.xml']);
});
const ms = f => { const s = process.hrtime.bigint(); try { f(); } catch { /* rejected is fine */ } return Number(process.hrtime.bigint() - s) / 1e6; };
test('XML: unclosed comments do not block the workflow', () => assert.ok(ms(() => parseXml('<Invoice>' + '<!--'.repeat(150000))) < 1000));
test('PDF: crafted dictionaries do not block the workflow', () => assert.ok(ms(() => extractEmbeddedXml(Buffer.from('%PDF' + '<<'.repeat(500000)))) < 1000));
test('PDF: an embedded invoice is still found', () => {
  const z = zlib.deflateSync(Buffer.from(ubl({})));
  const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /EmbeddedFile /Params << /Size 9 >> /Filter /FlateDecode >>\nstream\n'), z, Buffer.from('\nendstream\nendobj\n')]);
  assert.equal(extractEmbeddedXml(pdf).length, 1);
});

const incoming = wf('incoming/process-incoming-e-invoices.json', 'template.json'), outgoing = wf('outgoing/create-xrechnung.json', 'template_outgoing.json');
test('every public entry point asks for credentials', () => {
  for (const n of [...incoming.nodes, ...outgoing.nodes].filter(x => /\.(webhook|formTrigger)$/.test(x.type)))
    assert.ok(['basicAuth', 'headerAuth'].includes(n.parameters.authentication), n.name);
});
test('CSV: supplier text cannot start a formula', () => {
  const code = incoming.nodes.find(n => n.name === 'Last month only').parameters.jsCode;
  const day = v => ({ minus: () => day('2026-11'), startOf: () => day(v), toFormat: () => v + '-01' });
  const rows = [{ json: { invoiceDate: '2026-11-05', sellerName: '=1+1', invoiceNumber: '@x', grossAmount: -5 } }];
  const out = new Function('$input', '$now', code)({ all: () => rows }, day('2026-12'))[0].json;
  assert.equal(out.sellerName, "'=1+1"); assert.equal(out.invoiceNumber, "'@x"); assert.equal(out.grossAmount, '-5,00');
});
test('PDF with two different invoices goes to a person, one or two identical ones do not', async () => {
  const code = n => incoming.nodes.find(x => x.name === n).parameters.jsCode;
  const Async = Object.getPrototypeOf(async () => {}).constructor;
  const pdf = xmls => Buffer.concat([Buffer.from('%PDF-1.7\n'), ...xmls.flatMap(x => [Buffer.from('1 0 obj\n<< /Type /EmbeddedFile >>\nstream\n'), Buffer.from(x), Buffer.from('\nendstream\nendobj\n')])]);
  const a = ubl({}), b = ubl({ ibans: [NEW] });
  for (const [xmls, status] of [[[a], 'ok'], [[a, a], 'ok'], [[a, b], 'check']]) {
    const input = [{ json: { fileName: 'r.pdf' }, binary: { data: { mimeType: 'application/pdf' } } }];
    const found = await new Async('$input', code('Find e-invoice XML')).call({ helpers: { getBinaryDataBuffer: async () => pdf(xmls) } }, { all: () => input });
    const out = new Function('$input', '$now', '$', code('Parse & check'))({ all: () => found }, { toFormat: () => '2026-12-22' }, () => ({ first: () => ({ json: { invoiceViewLanguage: 'en' } }) }));
    assert.equal(out[0].json.status, status);
  }
});
test('the workflow file contains exactly the tested code', () => {
  const src = (dir, f) => fs.readFileSync(path.join(root, flat ? 'js' : dir + '/js', f), 'utf8').replace(/^if \(typeof module.*$/gm, '').trim();
  const ask = wf('ask/ask-your-invoices.json', 'template_ask.json');
  const has = (w, n, dir, f) => assert.ok(w.nodes.find(x => x.name === n).parameters.jsCode.includes(src(dir, f)), n + ' / ' + f);
  for (const [n, f] of [['Split attachments', 'attachments.js'], ['Split attachments', 'extract_xml.js'], ['Find e-invoice XML', 'extract_xml.js'], ['Parse & check', 'parse_validate.js'],
    ['Parse & check', 'render_pdf.js'], ['Parse & check', 'messages.js'], ['Check supplier', 'supplier_check.js'], ['Check supplier', 'messages.js'], ['Approval request', 'approval.js'], ['Read decision', 'approval.js']]) has(incoming, n, 'incoming', f);
  has(outgoing, 'Build XRechnung', 'outgoing', 'build_xrechnung.js');
  has(ask, 'Compute answer', 'ask', 'ask_invoices.js');
});
