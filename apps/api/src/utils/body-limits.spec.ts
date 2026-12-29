import {
  Body,
  type CanActivate,
  Controller,
  type ExecutionContext,
  type INestApplication,
  Module,
  Post,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { FileInterceptor } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { gzipSync } from 'node:zlib';
import request from 'supertest';
import {
  bodyParserMiddleware,
  DeferredBodyInterceptor,
  JsonFileUpload,
  multipartLimits,
} from './body-limits';

const seenByGuard: unknown[] = [];

class SignedInGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    seenByGuard.push(req.body);
    if (!req.headers['x-user']) return false;
    req.authType = 'session';
    return true;
  }
}

@Controller()
class TestController {
  @Post('public')
  open(@Body() body: { data?: string }) {
    return { length: body.data?.length };
  }

  @Post('document')
  @UseGuards(SignedInGuard)
  document(@Body() body: { data?: string }) {
    return { length: body.data?.length };
  }

  @Post('upload')
  @UseGuards(SignedInGuard)
  @JsonFileUpload()
  upload(@Body() body: { data?: string }) {
    return { length: body.data?.length };
  }

  @Post('file')
  @UseInterceptors(FileInterceptor('file', multipartLimits(1000)))
  file(@UploadedFile() file: { size: number }) {
    return { length: file.size };
  }

  @Post('billing/webhook')
  webhook(@Req() req: { rawBody?: Buffer }) {
    return { length: req.rawBody?.length };
  }
}

@Module({
  controllers: [TestController],
  providers: [{ provide: APP_INTERCEPTOR, useClass: DeferredBodyInterceptor }],
})
class TestModule {}

const MB = 1024 * 1024;
const payload = (size: number) => ({ data: 'a'.repeat(size) });

describe('body limits', () => {
  let app: INestApplication;
  const post = (path: string, user = false) => {
    // As from Traefik: an early answer must not reset the connection.
    const call = request(app.getHttpServer())
      .post(path)
      .set('connection', 'keep-alive');
    return user ? call.set('x-user', '1') : call;
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [TestModule],
    }).compile();
    app = module.createNestApplication<NestExpressApplication>({
      bodyParser: false,
      logger: false,
    });
    app.use(bodyParserMiddleware());
    app.use('/api/auth', (_req: unknown, res: { end: (s: string) => void }) =>
      res.end('auth'),
    );
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => {
    seenByGuard.length = 0;
  });

  it('parses small bodies before the guards', async () => {
    await post('/public').send(payload(10)).expect(201, { length: 10 });
    await post('/document', true).send(payload(10)).expect(201);
    expect(seenByGuard).toEqual([payload(10)]);
  });

  it('refuses a large body without a caller', async () => {
    await post('/public')
      .send(payload(2 * MB))
      .expect(413);
  });

  it('does not read a large body that the guards refuse', async () => {
    await post('/upload')
      .send(payload(2 * MB))
      .expect(403);
    expect(seenByGuard).toEqual([undefined]);
  });

  it('gives signed-in callers 10 MB, and more for file uploads', async () => {
    const size = 2 * MB;
    await post('/document', true)
      .send(payload(size))
      .expect(201, { length: size });
    await post('/document', true)
      .send(payload(11 * MB))
      .expect(413);
    await post('/upload', true)
      .send(payload(11 * MB))
      .expect(201, { length: 11 * MB });
  });

  it('limits expanded gzip bodies', async () => {
    const call = post('/public')
      .set('content-type', 'application/json')
      .set('content-encoding', 'gzip');
    call.write(gzipSync(JSON.stringify(payload(2 * MB))));
    await call.expect(413);
  });

  it('limits auth requests and those without a length', async () => {
    await post('/api/auth/x').send(payload(10)).expect(200);
    await post('/api/auth/x')
      .send(payload(2 * MB))
      .expect(413);
    const chunked = post('/api/auth/x').set('content-type', 'application/json');
    chunked.write('{}');
    await chunked.expect(411);
  });

  it('limits multipart files', async () => {
    await post('/file').attach('file', Buffer.alloc(1000), 'a').expect(201);
    await post('/file').attach('file', Buffer.alloc(1001), 'a').expect(413);
  });

  it('keeps the exact bytes for webhooks', async () => {
    await post('/billing/webhook')
      .set('content-type', 'application/json')
      .send('{ "a": 1 }')
      .expect(201, { length: 10 });
  });
});
