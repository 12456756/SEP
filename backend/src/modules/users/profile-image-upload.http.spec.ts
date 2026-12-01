import { ExecutionContext, INestApplication, PayloadTooLargeException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { IMAGE_INPUT_MAX_BYTES } from 'shared';
import { HttpExceptionFilter } from '../../common/filters/http-exception.filter';
import { requestContextMiddleware } from '../../common/middleware/request-context.middleware';
import { UserController } from './user.controller';
import { UserService } from './user.service';
import { AuthService } from '../auth/auth.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { EnterpriseLogoController } from '../enterprise/enterprise-logo.controller';
import { EnterpriseLogoService } from '../enterprise/enterprise-logo.service';

describe('profile image upload HTTP limits', () => {
  let app: INestApplication;
  const users = { uploadAvatar: jest.fn() };
  const logos = { upload: jest.fn() };
  const routes = [
    { path: '/api/users/me/avatar', label: '个人头像', upload: users.uploadAvatar },
    { path: '/api/enterprise/logo', label: '企业 Logo', upload: logos.upload },
  ];

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [UserController, EnterpriseLogoController],
      providers: [
        { provide: UserService, useValue: users },
        { provide: EnterpriseLogoService, useValue: logos },
        { provide: AuthService, useValue: {} },
      ],
    }).overrideGuard(JwtAuthGuard).useValue({ canActivate(context: ExecutionContext) {
      context.switchToHttp().getRequest().user = { id: 'user-test' };
      return true;
    } }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.use(requestContextMiddleware);
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.listen(0, '127.0.0.1');
  });

  beforeEach(() => {
    jest.resetAllMocks();
    users.uploadAvatar.mockResolvedValue({ avatar: '/avatar.png' });
    logos.upload.mockResolvedValue({ logo: '/logo.png' });
  });

  afterAll(async () => app?.close());

  it.each(routes)('accepts the inclusive 16 MiB maximum at $path', async ({ path, upload }) => {
    // Service mocks isolate multipart byte limits from image decoding/storage.
    await request(app.getHttpServer()).post(path)
      .attach('file', Buffer.alloc(IMAGE_INPUT_MAX_BYTES), 'image.png').expect(201);
    expect(upload).toHaveBeenCalledWith('user-test', expect.objectContaining({ size: IMAGE_INPUT_MAX_BYTES }));
  });

  it.each(routes)('returns a specific maximum before service dispatch at $path', async ({ path, label, upload }) => {
    const response = await request(app.getHttpServer()).post(path)
      .attach('file', Buffer.alloc(IMAGE_INPUT_MAX_BYTES + 1), 'large.png').expect(413);
    expect(response.body).toMatchObject({
      statusCode: 413, code: 'FILE_TOO_LARGE', field: 'file', maxBytes: IMAGE_INPUT_MAX_BYTES,
      message: `${label}不能超过 16 MiB（单张原始文件大小）`, requestId: expect.any(String),
    });
    expect(upload).not.toHaveBeenCalled();
  });

  it.each(routes)('preserves unrelated multipart validation at $path', async ({ path, upload }) => {
    const response = await request(app.getHttpServer()).post(path)
      .attach('image', Buffer.from('not-an-image'), 'image.png').expect(400);
    expect(response.body.code).not.toBe('FILE_TOO_LARGE');
    expect(upload).not.toHaveBeenCalled();
  });

  it.each(routes)('preserves downstream errors at $path', async ({ path, upload }) => {
    upload.mockRejectedValue(new PayloadTooLargeException({ code: 'OTHER_LIMIT', message: 'Other resource limit' }));
    const response = await request(app.getHttpServer()).post(path)
      .attach('file', Buffer.from('not-an-image'), 'image.png').expect(413);
    expect(response.body).toMatchObject({ code: 'OTHER_LIMIT', message: 'Other resource limit' });
  });
});
