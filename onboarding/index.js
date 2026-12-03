'use strict';

// Class role itself unlocks the CHAT category. No new roles are created.
// Server owner activates the permission change with /bat-baodanh.
const { Events, SlashCommandBuilder, PermissionFlagsBits, ChannelType, MessageFlags } = require('discord.js');
const client = require('../client');

const GUILD_ID=process.env.DISCORD_GUILD_ID || '1566691700850688013';
const OWNER_ID='1398428399357268068';
const CHAT_CATEGORY_ID='1566697575485022278';
const CLASS_CHANNEL=process.env.CHARACTER_PANEL_CHANNEL_ID || '1570260630919979179';
const CLASS_NAMES=['Tố Vấn','Thiết Y','Huyết Hà','Thần Tương','Cửu Linh','Toái Mộng','Long Ngâm','Huyền Cơ'];
const ONBOARDING_SLASH_COMMANDS=[
  new SlashCommandBuilder().setName('bat-baodanh')
    .setDescription('Chủ bot: yêu cầu chọn môn phái để xem danh mục CHAT').toJSON()
];
function normalize(s) {
  return String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'')
    .replace(/đ/g,'d').toLocaleLowerCase('vi-VN').replace(/[^a-z0-9]/g,'');
}
function roleMap() {
  try { return JSON.parse(process.env.CHARACTER_CLASS_ROLE_IDS||'{}'); }
  catch { return {}; }
}
async function getClassRole(guild,className) {
  await guild.roles.fetch();
  const id=roleMap()[className];
  let role=id ? guild.roles.cache.get(String(id)) : null;
  if(!role) role=guild.roles.cache.find(r=>normalize(r.name)===normalize(className));
  return role||null;
}
async function grantClassOnPick(member,className) {
  if(!member?.guild || member.guild.id!==GUILD_ID || member.user?.bot)return false;
  const desired=await getClassRole(member.guild,className);
  if(!desired)throw new Error('Không tìm được role môn phái '+className+' — kiểm tra CHARACTER_CLASS_ROLE_IDS');
  if(!desired.editable)throw new Error('Monaris không có quyền gán role môn phái '+desired.name);
  const allRoles=(await Promise.all(CLASS_NAMES.map(n=>getClassRole(member.guild,n)))).filter(Boolean);
  const remove=allRoles.filter(r=>r.id!==desired.id && member.roles.cache.has(r.id));
  if(remove.length)await member.roles.remove(remove,'Monaris: đổi môn phái khi báo danh');
  if(!member.roles.cache.has(desired.id))
    await member.roles.add(desired,'Monaris: chọn môn phái để vào CHAT');
  return true;
}
async function enableGate(i) {
  if(i.user.id!==OWNER_ID)return i.reply({
    content:'⛔ Chỉ chủ bot được bật chế độ báo danh.',flags:MessageFlags.Ephemeral
  });
  await i.deferReply({flags:MessageFlags.Ephemeral});
  if(i.guildId!==GUILD_ID)return i.editReply('❌ Không đúng server.');
  const guild=i.guild, bot=await guild.members.fetchMe();
  if(!bot.permissions.has(PermissionFlagsBits.ManageChannels)||
     !bot.permissions.has(PermissionFlagsBits.ManageRoles))
    return i.editReply('❌ Monaris cần Manage Channels và Manage Roles.');
  const category=await guild.channels.fetch(CHAT_CATEGORY_ID).catch(()=>null);
  if(!category || category.type!==ChannelType.GuildCategory)
    return i.editReply('❌ Không tìm được danh mục CHAT.');
  const registration=await guild.channels.fetch(CLASS_CHANNEL).catch(()=>null);
  if(!registration)return i.editReply('❌ Không tìm được kênh chọn môn phái. Chưa đổi quyền.');
  if(registration.parentId===category.id)
    return i.editReply('❌ Kênh chọn môn phái đang nằm trong CHAT. Hãy chuyển ra ngoài CHAT trước để người mới không bị khóa.');

  const roles=(await Promise.all(CLASS_NAMES.map(n=>getClassRole(guild,n)))).filter(Boolean);
  if(roles.length!==CLASS_NAMES.length)
    return i.editReply('❌ Thiếu role môn phái: '+CLASS_NAMES.filter(n=>!roles.find(r=>normalize(r.name)===normalize(n) || String(roleMap()[n])===r.id)).join(', ')+'. Chưa đổi quyền.');
  const unique=[...new Map(roles.map(r=>[r.id,r])).values()];
  if(unique.length!==CLASS_NAMES.length)
    return i.editReply('❌ Nhiều môn phái cùng trỏ đến một role. Chưa đổi quyền.');
  if(roles.some(r=>!r.editable))
    return i.editReply('❌ Có role môn phái cao hơn Monaris, không thể cấp cho người mới.');

  // Protect private channels: only gate children which were already public.
  const children=await guild.channels.fetch();
  const publicChildren=[...children.values()].filter(ch=>ch && ch.parentId===category.id &&
    ch.permissionsFor(guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel));
  try {
    await registration.permissionOverwrites.edit(guild.roles.everyone,
      {ViewChannel:true,ReadMessageHistory:true,AddReactions:true},
      {reason:'Monaris: giữ bảng môn phái công khai'});
    await category.permissionOverwrites.edit(guild.roles.everyone,
      {ViewChannel:false},{reason:'Monaris: chọn môn phái trước khi xem CHAT'});
    for(const role of unique)
      await category.permissionOverwrites.edit(role,
        {ViewChannel:true},{reason:'Monaris: role môn phái được xem CHAT'});
  }catch(e){
    console.error('[Onboarding] Category permissions:',e);
    return i.editReply('❌ Có lỗi khi thiết lập CHAT: '+e.message);
  }
  let changed=0,failed=0;
  for (const ch of publicChildren) {
    if(ch.permissionsLocked)continue;
    try {
      await ch.permissionOverwrites.edit(guild.roles.everyone,
        {ViewChannel:false},{reason:'Monaris: yêu cầu chọn môn phái'});
      for(const role of unique)
        await ch.permissionOverwrites.edit(role,{ViewChannel:true},
          {reason:'Monaris: môn phái được xem CHAT'});
      changed++;
    }catch(e){failed++;console.error('[Onboarding] Channel',ch.id,e.message);}
  }
  return i.editReply('✅ **Đã bật chọn môn phái để xem CHAT.**\n' +
    '📂 Danh mục: <#'+CHAT_CATEGORY_ID+'>\n' +
    '⚔️ Chọn emoji môn phái tại <#'+CLASS_CHANNEL+'> là được cấp role và xem CHAT.\n' +
    'Không tạo role mới. Các danh mục khác không bị chỉnh sửa.'+
    (changed?'\nĐã xử lý '+changed+' kênh CHAT có quyền riêng.':'')+
    (failed?'\n⚠️ Còn '+failed+' kênh chưa cập nhật được.':''));
}
client.on(Events.GuildMemberAdd,async member=>{
  if(member.guild.id!==GUILD_ID || member.user?.bot)return;
  // Public welcome message is sent by the existing welcome module.
  // No new role is assigned by this module on join.
});
client.on(Events.InteractionCreate,async i=>{
  if(!i.isChatInputCommand() || i.commandName!=='bat-baodanh')return;
  try {await enableGate(i);}
  catch(e){
    console.error('[Onboarding]',e);
    const msg='❌ Không thiết lập được báo danh: '+e.message;
    if(i.deferred||i.replied)await i.editReply(msg).catch(()=>{});
    else await i.reply({content:msg,flags:MessageFlags.Ephemeral}).catch(()=>{});
  }
});
module.exports={ONBOARDING_SLASH_COMMANDS,grantClassOnPick,getClassRole};
