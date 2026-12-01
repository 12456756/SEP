import { z } from 'zod';
import { IMAGE_INPUT_MAX_BYTES } from './image-input-limits';

const MAX_BASE64_LENGTH = 4 * Math.ceil(IMAGE_INPUT_MAX_BYTES / 3);
const MAX_REMOTE_URL_LENGTH = 4 * 1024 * 1024;

export const ChatCompletionImageUrlSchema = z.string().superRefine((value, ctx) => {
  const invalid = () => ctx.addIssue({ code: z.ZodIssueCode.custom,
    message: '图片 data URL 必须是受支持 MIME 类型的有效 Base64 数据' });
  if (value.startsWith('data:')) {
    const header = /^data:image\/(?:png|jpeg|gif|webp);base64,/i.exec(value);
    if (!header) { invalid(); return; }
    const start = header[0].length;
    const length = value.length - start;
    const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
    if (length > MAX_BASE64_LENGTH || length / 4 * 3 - padding > IMAGE_INPUT_MAX_BYTES) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '单张图片不能超过 16 MiB（原始文件大小）' });
      return;
    }
    if (!length || length % 4 !== 0) { invalid(); return; }
    // Scan once without recursive regular expressions or allocating decoded image bytes.
    for (let i = start; i < value.length - padding; i++) {
      const code = value.charCodeAt(i);
      if (!(code >= 65 && code <= 90 || code >= 97 && code <= 122 || code >= 48 && code <= 57 || code === 43 || code === 47)) {
        invalid(); return;
      }
    }
    return;
  }
  if (value.length > MAX_REMOTE_URL_LENGTH) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: '图片 URL 地址过长' });
    return;
  }
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error();
  } catch {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: '图片 URL 必须使用 HTTP 或 HTTPS' });
  }
});
