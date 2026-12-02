
'use strict';
const { Events, SlashCommandBuilder, EmbedBuilder, ButtonBuilder, ActionRowBuilder, ButtonStyle, StringSelectMenuBuilder, MessageFlags } = require('discord.js');
const client = require('../client');
const { google } = require('../googleSheets/googleClient');
const { getGoogleAuthClient } = require('../googleSheets/auth');
const { extractDps } = require('./vision');
const { currentClass } = require('./classRoles');
const { uniqueCharacters, nameKey } = require('./dedupe');

const SOURCE = '1571427564843442176';
const BOARD = '1577309280506482759';
const SHEET_ID = process.env.DPS_SPREADSHEET_ID || process.env.PHOBAN12_SPREADSHEET_ID || '1gEIRbebFXvVrQ3zOHueHyzXDXySTBTO6B1MuGjcv_O8';
const MELEE = new Set(['Toái Mộng','Long Ngâm','Huyết Hà','Thiết Y']);
const REMOVED_SHEET = 'DPS_Removed';
// Bất kỳ môn phái nào không thuộc nhóm tay ngắn đều tính là tay dài.
const EPHEMERAL = { flags: MessageFlags.Ephemeral };
const DPS_SLASH_COMMANDS = [
  new SlashCommandBuilder().setName('dpsmuctieu').setDescription('Chủ bot cập nhật mức DPS tối thiểu cho tuần này')
    .addIntegerOption(o => o.setName('tayngan').setDescription('Mức tối thiểu tay ngắn').setMinValue(1).setRequired(true))
    .addIntegerOption(o => o.setName('taydai').setDescription('Mức tối thiểu tay dài').setMinValue(1).setRequired(true)).toJSON()
];
let initPromise = null;
const pendingImages = [];
let processing = false;
let boardChain = Promise.resolve();

function weekId(timestamp = Date.now()) {
  const d = new Date(timestamp + 7 * 3600000);
  const weekday = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() - weekday + 1);
  return d.toISOString().slice(0,10);
}
const fmt = n => Number(n).toLocaleString('vi-VN');
const group = cls => MELEE.has(cls) ? 'melee' : 'ranged';
function owner(i) {
  const id = String(process.env.ADMIN_USER_ID || process.env.BOT_CREATOR_DISCORD_ID || '').trim();
  return Boolean(id && i.user.id === id);
}
const clean = s => String(s || '').replace(/[\r\n@*_~|<>]/g,' ').trim().slice(0,70);

async function sheetsApi() {
  const auth = await getGoogleAuthClient();
  if (!auth) throw new Error('Google Sheets chưa được xác thực');
  return google.sheets({version:'v4',auth});
}
async function ensure() {
  if (!initPromise) initPromise = (async () => {
    const api = await sheetsApi();
    const meta = await api.spreadsheets.get({spreadsheetId:SHEET_ID,fields:'sheets.properties.title'});
    const existing = new Set((meta.data.sheets||[]).map(s=>s.properties.title));
    const additions = ['DPS_Targets','DPS_Results',REMOVED_SHEET].filter(name=>!existing.has(name));
    if (additions.length) await api.spreadsheets.batchUpdate({spreadsheetId:SHEET_ID,
      requestBody:{requests:additions.map(title=>({addSheet:{properties:{title}}}))}});
    if (!existing.has('DPS_Targets')) await setRow(api,'DPS_Targets',1,['Week','MeleeMin','RangedMin','BoardMessageId','UpdatedAt']);
    if (!existing.has('DPS_Results')) await setRow(api,'DPS_Results',1,['Week','UserId','Ingame','Class','Dps','MessageId','ImageUrl','UpdatedAt']);
    if (!existing.has(REMOVED_SHEET)) await setRow(api,REMOVED_SHEET,1,['Week','NameKey','RemovedAt','RemovedBy']);
    return api;
  })().catch(e=>{initPromise=null;throw e;});
  return initPromise;
}
async function getRows(api,tab,range) {
  const r=await api.spreadsheets.values.get({spreadsheetId:SHEET_ID,range:"'"+tab+"'!"+range});
  return r.data.values||[];
}
async function setRow(api,tab,row,values) {
  return api.spreadsheets.values.update({spreadsheetId:SHEET_ID,range:"'"+tab+"'!A"+row,
    valueInputOption:'RAW',requestBody:{values:[values]}});
}
async function append(api,tab,values) {
  return api.spreadsheets.values.append({spreadsheetId:SHEET_ID,range:"'"+tab+"'!A1",
    insertDataOption:'INSERT_ROWS',valueInputOption:'RAW',requestBody:{values:[values]}});
}
async function targetFor(api,week) {
  const all=await getRows(api,'DPS_Targets','A2:E1000');
  const idx=all.findIndex(r=>r[0]===week);
  if(idx<0)return null;
  const r=all[idx];
  return {row:idx+2,week,melee:Number(r[1])||0,ranged:Number(r[2])||0,messageId:String(r[3]||'')};
}
async function resultsFor(api,week) {
  const all=await getRows(api,'DPS_Results','A2:H10000');
  return all.map((r,i)=>({row:i+2,week:r[0],userId:String(r[1]||''),ingame:r[2]||'',
    className:r[3]||'',dps:Number(r[4]),messageId:r[5]||'',url:r[6]||'',updatedAt:r[7]||''}))
    .filter(r=>r.week===week&&r.userId&&Number.isSafeInteger(r.dps)&&r.dps>0);
}
// A removal applies to old screenshots only; a new upload after removal is allowed.
async function removedFor(api,week) {
  const rows=await getRows(api,REMOVED_SHEET,'A2:D10000');
  const deleted=new Map();
  for (const r of rows) {
    if(r[0]!==week || !r[1])continue;
    const when=Date.parse(r[2]||'');
    if(Number.isFinite(when))deleted.set(r[1],Math.max(deleted.get(r[1])||0,when));
  }
  return deleted;
}
async function recordedIds(api) {
  const all=await getRows(api,'DPS_Results','A2:H10000');
  return new Set(all.map(r=>String(r[5]||'')).filter(Boolean));
}
async function suppressCharacter(api,week,ingame,actorId) {
  const key=nameKey(ingame);
  if(!key)return 0;
  // Record the deletion first so older images cannot be backfilled again.
  const removedAt=new Date().toISOString();
  await append(api,REMOVED_SHEET,[week,key,removedAt,actorId]);
  const all=await getRows(api,'DPS_Results','A2:H10000');
  const patches=[];
  for(let j=0;j<all.length;j++) {
    const row=all[j];
    if(row[0]===week && nameKey(row[2])===key && Number(row[4])>0) {
      // Keep message ID and original information for audit/backfill blocking.
      patches.push({range:"'DPS_Results'!E"+(j+2),values:[[0]]});
    }
  }
  if(patches.length)await api.spreadsheets.values.batchUpdate({
    spreadsheetId:SHEET_ID,requestBody:{valueInputOption:'RAW',data:patches}
  });
  return patches.length;
}
function managerControls(week,results,page=0) {
  const entries=uniqueCharacters(results);
  const totalPages=Math.max(1,Math.ceil(entries.length/25));
  const current=Math.min(Math.max(0,page),totalPages-1);
  const slice=entries.slice(current*25,(current+1)*25);
  if(!slice.length)return {content:'📊 Tuần này chưa có kết quả DPS để xóa.',components:[]};
  const options=slice.map(x=>({
    label:(clean(x.ingame)||'Không rõ tên').slice(0,100),
    description:(fmt(x.dps)+' DPS'+(x.className?' · '+clean(x.className):'')).slice(0,100),
    value:String(x.row)
  }));
  const components=[new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder().setCustomId('dps:select:'+week)
      .setPlaceholder('Chọn nhân vật cần xóa kết quả')
      .addOptions(options)
  )];
  if(totalPages>1)components.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('dps:page:'+week+':'+(current-1)).setLabel('Trang trước').setStyle(ButtonStyle.Secondary).setDisabled(current===0),
    new ButtonBuilder().setCustomId('dps:page:'+week+':'+(current+1)).setLabel('Trang sau').setStyle(ButtonStyle.Secondary).setDisabled(current===totalPages-1)
  ));
  return {content:'⚙️ **Quản lý DPS — tuần '+week+'**\nChọn người chơi để xóa khỏi BXH (trang '+(current+1)+'/'+totalPages+').',
    components};
}
async function manageBoard(i) {
  if(!owner(i))return i.reply({content:'⛔ Chỉ chủ bot có quyền chỉnh sửa BXH.',...EPHEMERAL});
  await i.deferReply(EPHEMERAL);
  const week=i.customId.split(':')[2];
  if(week!==weekId())return i.editReply('Chỉ hỗ trợ chỉnh sửa BXH tuần hiện tại.');
  const api=await ensure();
  return i.editReply(managerControls(week,await resultsFor(api,week)));
}
async function managePage(i) {
  if(!owner(i))return i.reply({content:'⛔ Chỉ chủ bot có quyền chỉnh sửa BXH.',...EPHEMERAL});
  await i.deferUpdate();
  const [, , week,rawPage]=i.customId.split(':');
  if(week!==weekId())return i.editReply({content:'Bảng tuần này đã hết hạn.',components:[]});
  const api=await ensure();
  return i.editReply(managerControls(week,await resultsFor(api,week),Number(rawPage)||0));
}
async function selectRemoval(i) {
  if(!owner(i))return i.reply({content:'⛔ Chỉ chủ bot có quyền xóa kết quả.',...EPHEMERAL});
  await i.deferUpdate();
  const week=i.customId.split(':')[2];
  if(week!==weekId())return i.editReply({content:'Bảng tuần này đã hết hạn.',components:[]});
  const row=Number(i.values?.[0]);
  const api=await ensure(),all=await resultsFor(api,week);
  const entry=all.find(x=>x.row===row);
  if(!entry)return i.editReply({content:'Kết quả đã thay đổi. Hãy mở lại mục Chỉnh sửa BXH.',components:[]});
  return i.editReply({
    content:'⚠️ **Xác nhận xóa khỏi BXH**\nNhân vật: **'+clean(entry.ingame)+'**\nDPS: **'+fmt(entry.dps)+'**\n' +
      'Mọi bản ghi trùng tên trong tuần sẽ bị loại khỏi BXH. Ảnh cũ không tự nhập lại; ảnh mới vẫn được chấp nhận.',
    components:[new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('dps:delete:'+week+':'+row)
        .setLabel('Xác nhận xóa').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('dps:cancel:'+week)
        .setLabel('Hủy').setStyle(ButtonStyle.Secondary)
    )]
  });
}
async function confirmRemoval(i) {
  if(!owner(i))return i.reply({content:'⛔ Chỉ chủ bot có quyền xóa kết quả.',...EPHEMERAL});
  await i.deferUpdate();
  const [, , week,rawRow]=i.customId.split(':');
  if(week!==weekId())return i.editReply({content:'Bảng tuần này đã hết hạn.',components:[]});
  const row=Number(rawRow),api=await ensure(),all=await resultsFor(api,week);
  const entry=all.find(x=>x.row===row);
  if(!entry)return i.editReply({content:'Kết quả đã được xóa hoặc thay đổi.',components:[]});
  const deleted=await suppressCharacter(api,week,entry.ingame,i.user.id);
  await refreshBoard();
  return i.editReply({content:'✅ Đã loại **'+clean(entry.ingame)+'** khỏi BXH ('+deleted+' bản ghi).',components:[]});
}
async function profileFor(api,id) {
  const all=await getRows(api,'Character_Profiles','A2:D3000');
  const matches=all.filter(r=>String(r[0])===id&&String(r[3]||'').trim());
  const r=matches.at(-1);
  return r?{ingame:clean(r[2])||'Chưa đặt tên',className:String(r[3]).trim()}:null;
}
async function classFromDiscord(userId, guild) {
  try {
    return await currentClass(guild || client.guilds.cache.first(),userId);
  } catch(error) {
    console.warn('[DpsRanking] Không đọc được role:',error.message);
    return null;
  }
}

// Refresh saved weekly results too: a class change should update the
// existing leaderboard without asking members to send screenshots again.
async function syncResultClasses(api,results, guild) {
  if(!guild || !results.length)return results;
  const changes=[];
  for(const entry of results) {
    const cls=await classFromDiscord(entry.userId,guild);
    const actual=cls||'';
    if (entry.className !== actual) {
      changes.push({range:"'DPS_Results'!D"+entry.row,values:[[actual]]});
      entry.className=actual;
    }
  }
  if(changes.length)await api.spreadsheets.values.batchUpdate({
    spreadsheetId:SHEET_ID,requestBody:{valueInputOption:'RAW',data:changes}
  });
  return results;
}
function boardEmbed(target,results) {
  const sorted=uniqueCharacters(results);
  const embed=new EmbedBuilder().setColor(0x758be4)
    .setTitle('🏆 DPS CHECK CỌC — TUẦN '+target.week)
    .setDescription('📷 Gửi ảnh test tại <#'+SOURCE+'>\n' +
      'Xếp hạng chung theo **DPS cao nhất mỗi người trong tuần**.\n' +
      '✅ Đạt · ❌ Chưa đạt · ➖ Chưa rõ môn phái\n\n' +
      '🎯 Nhấn **DPS tối thiểu** để xem ngưỡng và kết quả cá nhân.')
    .setTimestamp();
  if(!sorted.length) {
    embed.addFields({name:'📊 BẢNG XẾP HẠNG',value:'*Chưa có thành tích tuần này.*'});
  } else {
    // Tách thành nhiều field chỉ để đáp ứng giới hạn 1024 ký tự của Discord;
    // vẫn là MỘT bảng xếp hạng liên tục, không chia theo nhóm tay ngắn/dài.
    const lines=sorted.map((x,i)=>{
      const minimum=x.className ? (group(x.className)==='melee'?target.melee:target.ranged) : null;
      const icon=i===0?'🥇':i===1?'🥈':i===2?'🥉':String(i+1)+'.';
      return icon+' **'+clean(x.ingame)+'**'+(x.className?' · '+clean(x.className):'')+
        ' — **'+fmt(x.dps)+' DPS** '+(minimum===null?'➖':x.dps>=minimum?'✅':'❌');
    });
    let part='',section=1;
    for(const line of lines) {
      if(part && (part.length+line.length+1)>1000) {
        embed.addFields({name:section===1?'📊 BẢNG XẾP HẠNG':'📊 TIẾP THEO',value:part});
        part='';section++;
      }
      part+=(part?'\n':'')+line;
    }
    if(part) embed.addFields({name:section===1?'📊 BẢNG XẾP HẠNG':'📊 TIẾP THEO',value:part});
  }
  return embed.setFooter({text:'Tay ngắn: Toái Mộng, Long Ngâm, Huyết Hà, Thiết Y · Còn lại: tay dài'});
}
function refreshBoard() {
  boardChain=boardChain.catch(()=>{}).then(async()=>{
    const api=await ensure(),week=weekId(),target=await targetFor(api,week);
    if(!target||!target.melee||!target.ranged)return;
    const results=await resultsFor(api,week);
    const channel=await client.channels.fetch(BOARD);
    await syncResultClasses(api,results,channel.guild);
    if(!channel?.send)throw new Error('Không tìm thấy kênh bảng xếp hạng.');
    const payload={
      embeds:[boardEmbed(target,results)],
      components:[new ActionRowBuilder().addComponents(new ButtonBuilder()
        .setCustomId('dps:min:'+week).setLabel('DPS tối thiểu').setEmoji('🎯').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('dps:manage:'+week).setLabel('Chỉnh sửa BXH').setEmoji('⚙️').setStyle(ButtonStyle.Secondary))],
      allowedMentions:{parse:[]}
    };
    let old=target.messageId?await channel.messages.fetch(target.messageId).catch(()=>null):null;
    if(old?.author?.id===client.user.id)await old.edit(payload);
    else {
      const sent=await channel.send(payload);
      await setRow(api,'DPS_Targets',target.row,[week,target.melee,target.ranged,sent.id,new Date().toISOString()]);
    }
  });
  return boardChain;
}
async function setTarget(i) {
  if(!owner(i))return i.reply({content:'❌ Chỉ chủ bot được cập nhật DPS tối thiểu.',...EPHEMERAL});
  await i.deferReply(EPHEMERAL);
  const melee=i.options.getInteger('tayngan',true);
  const ranged=i.options.getInteger('taydai',true);
  const api=await ensure(),week=weekId(),current=await targetFor(api,week);
  const value=[week,melee,ranged,current?.messageId||'',new Date().toISOString()];
  if(current)await setRow(api,'DPS_Targets',current.row,value);
  else await append(api,'DPS_Targets',value);
  await refreshBoard();
  void backfillThisWeek();
  return i.editReply('✅ Tuần **'+week+'** đã cập nhật:\n⚔️ Tay ngắn: **'+fmt(melee)+' DPS**\n🏹 Tay dài: **'+fmt(ranged)+' DPS**.');
}
async function minimum(i) {
  await i.deferReply(EPHEMERAL);
  const week=i.customId.split(':')[2],api=await ensure(),target=await targetFor(api,week);
  if(!target)return i.editReply('Chưa thiết lập DPS tối thiểu.');
  const className=await classFromDiscord(i.user.id,i.guild);
  if(!className)return i.editReply('🎯 Tay ngắn: **'+fmt(target.melee)+' DPS**\n🎯 Tay dài: **'+fmt(target.ranged)+' DPS**\n\nBạn chưa chọn role môn phái Discord hoặc có nhiều role môn phái.');
  const needed=group(className)==='melee'?target.melee:target.ranged;
  const results=await resultsFor(api,week),best=results.find(r=>r.userId===i.user.id);
  const result=best?(best.dps>=needed?'✅ Đạt yêu cầu, vượt '+fmt(best.dps-needed)+' DPS.':'❌ Chưa đạt, thiếu '+fmt(needed-best.dps)+' DPS.'):'📸 Chưa có kết quả tuần này.';
  return i.editReply('⚔️ **'+className+'**\n🎯 Mức tối thiểu: **'+fmt(needed)+' DPS**\n'+
    (best?'📊 Kỷ lục: **'+fmt(best.dps)+' DPS**\n':'')+result);
}
const images=m=>[...m.attachments.values()].filter(a=>
  ['image/png','image/jpeg','image/webp'].includes(String(a.contentType||'').split(';')[0].toLowerCase()));
async function processImage(m, silent = false) {
  const api=await ensure(),week=weekId(m.createdTimestamp || Date.now());
  if (week !== weekId()) return;
  const target=await targetFor(api,week);
  if(!target||!target.melee||!target.ranged) {
    if (!silent) return m.reply({content:'📅 Tuần này chưa có mục tiêu DPS. Vui lòng đợi chủ bot cập nhật.',allowedMentions:{repliedUser:false}});
    return;
  }
  const results=await resultsFor(api,week);
  if((await recordedIds(api)).has(m.id))return;
  const className=await classFromDiscord(m.author.id,m.guild);
  const files=images(m);
  if(files.length!==1) {
    if (!silent) return m.reply({content:'📷 Vui lòng gửi 1 ảnh DPS mỗi tin nhắn để tránh đọc nhầm.',allowedMentions:{repliedUser:false}});
    return;
  }
  const parsed=await extractDps(files[0]);
  if(!parsed.dps) {
    if (!silent) return m.reply({content:'⚠️ '+(parsed.error||'Không nhận diện được số DPS.')+' Chưa ghi vào bảng.',allowedMentions:{repliedUser:false}});
    return;
  }
  const removed=await removedFor(api,week);
  if((removed.get(nameKey(parsed.name))||0)>=(m.createdTimestamp||Date.now())) {
    if(!silent)await m.reply({content:'⚠️ Kết quả của ảnh cũ này đã bị chủ bot loại khỏi BXH. Vui lòng gửi ảnh mới nếu muốn cập nhật.',allowedMentions:{repliedUser:false}});
    return;
  }
  const previous=results.find(r=>r.userId===m.author.id);
  if(!previous||parsed.dps>previous.dps) {
    const value=[week,m.author.id,clean(parsed.name),className||'',parsed.dps,m.id,files[0].url,new Date().toISOString()];
    if(previous)await setRow(api,'DPS_Results',previous.row,value);
    else await append(api,'DPS_Results',value);
    await refreshBoard();
  }
  const needed=className?(group(className)==='melee'?target.melee:target.ranged):null;
  if (silent) return;
  return m.reply({content:'📊 **'+clean(parsed.name)+' — '+fmt(parsed.dps)+' DPS**\n'+
    (needed===null?'➖ Chưa có môn phái để đối chiếu DPS tối thiểu':parsed.dps>=needed?'✅ Đạt mức tối thiểu':'❌ Chưa đạt, thiếu '+fmt(needed-parsed.dps)+' DPS')+
    (previous&&parsed.dps<=previous.dps?'\n🏆 Giữ kỷ lục tuần: '+fmt(previous.dps)+' DPS.':'\n🏆 Đã cập nhật bảng TOP DPS.'),
    allowedMentions:{repliedUser:false}});
}
async function drain() {
  if(processing)return;
  processing=true;
  try {
    while(pendingImages.length) {
      const m=pendingImages.shift();
      try {await processImage(m.message, m.silent);}catch(error){console.error('[DpsRanking]',error.message);}
    }
  } finally {processing=false;}
}
client.on(Events.MessageCreate,m=>{
  if(m.channelId!==SOURCE||!m.guild||!m.author||m.author.bot||m.webhookId||!m.attachments?.size||!images(m).length)return;
  if(pendingImages.length>100)return;
  pendingImages.push({message:m,silent:false});void drain();
});
// Catch up with screenshots already posted this week, rather than waiting
// for everyone to re-upload. Discord fetch limit: 2 pages / 200 latest posts,
// capped at 80 images per startup to control Gemini API cost.
let backfillRunning = false;
async function backfillThisWeek() {
  if (backfillRunning || !client.isReady()) return;
  backfillRunning = true;
  try {
    const api = await ensure();
    if (!await targetFor(api, weekId())) return;
    const channel = await client.channels.fetch(SOURCE);
    if (!channel?.messages?.fetch) return;
    const messages = [];
    let before;
    for (let page = 0; page < 2; page++) {
      const batch = await channel.messages.fetch({limit:100,...(before?{before}:{})});
      if (!batch.size) break;
      for (const m of batch.values()) {
        if (weekId(m.createdTimestamp) !== weekId()) continue;
        if (m.author?.bot || m.webhookId || !m.attachments?.size || images(m).length !== 1) continue;
        messages.push(m);
      }
      before = batch.last()?.id;
      if (batch.size < 100) break;
    }
    // Oldest first; a newer/better score replaces an older one.
    messages.sort((a,b)=>a.createdTimestamp-b.createdTimestamp);
    const knownMessages = await recordedIds(api);
    const candidates = messages.filter(m=>!knownMessages.has(m.id)).slice(-80);
    for (const m of candidates) pendingImages.push({message:m,silent:true});
    if (candidates.length) {
      console.log('[DpsRanking] Đang bổ sung ảnh DPS tuần này:',candidates.length);
      void drain();
    }
  } catch(error) {
    console.error('[DpsRanking] Lỗi lấy ảnh test cọc cũ:',error.message);
  } finally {
    backfillRunning = false;
  }
}
client.on(Events.InteractionCreate,async i=>{
  try {
    if(i.isChatInputCommand()&&i.commandName==='dpsmuctieu')return await setTarget(i);
    if(i.isButton()&&i.customId?.startsWith('dps:min:'))return await minimum(i);
    if(i.isButton()&&i.customId?.startsWith('dps:manage:'))return await manageBoard(i);
    if(i.isButton()&&i.customId?.startsWith('dps:page:'))return await managePage(i);
    if(i.isStringSelectMenu()&&i.customId?.startsWith('dps:select:'))return await selectRemoval(i);
    if(i.isButton()&&i.customId?.startsWith('dps:delete:'))return await confirmRemoval(i);
    if(i.isButton()&&i.customId?.startsWith('dps:cancel:'))return i.update({content:'Đã hủy thao tác.',components:[]});
  } catch(error) {
    console.error('[DpsRanking] Interaction:',error.message);
    const reply='❌ Lỗi DPS. Xem Render Logs [DpsRanking].';
    if(i.deferred||i.replied)await i.editReply(reply).catch(()=>{});
    else await i.reply({content:reply,...EPHEMERAL}).catch(()=>{});
  }
});
// When a member changes the selected class role, correct the already-posted
// weekly board without requiring another DPS image.
let classRefreshTimer = null;
client.on(Events.GuildMemberUpdate,(before,after)=>{
  const oldIds=new Set(before.roles.cache.keys());
  const newIds=new Set(after.roles.cache.keys());
  if(oldIds.size===newIds.size&&[...oldIds].every(id=>newIds.has(id)))return;
  if(classRefreshTimer)clearTimeout(classRefreshTimer);
  classRefreshTimer=setTimeout(()=>{
    classRefreshTimer=null;
    refreshBoard().catch(e=>console.warn('[DpsRanking] Cập nhật role:',e.message));
  },5000);
  classRefreshTimer.unref?.();
});
client.once(Events.ClientReady,()=>{
  refreshBoard().then(()=>backfillThisWeek()).catch(e=>console.warn('[DpsRanking] Board:',e.message));
});
module.exports={DPS_SLASH_COMMANDS};
