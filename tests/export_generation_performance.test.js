'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const {test}=require('node:test');
const {seed,instrument}=require('../scripts/excel_backup/benchmark_generation');
const full=require('../src/excel/full_backup');
const codec=require('../src/excel/xlsx_codec');
const root=path.resolve(__dirname,'..');
const reference='e326ba73cb3e178fdc3cd77f7d7180f54cb4bb16';
test('multi-block worksheet and shared strings preserve Unicode, XML entities and repeated indexes', () => {
  const rows = Array.from({length: 2400}, (_, i) => [i, '姓名 & <中文> 😀'.repeat(5) + i, '共用']);
  const bytes = codec.createWorkbook([{name: '多段', rows}, {name: '跨表', rows: [rows[0]]}]);
  const result = codec.validateWorkbookStructure(bytes);
  assert.equal(result.shared_string_count, rows.length + 1);
  assert.deepEqual(result.workbook.sheets[0].rows, rows);
  assert.deepEqual(result.workbook.sheets[1].rows, [rows[0]]);
});
test('shared-string export preserves baseline v15 cells, recovery digests and restore data',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'liming-export-parity-'));
  try {
    const dbPath=path.join(dir,'synthetic.sqlite');
    const initialized=spawnSync(process.execPath,[path.join(root,'src/server.js'),'--init-db'],{env:{...process.env,DATA_DIR:dir,DB_PATH:dbPath},encoding:'utf8'});
    assert.equal(initialized.status,0,initialized.stderr);
    const db=new DatabaseSync(dbPath);seed(db,100);
    const options={createdAt:new Date('2026-01-01T00:00:00Z'),appVersion:'synthetic-parity'};
    const optimized=full.buildFullDataBuffer(db,options);
    instrument('src/excel/xlsx_codec.js',[],{},reference);
    const baseline=instrument('src/excel/full_backup.js',[],{},reference).buildFullDataBuffer(db,options);
    const cells=bytes=>codec.parseWorkbook(bytes).sheets.map(({name,state,rows})=>({name,state,rows}));
    assert.deepEqual(cells(optimized.buffer),cells(baseline.buffer),'all values, sheet order, visibility and recovery digests');
    assert.deepEqual(codec.readZip(optimized.buffer).get('xl/styles.xml'),codec.readZip(baseline.buffer).get('xl/styles.xml'));
    const file=path.join(dir,'export.xlsx');fs.writeFileSync(file,optimized.buffer);db.close();
    const before=full.verifyFullData(file);assert.equal(before.version,15);assert.equal(before.workbook.sheets.length,30);
    assert.deepEqual(before.data,full.verifyFullData(baseline.buffer).data,'old inline and new shared-string recovery payloads');
    assert.equal(before.workbook.sheets.filter(sheet=>sheet.state==='veryHidden').length,4);
    const target=path.join(dir,'target.sqlite');fs.copyFileSync(dbPath,target);
    full.restoreFullData({inputPath:file,dbPath:target,mode:'overwrite'});
    const restored=path.join(dir,'restored.xlsx');full.exportFullData({dbPath:target,outputPath:restored,...options});
    const after=full.verifyFullData(restored);
    for(const table of ['lessons','student_pricing','fee_overrides','pricing_standards','recharge_records','student_opening_balances','salary_tables','salary_table_rules','teacher_monthly_performance','staff_salary_monthly','operating_expenses']) assert.deepEqual(after.data[table],before.data[table],table);
  } finally {fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
});

test('optimized XML reader retains entities, rich text, numerical types and malformed-content rejection',()=>{
  const old=instrument('src/excel/xlsx_codec.js',[],{},reference);
  const bytes=codec.createWorkbook([{name:'兼容',rows:[['表头','金额'],['&<😀\r中文',0],['',188.25],['123',-5]]}]);
  assert.deepEqual(codec.parseWorkbook(bytes).sheets,old.parseWorkbook(bytes).sheets);
  for(const malformed of ['<f>1+1</f><v>2</v>','<is><t>\u0001</t></is>']) {
    const entries=codec.readZip(bytes);
    entries.set('xl/worksheets/sheet1.xml',Buffer.from(entries.get('xl/worksheets/sheet1.xml').toString().replace(/<c r="A1"[^>]*>[\s\S]*?<\/c>/,`<c r="A1" t="inlineStr">${malformed}</c>`)));
    assert.throws(()=>codec.validateWorkbookStructure(codec.zipStore([...entries].map(([name,data])=>({name,data})))));
  }
});

test('strict worksheet parsing checks cell references, outer XML, shared text and external content', () => {
  const buffer = codec.createWorkbook([{ name: '结构', rows: [['表头'], ['文本', 1.25]] }]);
  const sheet = 'xl/worksheets/sheet1.xml', strings = 'xl/sharedStrings.xml';
  const mutate = (name, transform) => {
    const entries = codec.readZip(buffer);
    entries.set(name, Buffer.from(transform(entries.get(name)?.toString() || '')));
    return codec.zipStore([...entries].map(([name, data]) => ({ name, data })));
  };
  for (const [name, change, code] of [
    [sheet, xml => xml.replace('<v>1</v>', '<v>9999</v>'), 'XLSX_SHARED_STRING_INDEX_INVALID'],
    [sheet, xml => xml.replace('</worksheet>', '</bad>'), 'XLSX_XML_INVALID'],
    [sheet, xml => xml.replace('</row><row', '</row><unclosed><row'), 'XLSX_XML_INVALID'],
    [sheet, xml => xml.replace('</v></c>', '</c></v>'), 'XLSX_XML_INVALID'],
    [sheet, xml => xml.replace('<v>1.25</v>', '<f>2</f><v>2</v>'), 'XLSX_FORMULA_FORBIDDEN'],
    [strings, xml => xml.replace('文本', '&#1;'), 'XLSX_CONTROL_CHARACTER_INVALID'],
    [strings, xml => xml.replace('文本', '&#xD800;'), 'XLSX_UNICODE_INVALID'],
    [strings, xml => xml.replace('文本', 'a'.repeat(30001)), 'XLSX_CELL_TEXT_TOO_LONG'],
    ['xl/vbaProject.bin', () => '', 'XLSX_EXTERNAL_CONTENT_FORBIDDEN'],
    ['_rels/.rels', xml => xml.replace('Id="rId1"', 'Id="rId1" TargetMode="External"'), 'XLSX_EXTERNAL_CONTENT_FORBIDDEN'],
  ]) assert.throws(() => codec.validateWorkbookStructure(mutate(name, change)), { code });
  const rich = mutate(strings, xml => xml.replace('<t xml:space="preserve">文本</t>', '<r><t>文</t></r><r><t>本</t></r>'));
  assert.deepEqual(codec.validateWorkbookStructure(rich).workbook.sheets[0].rows, [['表头'], ['文本', 1.25]]);
});
