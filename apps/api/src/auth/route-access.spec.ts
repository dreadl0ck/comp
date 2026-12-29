import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

/**
 * Reads every controller and sorts its routes by who may call them. A new route
 * without a permission has to be added to one of the two lists on purpose.
 */
const SRC = path.join(__dirname, '..');
const HTTP = ['Get', 'Post', 'Put', 'Patch', 'Delete', 'Head', 'All'];
const OPERATOR_GUARDS = ['PlatformAdminGuard', 'InternalTokenGuard'];

const decorators = (node: ts.Node) =>
  (ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : []).flatMap(
    ({ expression }) =>
      ts.isCallExpression(expression)
        ? [
            {
              name: expression.expression.getText(),
              args: expression.arguments.map((argument) => argument.getText()),
            },
          ]
        : [],
  );

type Access = 'public' | 'signed-in' | 'permission' | 'operator';

function classify(file: string): { route: string; access: Access }[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(path.join(SRC, file), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const routes: { route: string; access: Access }[] = [];
  source.forEachChild((node) => {
    if (!ts.isClassDeclaration(node)) return;
    const onClass = decorators(node);
    if (!onClass.some(({ name }) => name === 'Controller')) return;

    for (const member of node.members) {
      const onMethod = decorators(member);
      if (!onMethod.some(({ name }) => HTTP.includes(name))) continue;
      const all = [...onClass, ...onMethod];
      const guards = all
        .filter(({ name }) => name === 'UseGuards')
        .flatMap(({ args }) => args);

      let access: Access = 'signed-in';
      if (guards.some((guard) => OPERATOR_GUARDS.includes(guard))) {
        access = 'operator';
      } else if (
        !guards.includes('HybridAuthGuard') ||
        all.some(({ name }) => name === 'Public')
      ) {
        access = 'public';
      } else if (all.some(({ name }) => /^RequirePermissions?$/.test(name))) {
        access = 'permission';
      }
      routes.push({
        route: `${node.name?.text}.${member.name?.getText()}`,
        access,
      });
    }
  });
  return routes;
}

const routes = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.controller.ts'))
  .flatMap(classify);
const withAccess = (access: Access) =>
  routes
    .filter((route) => route.access === access)
    .map(({ route }) => route)
    .sort();

describe('route access', () => {
  it('finds the controllers', () => {
    expect(routes.length).toBeGreaterThan(600);
  });

  it('keeps the list of routes without a login', () => {
    expect(withAccess('public')).toEqual(PUBLIC_ROUTES);
  });

  it('keeps the list of routes for any signed-in caller', () => {
    expect(withAccess('signed-in')).toEqual(SIGNED_IN_ROUTES);
  });
});

const PUBLIC_ROUTES = [
  'AppController.redirectToSwagger',
  'BackgroundChecksController.handleWebhook',
  'BillingController.webhook',
  'DeviceAgentController.exchangeCode',
  'DeviceAgentController.getUpdateFile',
  'DeviceAgentController.headUpdateFile',
  'HealthController.getHealth',
  'McpDownloadController.download',
  'OAuthController.oauthCallback',
  'QuestionnaireController.parseQuestionnaireUploadByToken',
  'SecurityPenetrationTestsController.handleWebhook',
  'TrustAccessController.createAccessRequest',
  'TrustAccessController.downloadAllPolicies',
  'TrustAccessController.downloadAllPoliciesAsZip',
  'TrustAccessController.downloadAllTrustDocuments',
  'TrustAccessController.downloadPolicy',
  'TrustAccessController.getComplianceResourceUrlByAccessToken',
  'TrustAccessController.getComplianceResourcesByAccessToken',
  'TrustAccessController.getCustomComplianceResourceUrlByAccessToken',
  'TrustAccessController.getFaqs',
  'TrustAccessController.getGrantByAccessToken',
  'TrustAccessController.getNda',
  'TrustAccessController.getPoliciesByAccessToken',
  'TrustAccessController.getPublicCustomFrameworks',
  'TrustAccessController.getPublicCustomLinks',
  'TrustAccessController.getPublicFavicon',
  'TrustAccessController.getPublicOverview',
  'TrustAccessController.getPublicSecurityQuestionnaire',
  'TrustAccessController.getPublicVendors',
  'TrustAccessController.getTrustDocumentUrlByAccessToken',
  'TrustAccessController.getTrustDocumentsByAccessToken',
  'TrustAccessController.previewNdaByToken',
  'TrustAccessController.reclaimAccess',
  'TrustAccessController.signNda',
  'UnsubscribeController.unsubscribe',
  'WebhookController.handleWebhook',
];

const SIGNED_IN_ROUTES = [
  'AuthController.getMe',
  'DeviceAgentController.checkIn',
  'DeviceAgentController.generateAuthCode',
  'DeviceAgentController.getDeviceStatus',
  'DeviceAgentController.getMyOrganizations',
  'DeviceAgentController.registerDevice',
  'EvidenceFormsController.deleteSubmission',
  'FindingTemplateController.getAllFindingTemplates',
  'FindingTemplateController.getFindingTemplateById',
  'FrameworksController.findAvailable',
  'OrganizationController.getPrimaryColor',
  'PeopleController.getEmailPreferences',
  'PeopleController.updateEmailPreferences',
  'SourceController.download',
  'SourceController.metadata',
  'SourceController.page',
  'UploadsController.createUploadUrl',
];
