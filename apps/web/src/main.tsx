/**
 * The Kosh back-office (RFC 0007): the default renderers from `@kosh/ui`, plus the web contributions of the
 * distribution's modules, composed at build time. What a user sees is decided per request by the server.
 */
import './index.css';
import { accountingMessages, registerAccountingWeb } from '@kosh/accounting/web';
import { approvalsMessages, registerApprovalsWeb } from '@kosh/approvals/web';
import { assistantMessages, registerAssistantWeb } from '@kosh/assistant/web';
import { attendanceMessages, registerAttendanceWeb } from '@kosh/attendance/web';
import { automationMessages, registerAutomationWeb } from '@kosh/automation/web';
import { calendar_syncMessages, registerCalendarSyncWeb } from '@kosh/calendar_sync/web';
import { documentsMessages, registerDocumentsWeb } from '@kosh/documents/web';
import { elearningMessages, registerElearningWeb } from '@kosh/elearning/web';
import { eventMessages, registerEventWeb } from '@kosh/event/web';
import { importMessages, registerImportWeb } from '@kosh/import/web';
import { integrationsMessages, registerIntegrationsWeb } from '@kosh/integrations/web';
import { knowledgeMessages, registerKnowledgeWeb } from '@kosh/knowledge/web';
import { l10n_bdMessages, registerL10nBdWeb } from '@kosh/l10n_bd/web';
import { l10n_inMessages, registerL10nInWeb } from '@kosh/l10n_in/web';
import { livechatMessages, registerLivechatWeb } from '@kosh/livechat/web';
import { mailMessages, registerMailWeb } from '@kosh/mail/web';
import { marketingJourneyMessages, registerMarketingJourneyWeb } from '@kosh/marketing_journey/web';
import { messagingMessages, registerMessagingWeb } from '@kosh/messaging/web';
import { notifyMessages, registerNotifyWeb } from '@kosh/notify/web';
import { payrollMessages, registerPayrollWeb } from '@kosh/payroll/web';
import { approvalPanelMessages, registerPermissionsWeb } from '@kosh/permissions/web';
import { portalMessages, registerPortalWeb } from '@kosh/portal/web';
import { posMessages, registerPosWeb } from '@kosh/pos/web';
import { registerRestaurantWeb, restaurantMessages } from '@kosh/pos_restaurant/web';
import { productMessages, registerProductWeb } from '@kosh/product/web';
import { productionFloorMessages, registerProductionFloorWeb } from '@kosh/production_floor/web';
import { projectMessages, registerProjectWeb } from '@kosh/project/web';
import { purchaseStockMessages, registerPurchaseStockWeb } from '@kosh/purchase_stock/web';
import { recruitmentMessages, registerRecruitmentWeb } from '@kosh/recruitment/web';
import { registerReportingWeb, reportingMessages } from '@kosh/reporting/web';
import { registerSettingsWeb, settingsMessages } from '@kosh/settings/web';
import { registerStockWeb, stockMessages } from '@kosh/stock/web';
import { registerStockAccountWeb, stockAccountMessages } from '@kosh/stock_account/web';
import { registerStockBarcodeWeb, stockBarcodeMessages } from '@kosh/stock_barcode/web';
import { registerStudioWeb, studioMessages } from '@kosh/studio/web';
import { createDefaultRegistry, createKoshApi, KoshApp } from '@kosh/ui';
import { registerVoipWeb, voipMessages } from '@kosh/voip/web';
import { registerWebsiteWeb, websiteMessages } from '@kosh/website/web';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

const registry = createDefaultRegistry();
registerPermissionsWeb(registry);
registerApprovalsWeb(registry);
registerReportingWeb(registry);
registerMessagingWeb(registry);
registerSettingsWeb(registry);
registerNotifyWeb(registry);
registerAccountingWeb(registry);
registerMailWeb(registry);
registerAutomationWeb(registry);
registerIntegrationsWeb(registry);
registerStudioWeb(registry);
registerAssistantWeb(registry);
registerImportWeb(registry);
registerPortalWeb(registry);
registerL10nBdWeb(registry);
registerL10nInWeb(registry);
registerProjectWeb(registry);
registerRecruitmentWeb(registry);
registerStockWeb(registry);
registerStockBarcodeWeb(registry);
registerProductionFloorWeb(registry);
registerMarketingJourneyWeb(registry);
registerPurchaseStockWeb(registry);
registerStockAccountWeb(registry);
registerEventWeb(registry);
registerWebsiteWeb(registry);
registerPosWeb(registry);
registerRestaurantWeb(registry);
registerLivechatWeb(registry);
registerCalendarSyncWeb(registry);
registerProductWeb(registry);
registerAttendanceWeb(registry);
registerPayrollWeb(registry);
registerDocumentsWeb(registry);
registerKnowledgeWeb(registry);
registerVoipWeb(registry);
registerElearningWeb(registry);
const messages = {
  accounting: accountingMessages,
  assistant: assistantMessages,
  automation: automationMessages,
  import: importMessages,
  integrations: integrationsMessages,
  l10n_bd: l10n_bdMessages,
  l10n_in: l10n_inMessages,
  mail: mailMessages,
  notify: notifyMessages,
  portal: portalMessages,
  product: productMessages,
  project: projectMessages,
  recruitment: recruitmentMessages,
  stock: stockMessages,
  stock_barcode: stockBarcodeMessages,
  production_floor: productionFloorMessages,
  marketing_journey: marketingJourneyMessages,
  purchase_stock: purchaseStockMessages,
  stock_account: stockAccountMessages,
  event: eventMessages,
  website: websiteMessages,
  pos: posMessages,
  pos_restaurant: restaurantMessages,
  livechat: livechatMessages,
  calendar_sync: calendar_syncMessages,
  attendance: attendanceMessages,
  payroll: payrollMessages,
  documents: documentsMessages,
  knowledge: knowledgeMessages,
  voip: voipMessages,
  elearning: elearningMessages,
  approvalPanel: approvalPanelMessages,
  approvals: approvalsMessages,
  reporting: reportingMessages,
  messaging: messagingMessages,
  settings: settingsMessages,
  studio: studioMessages,
};

const root = document.getElementById('root');
if (root === null) throw new Error('index.html has no #root element.');
createRoot(root).render(
  <StrictMode>
    <KoshApp api={createKoshApi()} registry={registry} messages={messages} />
  </StrictMode>,
);
