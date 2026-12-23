import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import type { Response } from 'express';
import { HybridAuthGuard } from '../auth/hybrid-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import type { AuthContext } from '../auth/types';
import { SOAController } from './soa.controller';
import { SOAService } from './soa.service';
import { syncOrganizationEmbeddings } from '@/vector-store/lib';

jest.mock('../auth/auth.server', () => ({
  auth: { api: { getSession: jest.fn() } },
}));
jest.mock('../auth/hybrid-auth.guard', () => ({
  HybridAuthGuard: class MockHybridAuthGuard {},
}));
jest.mock('../auth/permission.guard', () => ({
  PermissionGuard: class MockPermissionGuard {},
}));
jest.mock('./soa.service', () => ({
  SOAService: class MockSOAService {},
}));

jest.mock('@trycompai/auth', () => ({
  statement: {},
  BUILT_IN_ROLE_PERMISSIONS: {},
}));

jest.mock('@/vector-store/lib', () => ({
  syncOrganizationEmbeddings: jest.fn(),
}));

describe('SOAController', () => {
  let controller: SOAController;
  let soaService: jest.Mocked<SOAService>;

  const mockSOAService = {
    saveAnswer: jest.fn(),
    getDocument: jest.fn(),
    checkIfFullyRemote: jest.fn(),
    batchSearchSOAQuestions: jest.fn(),
    processSOAQuestionWithContent: jest.fn(),
    saveAnswersToDatabase: jest.fn(),
    countAnsweredAnswers: jest.fn(),
    updateDocumentAfterAutoFill: jest.fn(),
    createDocument: jest.fn(),
    ensureSetup: jest.fn(),
    getSetup: jest.fn(),
    approveDocument: jest.fn(),
    declineDocument: jest.fn(),
    submitForApproval: jest.fn(),
    exportDocument: jest.fn(),
  };

  const mockGuard = { canActivate: jest.fn().mockReturnValue(true) };

  const mockAuthContext: AuthContext = {
    organizationId: 'org_123',
    authType: 'session',
    isApiKey: false,
    isPlatformAdmin: false,
    userId: 'usr_123',
    userEmail: 'test@example.com',
    userRoles: ['admin'],
  };

  const noUserAuthContext: AuthContext = {
    ...mockAuthContext,
    userId: undefined,
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [SOAController],
      providers: [{ provide: SOAService, useValue: mockSOAService }],
    })
      .overrideGuard(HybridAuthGuard)
      .useValue(mockGuard)
      .overrideGuard(PermissionGuard)
      .useValue(mockGuard)
      .compile();

    controller = module.get<SOAController>(SOAController);
    soaService = module.get(SOAService);

    jest.clearAllMocks();
  });

  describe('saveAnswer', () => {
    const dto = {
      documentId: 'doc_1',
      questionId: 'q_1',
      organizationId: 'org_123',
      isApplicable: true,
      justification: 'Applicable because...',
    };

    it('should call soaService.saveAnswer with dto and userId', async () => {
      mockSOAService.saveAnswer.mockResolvedValue({ success: true });

      const result = await controller.saveAnswer(
        dto as never,
        'org_123',
        mockAuthContext,
      );

      expect(soaService.saveAnswer).toHaveBeenCalledWith(dto, 'usr_123');
      expect(result).toEqual({ success: true });
    });

    it('should throw BadRequestException when userId is missing', async () => {
      await expect(
        controller.saveAnswer(dto as never, 'org_123', noUserAuthContext),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('createDocument', () => {
    const dto = {
      organizationId: 'org_123',
      auditId: 'aud_1',
    };

    it('should call soaService.createDocument with dto', async () => {
      const created = { id: 'doc_1', ...dto };
      mockSOAService.createDocument.mockResolvedValue(created);

      const result = await controller.createDocument(dto as never, 'org_123');

      expect(soaService.createDocument).toHaveBeenCalledWith(dto);
      expect(result).toEqual(created);
    });
  });

  describe('ensureSetup', () => {
    const dto = {
      organizationId: 'org_123',
      auditId: 'aud_1',
    };

    it('should call soaService.ensureSetup with dto', async () => {
      const setupResult = { document: { id: 'doc_1' } };
      mockSOAService.ensureSetup.mockResolvedValue(setupResult);

      const result = await controller.ensureSetup(dto as never, 'org_123');

      expect(soaService.ensureSetup).toHaveBeenCalledWith(dto);
      expect(result).toEqual(setupResult);
    });
  });

  describe('getSetup', () => {
    const dto = {
      organizationId: 'org_123',
      frameworkId: 'fw_1',
    };

    it('should call soaService.getSetup with dto', async () => {
      const setupResult = {
        success: true,
        configuration: { id: 'cfg_1' },
        document: { id: 'doc_1' },
      };
      mockSOAService.getSetup.mockResolvedValue(setupResult);

      const result = await controller.getSetup(dto as never, 'org_123');

      expect(soaService.getSetup).toHaveBeenCalledWith(dto);
      expect(result).toEqual(setupResult);
    });
  });

  describe('approveDocument', () => {
    const dto = {
      documentId: 'doc_1',
      organizationId: 'org_123',
    };

    it('should call soaService.approveDocument with dto and userId', async () => {
      const approved = { success: true };
      mockSOAService.approveDocument.mockResolvedValue(approved);

      const result = await controller.approveDocument(
        dto as never,
        'org_123',
        mockAuthContext,
      );

      expect(soaService.approveDocument).toHaveBeenCalledWith(dto, 'usr_123');
      expect(result).toEqual(approved);
    });

    it('should throw BadRequestException when userId is missing', async () => {
      await expect(
        controller.approveDocument(dto as never, 'org_123', noUserAuthContext),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('declineDocument', () => {
    const dto = {
      documentId: 'doc_1',
      organizationId: 'org_123',
      reason: 'Needs more detail',
    };

    it('should call soaService.declineDocument with dto and userId', async () => {
      const declined = { success: true };
      mockSOAService.declineDocument.mockResolvedValue(declined);

      const result = await controller.declineDocument(
        dto as never,
        'org_123',
        mockAuthContext,
      );

      expect(soaService.declineDocument).toHaveBeenCalledWith(dto, 'usr_123');
      expect(result).toEqual(declined);
    });

    it('should throw BadRequestException when userId is missing', async () => {
      await expect(
        controller.declineDocument(dto as never, 'org_123', noUserAuthContext),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('submitForApproval', () => {
    const dto = {
      documentId: 'doc_1',
      organizationId: 'org_123',
    };

    it('should call soaService.submitForApproval with dto', async () => {
      const submitted = { success: true };
      mockSOAService.submitForApproval.mockResolvedValue(submitted);

      const result = await controller.submitForApproval(
        dto as never,
        'org_123',
      );

      expect(soaService.submitForApproval).toHaveBeenCalledWith(dto);
      expect(result).toEqual(submitted);
    });
  });

  describe('exportDocument', () => {
    const dto = {
      documentId: 'doc_1',
      format: 'pdf',
    };

    it('should call soaService.exportDocument, set headers, and send file buffer', async () => {
      const fileBuffer = Buffer.from('pdf-data');
      mockSOAService.exportDocument.mockResolvedValue({
        fileBuffer,
        mimeType: 'application/pdf',
        filename: 'soa-export.pdf',
      });
      const res = {
        setHeader: jest.fn(),
        send: jest.fn(),
      } as unknown as Response;

      await controller.exportDocument(dto as never, res, 'org_123');

      expect(soaService.exportDocument).toHaveBeenCalledWith({
        ...dto,
        organizationId: 'org_123',
      });
      expect(res.setHeader).toHaveBeenCalledWith(
        'Content-Type',
        'application/pdf',
      );
      expect(res.setHeader).toHaveBeenCalledWith(
        'Content-Disposition',
        'attachment; filename="soa-export.pdf"',
      );
      expect(res.send).toHaveBeenCalledWith(fileBuffer);
    });
  });

  describe('organization scope', () => {
    const body = () => ({ organizationId: 'org_other', documentId: 'doc_1' });
    const scoped = expect.objectContaining({ organizationId: 'org_123' });

    const handlers: Array<
      [keyof typeof mockSOAService, (dto: never) => Promise<unknown>]
    > = [
      [
        'saveAnswer',
        (dto) => controller.saveAnswer(dto, 'org_123', mockAuthContext),
      ],
      ['createDocument', (dto) => controller.createDocument(dto, 'org_123')],
      ['ensureSetup', (dto) => controller.ensureSetup(dto, 'org_123')],
      ['getSetup', (dto) => controller.getSetup(dto, 'org_123')],
      [
        'approveDocument',
        (dto) => controller.approveDocument(dto, 'org_123', mockAuthContext),
      ],
      [
        'declineDocument',
        (dto) => controller.declineDocument(dto, 'org_123', mockAuthContext),
      ],
      [
        'submitForApproval',
        (dto) => controller.submitForApproval(dto, 'org_123'),
      ],
    ];

    it.each(handlers)(
      '%s uses the authenticated organization, not the one in the body',
      async (method, call) => {
        mockSOAService[method].mockResolvedValue({ success: true });

        await call(body() as never);

        expect(mockSOAService[method].mock.calls[0][0]).toEqual(scoped);
      },
    );

    it('exportDocument uses the authenticated organization, not the one in the body', async () => {
      mockSOAService.exportDocument.mockResolvedValue({
        fileBuffer: Buffer.from(''),
        mimeType: 'application/pdf',
        filename: 'soa.pdf',
      });
      const res = { setHeader: jest.fn(), send: jest.fn() };

      await controller.exportDocument(
        body() as never,
        res as unknown as Response,
        'org_123',
      );

      expect(mockSOAService.exportDocument).toHaveBeenCalledWith(scoped);
    });

    it('autoFill uses the authenticated organization, not the one in the body', async () => {
      mockSOAService.getDocument.mockResolvedValue(null);
      const res = {
        setHeader: jest.fn(),
        flushHeaders: jest.fn(),
        write: jest.fn(),
        on: jest.fn(),
        end: jest.fn(),
      };

      await controller.autoFill(
        body() as never,
        'org_123',
        mockAuthContext,
        res as unknown as Response,
      );

      expect(syncOrganizationEmbeddings).toHaveBeenCalledWith('org_123');
      expect(mockSOAService.getDocument).toHaveBeenCalledWith(
        'doc_1',
        'org_123',
      );
      expect(res.end).toHaveBeenCalled();
    });
  });
});
