'use strict';

// Guild class roles are the source of truth. Do not infer from a stale
// Character_Profiles row when the member already picked a Discord class role.
const CLASS_NAMES = ['Tố Vấn','Thiết Y','Huyết Hà','Thần Tương','Cửu Linh','Toái Mộng','Long Ngâm','Huyền Cơ'];
function normalize(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/g,'d')
    .toLowerCase().replace(/[^a-z0-9]/g,'');
}
function configRoleIds() {
  try {
    const map=JSON.parse(process.env.CHARACTER_CLASS_ROLE_IDS || '{}');
    return Object.fromEntries(CLASS_NAMES.map(name=>[name,String(map[name]||'')]));
  } catch { return {}; }
}
function classFromRoles(member) {
  if (!member?.roles?.cache) return null;
  const idMap = configRoleIds();
  const matched = [];
  for (const name of CLASS_NAMES) {
    const byId = idMap[name] && member.roles.cache.has(idMap[name]);
    const byName = member.roles.cache.some(role=>normalize(role.name)===normalize(name));
    if (byId || byName) matched.push(name);
  }
  // Multiple simultaneous class roles should not be guessed.
  return matched.length === 1 ? matched[0] : null;
}
async function currentClass(guild,userId) {
  if (!guild || !userId) return null;
  const member = await guild.members.fetch({user:userId,force:true}).catch(()=>null);
  return classFromRoles(member);
}
module.exports = { currentClass, classFromRoles };
