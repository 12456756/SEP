import { CallHandler, ExecutionContext, mixin, PayloadTooLargeException } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';

export function ImageUploadInterceptor(maxBytes: number, label: string) {
  const Upload = FileInterceptor('file', {
    storage: memoryStorage(),
    // Busboy rejects files that reach fileSize, so allow the inclusive maximum.
    limits: { fileSize: maxBytes + 1, files: 1, fields: 0, parts: 2 },
  });

  class ImageUpload extends Upload {
    async intercept(context: ExecutionContext, next: CallHandler) {
      try {
        return await super.intercept(context, next);
      } catch (error) {
        // Only translate Multer's local size rejection, before downstream handling.
        if (!(error instanceof PayloadTooLargeException) || error.message !== 'File too large') throw error;
        const message = `${label}不能超过 ${maxBytes / (1024 * 1024)} MiB（单张原始文件大小）`;
        throw new PayloadTooLargeException({
          message, code: 'FILE_TOO_LARGE', field: 'file', maxBytes,
          error: { message, code: 'FILE_TOO_LARGE', source: 'platform', param: 'file', maxBytes },
        });
      }
    }
  }

  return mixin(ImageUpload);
}
