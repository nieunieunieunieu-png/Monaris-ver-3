'use strict';

const { Events, SlashCommandBuilder, EmbedBuilder, MessageFlags } = require('discord.js');
const client = require('../client');
const { google } = require('../googleSheets/googleClient');
const { getGoogleAuthClient } = require('../googleSheets/auth');

const CHANNEL_ID = '1577614428604735568';
const OWNER_ID = '1398428399357268068';
const SHEET_ID = process.env.NOITU_SPREADSHEET_ID ||
  process.env.PHOBAN12_SPREADSHEET_ID ||
  '1gEIRbebFXvVrQ3zOHueHyzXDXySTBTO6B1MuGjcv_O8';
const TAB = 'NoiTu_State';
const END_AFTER_MS = 10 * 60 * 1000;
const VOTE_AFTER_MS = 3 * 60 * 1000;
const ACCEPT = '✅', REJECT = '❌';

const NOITU_SLASH_COMMANDS = [
  new SlashCommandBuilder().setName('reset-noitu')
    .setDescription('Chủ bot làm mới chuỗi nối từ tại kênh trò chơi').toJSON(),
  new SlashCommandBuilder().setName('ketthuc-noitu')
    .setDescription('Kết thúc chuỗi nối từ hiện tại khi không thể nối tiếp').toJSON()
];

function emptyState() {
  return { status:'active', last:'', lastUser:'', used:[], count:0,
    lastAcceptedAt:Date.now(), pending:null };
}
let state = emptyState(), loaded = false, loading = null, serial = Promise.resolve();

function enqueue(fn) {
  const next=serial.catch(()=>{}).then(fn);
  serial=next.catch(err=>console.error('[NoiTu]',err.message));
  return next;
}
function normalize(str) {
  return String(str||'').normalize('NFC').trim()
    .replace(/\s+/g,' ').toLocaleLowerCase('vi-VN');
}
function tokens(str) { return normalize(str).split(' ').filter(Boolean); }
function validPhrase(raw) {
  const phrase=normalize(raw);
  if(phrase.length>100 || phrase.length<3 || /[\n\r]/.test(raw))return null;
  if(!/^[\p{L}\p{M}\s-]+$/u.test(phrase))return null;
  const words=tokens(phrase);
  if(words.length<2 || words.length>5)return null;
  return phrase;
}
const lastWord=phrase=>tokens(phrase).at(-1)||'';
const firstWord=phrase=>tokens(phrase)[0]||'';

async function sheets() {
  const auth=await getGoogleAuthClient();
  if(!auth)throw new Error('Thiếu Google Sheets credentials');
  return google.sheets({version:'v4',auth});
}
async function initialize() {
  const api=await sheets();
  const meta=await api.spreadsheets.get({
    spreadsheetId:SHEET_ID,fields:'sheets.properties.title'
  });
  const has=(meta.data.sheets||[]).some(s=>s.properties.title===TAB);
  if(!has) {
    await api.spreadsheets.batchUpdate({spreadsheetId:SHEET_ID,
      requestBody:{requests:[{addSheet:{properties:{title:TAB}}}]}});
    await api.spreadsheets.values.update({
      spreadsheetId:SHEET_ID,range:"'"+TAB+"'!A1:B2",
      valueInputOption:'RAW',
      requestBody:{values:[['ChannelId','StateJSON'],[CHANNEL_ID,JSON.stringify(emptyState())]]}
    });
  }
  const r=await api.spreadsheets.values.get({
    spreadsheetId:SHEET_ID,range:"'"+TAB+"'!A2:B2"
  });
  const row=r.data.values?.[0];
  if(row?.[0]===CHANNEL_ID && row[1]) {
    const data=JSON.parse(row[1]);
    if(data && ['active','ended'].includes(data.status) &&
       Array.isArray(data.used)) {
      state={...emptyState(),...data};
    }
  }
  loaded=true;
}
async function ready() {
  if(loaded)return;
  if(!loading)loading=initialize().catch(err=>{loading=null;throw err;});
  return loading;
}
async function save() {
  const api=await sheets();
  await api.spreadsheets.values.update({
    spreadsheetId:SHEET_ID,range:"'"+TAB+"'!A2:B2",
    valueInputOption:'RAW',
    requestBody:{values:[[CHANNEL_ID,JSON.stringify(state)]]}
  });
}
async function channel() {
  const c=await client.channels.fetch(CHANNEL_ID);
  if(!c?.send)throw new Error('Không thấy kênh nối từ');
  return c;
}
async function announce(text) {
  const c=await channel();
  await c.send({content:text,allowedMentions:{parse:[]}});
}
async function end(reason) {
  if(state.status==='ended')return;
  state.status='ended';
  state.pending=null;
  await save();
  await announce('🏁 **KẾT THÚC CHUỖI NỐI TỪ**\n' +
    reason+'\n📊 Tổng số từ đã nối hợp lệ: **'+state.count+'**.\n' +
    'Chủ bot dùng /reset-noitu để bắt đầu chuỗi mới.');
}
async function expire(now=Date.now()) {
  if(state.status!=='active')return;
  if(state.pending && now-state.pending.at>=VOTE_AFTER_MS) {
    const name=state.pending.phrase;
    state.pending=null;
    await save();
    await announce('⌛ Chưa có ai xác nhận **'+name+'** trong 3 phút, lượt này bị hủy.');
  }
  if(state.count>0 && !state.pending && now-state.lastAcceptedAt>=END_AFTER_MS) {
    await end('Không có từ nối tiếp trong **10 phút**.');
  }
}
async function receive(message) {
  if(message.channelId!==CHANNEL_ID || message.author.bot || message.webhookId ||
      !message.guild || !message.content?.trim())return;
  await enqueue(async()=>{
    await ready();
    await expire();
    if(state.status!=='active') {
      await message.react(REJECT).catch(()=>{});
      return;
    }
    if(state.pending) {
      await message.reply({content:'⏳ Đang chờ mọi người xác nhận từ **'+state.pending.phrase+
        '** bằng ✅ hoặc ❌ trước khi nối tiếp.',allowedMentions:{repliedUser:false}});
      return;
    }
    const phrase=validPhrase(message.content);
    if(!phrase) {
      await message.react(REJECT).catch(()=>{});
      return message.reply({content:'❌ Hãy gửi cụm từ tiếng Việt gồm **2–5 tiếng**, ví dụ **hoa hồng**.',allowedMentions:{repliedUser:false}});
    }
    if(state.used.includes(phrase)) {
      await message.react(REJECT).catch(()=>{});
      return message.reply({content:'❌ Từ **'+phrase+'** đã được dùng trong chuỗi này.',allowedMentions:{repliedUser:false}});
    }
    if(state.last && firstWord(phrase)!==lastWord(state.last)) {
      await message.react(REJECT).catch(()=>{});
      return message.reply({content:'❌ Cần bắt đầu bằng **'+lastWord(state.last)+'** (từ cuối của **'+state.last+'**).',allowedMentions:{repliedUser:false}});
    }
    if(state.lastUser && state.lastUser===message.author.id) {
      await message.react(REJECT).catch(()=>{});
      return message.reply({content:'❌ Không được tự nối 2 lượt liên tiếp. Để người khác nối nhé!',allowedMentions:{repliedUser:false}});
    }
    state.pending={id:message.id,phrase,userId:message.author.id,at:Date.now()};
    await save();
    await message.react(ACCEPT);
    await message.react(REJECT);
    await message.reply({content:'🗳️ **'+phrase+'** — Người khác hãy react ✅ nếu hợp lệ hoặc ❌ nếu không hợp lệ. Người gửi không được tự duyệt. (3 phút)',allowedMentions:{repliedUser:false}});
  });
}
async function react(reaction,user) {
  if(user.bot || ![ACCEPT,REJECT].includes(reaction.emoji.name))return;
  if(reaction.message.channelId!==CHANNEL_ID)return;
  await enqueue(async()=>{
    await ready();
    if(!state.pending || reaction.message.id!==state.pending.id || state.status!=='active')return;
    if(user.id===state.pending.userId) {
      await reaction.users.remove(user.id).catch(()=>{});
      return;
    }
    await expire();
    if(!state.pending || reaction.message.id!==state.pending.id)return;
    const pending=state.pending;
    state.pending=null;
    if(reaction.emoji.name===ACCEPT) {
      state.used.push(pending.phrase);
      state.last=pending.phrase;
      state.lastUser=pending.userId;
      state.count+=1;
      state.lastAcceptedAt=Date.now();
      await save();
      await announce('✅ **HỢP LỆ:** '+pending.phrase+' — từ cần nối tiếp: **'+lastWord(pending.phrase)+'**.\n' +
        '🔗 Chuỗi hiện có **'+state.count+'** từ.');
    } else {
      await save();
      await announce('❌ **KHÔNG HỢP LỆ:** '+pending.phrase+'. Người khác có thể gửi từ mới.');
    }
  });
}
async function resetCommand(i) {
  if(i.user.id!==OWNER_ID)return i.reply({
    content:'⛔ Chỉ chủ bot được reset chuỗi.',
    flags:MessageFlags.Ephemeral
  });
  await i.deferReply({flags:MessageFlags.Ephemeral});
  await enqueue(async()=>{
    await ready();
    state=emptyState();
    await save();
    await announce('🔄 **ĐÃ RESET NỐI TỪ**\nChuỗi mới bắt đầu! Hãy gửi cụm từ đầu tiên gồm 2–5 tiếng.');
  });
  await i.editReply('✅ Đã reset chuỗi tại <#'+CHANNEL_ID+'>.');
}
async function endCommand(i) {
  if(i.channelId!==CHANNEL_ID)return i.reply({
    content:'Hãy dùng lệnh này tại <#'+CHANNEL_ID+'>.',
    flags:MessageFlags.Ephemeral
  });
  await i.deferReply({flags:MessageFlags.Ephemeral});
  const result=await enqueue(async()=>{
    await ready();
    if(state.status==='ended')return 'Chuỗi đã kết thúc.';
    if(state.count===0)return 'Chưa có từ nào được duyệt.';
    await end('Người chơi đã xác nhận không nối tiếp được.');
    return '✅ Đã kết thúc chuỗi.';
  });
  await i.editReply(result);
}
client.on(Events.MessageCreate,m=>{receive(m).catch(e=>console.error('[NoiTu] Tin nhắn:',e.message));});
client.on(Events.MessageReactionAdd,(r,u)=>{react(r,u).catch(e=>console.error('[NoiTu] Reaction:',e.message));});
client.on(Events.InteractionCreate,async i=>{
  if(!i.isChatInputCommand() || !['reset-noitu','ketthuc-noitu'].includes(i.commandName))return;
  try {
    if(i.commandName==='reset-noitu')await resetCommand(i);
    else await endCommand(i);
  } catch(e) {
    console.error('[NoiTu] Lệnh:',e.message);
    if(i.deferred||i.replied)await i.editReply('❌ Không cập nhật được chuỗi: '+e.message).catch(()=>{});
    else await i.reply({content:'❌ Không cập nhật được chuỗi.',flags:MessageFlags.Ephemeral}).catch(()=>{});
  }
});
client.once(Events.ClientReady,()=>{
  ready().then(()=>enqueue(()=>expire())).catch(e=>console.error('[NoiTu] Khởi tạo:',e.message));
  const timer=setInterval(()=>enqueue(async()=>{await ready();await expire();})
    .catch(e=>console.warn('[NoiTu] Hẹn giờ:',e.message)),30000);
  timer.unref?.();
});
module.exports={NOITU_SLASH_COMMANDS,normalize,validPhrase};
