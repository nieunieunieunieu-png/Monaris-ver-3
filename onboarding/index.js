'use strict';

// Registration-only chat visibility gate. Nothing changes channel permissions
// until the server owner explicitly runs /bat-baodanh once.
const {
  Events, SlashCommandBuilder, PermissionFlagsBits, ChannelType, MessageFlags
} = require('discord.js');
const client = require('../client');
const { getGoogleAuthClient } = require('../googleSheets/auth');

const GUILD_ID = process.env.DISCORD_GUILD_ID || '1566691700850688013';
const OWNER_ID = '1398428399357268068';
const ROLE_NAME = '✅ Đã Báo Danh';
const CLASS_CHANNEL = process.env.PICK_ROLE_CHANNEL_ID || '1570260630919979179';
const COLOR_CHANNEL = process.env.PICK_COLOR_CHANNEL_ID || '1570277180234145792';
const ROLE_NAME_ENV = 'ONBOARDING_VERIFIED_ROLE_ID';
const COMMANDS = [new SlashCommandBuilder()
  .setName('bat-baodanh')
  .setDescription('Chủ bot: khóa các kênh chat cho tới khi đăng ký môn phái và Ingame')
  .toJSON()];
const CHAT_TYPES = new Set([
  ChannelType.GuildText, ChannelType.GuildAnnouncement,
  ChannelType.GuildForum, ChannelType.GuildMedia
]);

function sheetId() {
  return process.env.CHARACTER_SPREADSHEET_ID ||
    process.env.GOOGLE_SHEET_ID ||
    process.env.MONARIS_KNOWLEDGE_SPREADSHEET_ID;
}
function publicChannelIds(guild) {
  return new Set([
    CLASS_CHANNEL, COLOR_CHANNEL,
    process.env.WELCOME_CHANNEL_ID,
    guild.systemChannelId,
    process.env.FEEDBACK_CHANNEL_ID
  ].filter(Boolean));
}
async function roleFor(guild, create = false) {
  const configured = String(process.env[ROLE_NAME_ENV] || '').trim();
  if (configured) {
    const role = await guild.roles.fetch(configured).catch(()=>null);
    if (!role) throw new Error(ROLE_NAME_ENV + ' không trỏ tới role hợp lệ');
    if (role.permissions.bitfield !== 0n) throw new Error('Role báo danh được cấu hình có quyền khác 0');
    return role;
  }
  await guild.roles.fetch();
  let role = guild.roles.cache.find(r => r.name === ROLE_NAME && r.permissions.bitfield === 0n);
  if (!role && create) role = await guild.roles.create({
    name:ROLE_NAME,permissions:0n,hoist:false,mentionable:false,
    reason:'Monaris: mở kênh chat sau khi báo danh thành công'
  });
  return role || null;
}
async function grantVerified(member) {
  if (!member?.guild || member.guild.id !== GUILD_ID || member.user?.bot) return false;
  const role = await roleFor(member.guild,false);
  if (!role) return false; // /bat-baodanh has not been activated
  if (!role.editable) throw new Error('Monaris không thể gán role Đã Báo Danh (thứ tự role)');
  if (!member.roles.cache.has(role.id))
    await member.roles.add(role,'Monaris: đã đăng ký tên Ingame và môn phái');
  return true;
}
async function registeredUserIds() {
  const id=sheetId();
  const auth=await getGoogleAuthClient();
  if(!id || !auth) throw new Error('Không có quyền đọc Character_Profiles từ Google Sheets');
  const url='https://sheets.googleapis.com/v4/spreadsheets/' +
    encodeURIComponent(id)+'/values/'+encodeURIComponent("'Character_Profiles'!A2:D10000");
  const res=await auth.request({url,method:'GET',timeout:15000});
  const knownClasses=new Set(['Tố Vấn','Thiết Y','Huyết Hà','Thần Tương','Cửu Linh','Toái Mộng','Long Ngâm','Huyền Cơ']);
  return new Set((res.data.values||[])
    .filter(r=>/^\d{17,20}$/.test(String(r[0]||'')) &&
      String(r[2]||'').trim() && knownClasses.has(String(r[3]||'').trim()))
    .map(r=>String(r[0])));
}
async function enableGate(interaction) {
  if(interaction.user.id!==OWNER_ID) return interaction.reply({
    content:'⛔ Chỉ chủ bot được bật chế độ bắt buộc báo danh.',
    flags:MessageFlags.Ephemeral
  });
  await interaction.deferReply({flags:MessageFlags.Ephemeral});
  const guild=interaction.guild;
  if(!guild || guild.id!==GUILD_ID) return interaction.editReply('Sai server.');
  const me=await guild.members.fetchMe();
  if(!me.permissions.has(PermissionFlagsBits.ManageRoles) ||
     !me.permissions.has(PermissionFlagsBits.ManageChannels)) {
    return interaction.editReply('❌ Monaris cần Manage Roles và Manage Channels.');
  }
  const exempt=publicChannelIds(guild);
  const all=await guild.channels.fetch();
  if(!all.get(CLASS_CHANNEL)) return interaction.editReply('❌ Không tìm thấy kênh chọn môn phái; không khóa kênh để tránh người mới bị mắc kẹt.');
  // Never lock out current users who already completed registration.
  const registered=await registeredUserIds(); // must succeed BEFORE permission changes
  const role=await roleFor(guild,true);
  if(!role.editable) return interaction.editReply('❌ Role báo danh cao hơn hoặc bằng role Monaris.');

  // Fetch only registered people, not the full member list; avoid RAM spikes.
  let backfilled=0, backfillErrors=0;
  for(const userId of registered) {
    let member;
    try { member = await guild.members.fetch(userId); }
    catch(e) {
      if(e.code===10007)continue; // no longer in this server
      backfillErrors++;
      console.error('[Onboarding] Cannot fetch member',userId,e.message);
      continue;
    }
    if(member.user.bot || member.roles.cache.has(role.id))continue;
    try { await member.roles.add(role,'Monaris: khôi phục quyền cho người đã báo danh');backfilled++; }
    catch(e){backfillErrors++;console.error('[Onboarding] Backfill',member.id,e.message);}
  }
  // Do not start lockout if the backfill is incomplete.
  if(backfillErrors) return interaction.editReply('⚠️ Có '+backfillErrors+' thành viên đã báo danh chưa được cấp role. Chưa thay đổi quyền kênh.');
  let applied=0, failed=0;
  for(const ch of all.values()) {
    if(!ch || !CHAT_TYPES.has(ch.type) || exempt.has(ch.id))continue;
    try {
      await ch.permissionOverwrites.edit(guild.roles.everyone,
        {ViewChannel:false}, {reason:'Monaris: cần báo danh để xem kênh chat'});
      await ch.permissionOverwrites.edit(role,
        {ViewChannel:true}, {reason:'Monaris: cấp xem kênh cho người đã báo danh'});
      // Ensure bot's own account remains able to serve its channel modules.
      if(!me.permissions.has(PermissionFlagsBits.Administrator))
        await ch.permissionOverwrites.edit(me,{ViewChannel:true},
          {reason:'Monaris: giữ quyền truy cập kênh cho bot'});
      applied++;
    } catch(e) {
      failed++;
      console.error('[Onboarding] Channel',ch.id,'could not be gated:',e.message);
    }
  }
  console.log('[Onboarding] Activated', {guildId:guild.id,applied,failed,backfilled});
  return interaction.editReply(
    '✅ **Đã bật bắt buộc báo danh.**\n' +
    '🔒 Kênh chat đã áp dụng: **'+applied+'**'+(failed?' · Lỗi: '+failed:'')+'\n' +
    '👥 Khôi phục role cho **'+backfilled+'** thành viên đã đăng ký trước đó.\n' +
    '📍 Kênh báo danh: <#'+CLASS_CHANNEL+'>.\n' +
    'Lưu ý: Nếu role khác đã được cho phép ViewChannel riêng, Discord có thể vẫn cho phép xem kênh đó.'
  );
}
client.on(Events.InteractionCreate,async i=>{
  if(!i.isChatInputCommand() || i.commandName!=='bat-baodanh')return;
  try {await enableGate(i);}
  catch(e){
    console.error('[Onboarding] Error:',e);
    const text='❌ Không bật được báo danh: '+String(e.message||e).slice(0,300);
    if(i.deferred||i.replied)await i.editReply(text).catch(()=>{});
    else await i.reply({content:text,flags:MessageFlags.Ephemeral}).catch(()=>{});
  }
});

module.exports={ONBOARDING_SLASH_COMMANDS:COMMANDS,grantVerified};
