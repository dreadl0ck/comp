import { ConflictException, NotFoundException } from '@nestjs/common';

// Mock the DB layer before importing the service. We also provide a stand-in
// Prisma.PrismaClientKnownRequestError so the service's `instanceof` checks and
// error-code branches can be exercised without a real database.
jest.mock('@db', () => {
  class PrismaClientKnownRequestError extends Error {
    code: string;
    constructor(message: string, { code }: { code: string }) {
      super(message);
      this.code = code;
      this.name = 'PrismaClientKnownRequestError';
    }
  }

  return {
    db: {
      $transaction: jest.fn(),
      evidenceAutomationVersion: { create: jest.fn(), findMany: jest.fn() },
      evidenceAutomationRun: { findMany: jest.fn() },
      evidenceAutomation: {
        findFirst: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
    },
    Prisma: { PrismaClientKnownRequestError },
  };
});

import { db, Prisma } from '@db';
import { AutomationsService } from './automations.service';

const prismaError = (code: string) =>
  new Prisma.PrismaClientKnownRequestError(code, {
    code,
    clientVersion: '5.0.0',
  });

const ref = {
  organizationId: 'org_1',
  taskId: 'tsk_1',
  automationId: 'aut_1',
};

describe('AutomationsService.createVersion — error mapping', () => {
  let service: AutomationsService;
  const input = { version: 1, scriptKey: 'org_1/tsk_1/aut_1.v1.js' };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new AutomationsService();
    (db.evidenceAutomation.findFirst as jest.Mock).mockResolvedValue({
      id: 'aut_1',
    });
  });

  it('records the version and returns it on success', async () => {
    const created = { id: 'eav_1', version: 1, scriptKey: input.scriptKey };
    (db.$transaction as jest.Mock).mockResolvedValue([
      created,
      { id: 'aut_1' },
    ]);

    const result = await service.createVersion(ref, input);

    expect(result).toEqual({ success: true, version: created });
  });

  it('maps a duplicate version (P2002) to a 409 ConflictException', async () => {
    (db.$transaction as jest.Mock).mockRejectedValue(prismaError('P2002'));

    await expect(service.createVersion(ref, input)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('maps a missing automation (P2003 FK violation) to a 404 NotFoundException', async () => {
    (db.$transaction as jest.Mock).mockRejectedValue(prismaError('P2003'));

    await expect(service.createVersion(ref, input)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('maps a missing automation (P2025 record not found) to a 404 NotFoundException', async () => {
    (db.$transaction as jest.Mock).mockRejectedValue(prismaError('P2025'));

    await expect(service.createVersion(ref, input)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('rethrows unexpected errors untouched (no masking real 500s)', async () => {
    const boom = new Error('db exploded');
    (db.$transaction as jest.Mock).mockRejectedValue(boom);

    await expect(service.createVersion(ref, input)).rejects.toBe(boom);
  });
});

describe('AutomationsService — automation of another task or organization', () => {
  const service = new AutomationsService();
  const scoped = {
    id: 'aut_1',
    taskId: 'tsk_1',
    task: { organizationId: 'org_1' },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    (db.evidenceAutomation.findFirst as jest.Mock).mockResolvedValue(null);
  });

  it.each([
    ['read', () => service.findById(ref)],
    ['updated', () => service.update(ref, { isEnabled: true })],
    ['deleted', () => service.delete(ref)],
    [
      'published',
      () => service.createVersion(ref, { version: 1, scriptKey: 'k' }),
    ],
  ])('is not %s', async (_what, call) => {
    await expect(call()).rejects.toBeInstanceOf(NotFoundException);

    expect(db.evidenceAutomation.findFirst).toHaveBeenCalledWith({
      where: scoped,
    });
    expect(db.evidenceAutomation.update).not.toHaveBeenCalled();
    expect(db.evidenceAutomation.delete).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('lists no runs or versions', async () => {
    await service.findRunsByAutomationId(ref);
    await service.listVersions(ref);

    for (const query of [
      db.evidenceAutomationRun.findMany,
      db.evidenceAutomationVersion.findMany,
    ]) {
      expect(query).toHaveBeenCalledWith(
        expect.objectContaining({ where: { evidenceAutomation: scoped } }),
      );
    }
  });
});
