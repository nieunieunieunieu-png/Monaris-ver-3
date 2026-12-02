'use strict';

// Extract one evidenced DPS figure from a single Discord image with Gemini vision.
// Fail closed: screenshots with multiple candidates or unreadable digits are not ranked.
const { GEMINI_API_KEY, GEMINI_MODELS } = require('../config');
const MAX_BYTES = 8 * 1024 * 1024;

async function extractDps(attachment) {
  if (!GEMINI_API_KEY) return { error: 'Chưa cấu hình GEMINI_API_KEY trên Render.' };
  const type = String(attachment.contentType || '').split(';')[0].toLowerCase();
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(type)) {
    return { error: 'Chỉ hỗ trợ ảnh PNG, JPG, WEBP.' };
  }
  if (Number(attachment.size) > MAX_BYTES) return { error: 'Ảnh quá 8 MB.' };
  const url = new URL(attachment.url);
  if (url.protocol !== 'https:' || !['cdn.discordapp.com','media.discordapp.net'].includes(url.hostname)) {
    return { error: 'Nguồn ảnh không hợp lệ.' };
  }
  const imageResponse = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: 'error' });
  if (!imageResponse.ok) throw new Error('Không tải được ảnh gốc.');
  if (Number(imageResponse.headers.get('content-length') || 0) > MAX_BYTES) {
    return { error: 'Ảnh quá 8 MB.' };
  }
  const bytes = Buffer.from(await imageResponse.arrayBuffer());
  if (bytes.length > MAX_BYTES) return { error: 'Ảnh quá 8 MB.' };
  const prompt = [
    'Đây là ảnh chụp màn hình test DPS cọc của game.',
    'Đọc CHÍNH XÁC chỉ số DPS (sát thương mỗi giây), không lấy tổng sát thương, lực chiến, điểm kỹ năng, thời gian hoặc HP.',
    'Nếu có nhiều người hoặc nhiều chỉ số DPS nhưng không rõ đâu là DPS của người gửi, trả về null.',
    'Nhận biết đơn vị K=1000, M/triệu=1000000, vạn=10000. Chỉ dùng đơn vị khi ghi rõ ở cạnh số.',
    'Nếu ảnh mờ, thiếu chữ DPS, số bị cắt, không chắc chắn -> dps:null, confident:false.',
    'Trả về duy nhất JSON {"dps":number|null,"confident":boolean,"label":string,"reason":string}.',
    'dps là số DPS tuyệt đối, nguyên dương, không phải phần trăm. Không được bịa số.'
  ].join(' ');
  const models = (GEMINI_MODELS || []).slice(0, 3);
  for (const model of models) {
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
          signal: AbortSignal.timeout(45000),
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [
              { text: prompt },
              { inlineData: { mimeType: type, data: bytes.toString('base64') } }
            ] }],
            generationConfig: { temperature: 0, responseMimeType: 'application/json' }
          })
        }
      );
      if (!response.ok) {
        if ([429, 404, 503].includes(response.status)) continue;
        return { error: 'Gemini không đọc được ảnh (HTTP ' + response.status + ').' };
      }
      const data = await response.json();
      const raw = data.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
      const result = JSON.parse(raw.replace(/^```json\s*|\s*```$/g, '').trim());
      const number = Number(result.dps);
      if (result.confident !== true || !Number.isSafeInteger(number) ||
          number <= 0 || number >= 100000000000000) {
        return { error: 'Không nhận diện chắc chắn số DPS. Hãy gửi ảnh rõ phần chỉ số DPS.' };
      }
      return { dps: number, label: String(result.label || '').slice(0, 100) };
    } catch (error) {
      console.warn('[DpsVision] Không đọc được ảnh:', error.message);
    }
  }
  return { error: 'Không thể đọc ảnh lúc này. Hãy gửi lại ảnh rõ hơn.' };
}

module.exports = { extractDps };
