'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {pickStartingPhrase,parseDictionary}=require('../noiTu/meaning');

test('random start is a two-syllable dictionary entry with a possible follow-up',()=>{
  const words=parseDictionary('hoa hồng\nhồng nhan\nnhan sắc\nbốn phương\nđi học\nmixi gaming\n');
  // Choosing the first viable candidate deterministically.
  assert.equal(pickStartingPhrase(words,()=>0),'hoa hồng');
  const selected=pickStartingPhrase(words,()=>1);
  assert.equal(selected,'hồng nhan');
});

test('no valid continuation leaves game unchanged',()=>{
  const terms=parseDictionary('sách vở\nđi học\ntrường học');
  assert.equal(pickStartingPhrase(terms),null);
});
