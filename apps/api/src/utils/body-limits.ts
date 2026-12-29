import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
  PayloadTooLargeException,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import * as express from 'express';
import type { Observable } from 'rxjs';

const DEFAULT_LIMIT = 1024 * 1024;
/** Policies, questionnaires and imports, for callers that passed the guards. */
const AUTHENTICATED_LIMIT = 10 * DEFAULT_LIMIT;
/** Inline base64 files. The encoded maximum file is 133 MiB, see upload-limits. */
const UPLOAD_LIMIT = 150 * DEFAULT_LIMIT;

const UPLOAD_KEY = 'jsonFileUpload';

/** The route takes files as base64 JSON. It needs a guard: this skips no check. */
export const JsonFileUpload = () => SetMetadata(UPLOAD_KEY, true);

/** For multer routes: one file, at most as large as an inline upload. */
export const multipartLimits = (fileSize: number) => ({
  limits: { fileSize, files: 1, fields: 20, fieldSize: DEFAULT_LIMIT },
});

interface ParsedRequest extends express.Request {
  bodyDeferred?: boolean;
  authType?: string;
  isPlatformAdmin?: boolean;
}

function parse(
  parser: express.RequestHandler,
  req: express.Request,
  res: express.Response,
): Promise<void> {
  return new Promise((resolve, reject) => {
    parser(req, res, (error?: unknown) =>
      error ? reject(error as Error) : resolve(),
    );
  });
}

// Webhooks verify a signature over the exact bytes.
const RAW_BODY_PATHS = [
  '/security-penetration-tests/webhook',
  '/background-checks/webhook',
  '/billing/webhook',
];

/**
 * Parses small bodies up front. A larger JSON body stays unread until the route's
 * guards have passed, see `readDeferredBody`.
 */
export function bodyParserMiddleware(): express.RequestHandler {
  const json = express.json({ limit: DEFAULT_LIMIT });
  const jsonWithRaw = express.json({
    limit: DEFAULT_LIMIT,
    verify: (req, _res, buffer) => {
      (req as express.Request).rawBody = buffer;
    },
  });
  const urlencoded = express.urlencoded({
    limit: DEFAULT_LIMIT,
    extended: true,
  });

  return (req: ParsedRequest, res, next) => {
    const length = Number(req.headers['content-length'] ?? 0);
    // better-auth reads the stream itself and has no limit of its own.
    if (req.path.startsWith('/api/auth')) {
      if (length > DEFAULT_LIMIT) return next(new PayloadTooLargeException());
      if (req.headers['transfer-encoding']) {
        res.status(411).json({ statusCode: 411, message: 'Length Required' });
        return;
      }
      return next();
    }

    const raw = RAW_BODY_PATHS.some((path) => req.path.endsWith(path));
    if (!raw && length > DEFAULT_LIMIT && req.is('json')) {
      req.bodyDeferred = true;
      return next();
    }
    (raw ? jsonWithRaw : json)(req, res, (error?: unknown) => {
      if (error) return next(error);
      urlencoded(req, res, next);
    });
  };
}

const parsers = new Map(
  [AUTHENTICATED_LIMIT, UPLOAD_LIMIT].map((limit) => [
    limit,
    express.json({ limit }),
  ]),
);

/** Reads a large body for a caller the guards have identified. */
export async function readDeferredBody(
  context: ExecutionContext,
  reflector: Reflector,
): Promise<void> {
  const req = context.switchToHttp().getRequest<ParsedRequest>();
  if (!req.bodyDeferred) return;
  if (!req.authType && !req.isPlatformAdmin) {
    throw new PayloadTooLargeException();
  }

  const isUpload = reflector.getAllAndOverride<boolean>(UPLOAD_KEY, [
    context.getHandler(),
    context.getClass(),
  ]);
  const parser = parsers.get(isUpload ? UPLOAD_LIMIT : AUTHENTICATED_LIMIT)!;
  req.bodyDeferred = false;
  try {
    await parse(parser, req, context.switchToHttp().getResponse());
  } catch (error) {
    if ((error as { status?: number }).status === 413) {
      throw new PayloadTooLargeException();
    }
    throw error;
  }
}

/** Runs after the guards and has to come before anything that reads the body. */
@Injectable()
export class DeferredBodyInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    await readDeferredBody(context, this.reflector);
    return next.handle();
  }
}
