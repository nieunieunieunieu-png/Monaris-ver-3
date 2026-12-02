'use strict';

// One character name occupies one leaderboard position, even if different
// Discord users re-upload the same screenshot. Keep the strongest verified DPS;
// on an exact tie use the most recently saved screenshot (and its class).
function nameKey(value) {
  return String(value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('vi-VN');
}
function newestTime(row) {
  const time = Date.parse(row.updatedAt || '');
  return Number.isFinite(time) ? time : 0;
}
function uniqueCharacters(results) {
  const chosen = new Map();
  for (const row of results) {
    const key = nameKey(row.ingame) || 'discord:' + row.userId;
    const old = chosen.get(key);
    if (!old || row.dps > old.dps ||
        (row.dps === old.dps && (newestTime(row) > newestTime(old) ||
         (newestTime(row) === newestTime(old) && row.row > old.row)))) {
      chosen.set(key, row);
    }
  }
  return [...chosen.values()].sort((a, b) => b.dps - a.dps ||
    newestTime(b) - newestTime(a));
}
module.exports = { uniqueCharacters, nameKey };
