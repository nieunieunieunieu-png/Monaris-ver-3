'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { uniqueCharacters } = require('../dpsRanking/dedupe');

test('Rinz appears once despite two Discord submitters with the same image DPS', () => {
  const rows = [
    { row:2, userId:'111', ingame:'Rinz', className:'Tố Vấn', dps:274221, updatedAt:'2026-12-02T02:00:00Z' },
    { row:3, userId:'222', ingame:'rinz ', className:'Cửu Linh', dps:274221, updatedAt:'2026-12-02T02:10:00Z' },
    { row:4, userId:'333', ingame:'Triệu Ca', className:'Long Ngâm', dps:265075, updatedAt:'2026-12-02T02:15:00Z' }
  ];
  const top = uniqueCharacters(rows);
  assert.equal(top.length, 2);
  assert.equal(top[0].ingame, 'rinz ');
  assert.equal(top[0].className, 'Cửu Linh');
  assert.equal(top[0].dps, 274221);
});

test('highest DPS wins over newer but lower result with same character name', () => {
  const rows = [
    {row:2,userId:'111',ingame:'A',dps:320000,updatedAt:'2026-12-02T02:00:00Z'},
    {row:3,userId:'222',ingame:'a',dps:280000,updatedAt:'2026-12-02T02:10:00Z'}
  ];
  assert.equal(uniqueCharacters(rows)[0].dps, 320000);
});
