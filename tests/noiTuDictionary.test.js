'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {parseDictionary,normalizeWord}=require('../noiTu/meaning');

test('Vietnamese dictionary matches exact phrases, not fabricated combinations',()=>{
  const dict=parseDictionary('hoa hồng\nhồng nhan\nhọc vấn\nnhan sắc\n');
  assert.ok(dict.has(normalizeWord('Hoa Hồng')));
  assert.ok(dict.has(normalizeWord('HỌC VẤN')));
  assert.ok(!dict.has(normalizeWord('Mixi gaming')));
  assert.ok(!dict.has(normalizeWord('hoa gaming')));
});

test('normalize whitespace and Unicode NFC before dictionary lookup',()=>{
  const dict=parseDictionary('hoa hồng');
  assert.ok(dict.has(normalizeWord('  HOA   HỒNG  ')));
});

test('Hán-Việt words can be found by exact two-syllable entry',()=>{
  const data=parseDictionary('luận điểm\nđiểm xuyết\nđiểm tâm\nhoa hồng\n');
  assert.ok(data.has(normalizeWord('Điểm Xuyết')));
  assert.ok(data.has(normalizeWord('điểm tâm')));
  assert.ok(!data.has(normalizeWord('mixi gaming')));
});
