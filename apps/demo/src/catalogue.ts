/** The demo's catalogue: every framework app and business app, with the bridges the planner proposes. */
import { accountAsset } from '@kosh/account_asset';
import { accountBudget } from '@kosh/account_budget';
import { accountCheque } from '@kosh/account_cheque';
import { accountConsolidation } from '@kosh/account_consolidation';
import { accountDeferral } from '@kosh/account_deferral';
import { accounting } from '@kosh/accounting';
import { appointment } from '@kosh/appointment';
import { appointmentCrm } from '@kosh/appointment_crm';
import { approvals } from '@kosh/approvals';
import { approvalsPurchase } from '@kosh/approvals_purchase';
import { attendance } from '@kosh/attendance';
import { automation } from '@kosh/automation';
import { calendarApp } from '@kosh/calendar';
import { calendarSync } from '@kosh/calendar_sync';
import { contacts } from '@kosh/contacts';
import { crm } from '@kosh/crm';
import { documents } from '@kosh/documents';
import { elearning } from '@kosh/elearning';
import { elearningHr } from '@kosh/elearning_hr';
import { event } from '@kosh/event';
import { eventAccount } from '@kosh/event_account';
import { expense } from '@kosh/expense';
import { expenseAccount } from '@kosh/expense_account';
import { fieldService } from '@kosh/field_service';
import { fieldServiceAccount } from '@kosh/field_service_account';
import { fieldServiceStock } from '@kosh/field_service_stock';
import { fleet } from '@kosh/fleet';
import { fleetAccount } from '@kosh/fleet_account';
import { helpdesk } from '@kosh/helpdesk';
import { hr } from '@kosh/hr';
import { hrAccrual } from '@kosh/hr_accrual';
import { hrAppraisal } from '@kosh/hr_appraisal';
import { hrOnboarding } from '@kosh/hr_onboarding';
import { hrReferral } from '@kosh/hr_referral';
import { indent } from '@kosh/indent';
import { indentPurchase } from '@kosh/indent_purchase';
import { interCompany } from '@kosh/inter_company';
import { interCompanyStock } from '@kosh/inter_company_stock';
import { knowledge } from '@kosh/knowledge';
import { l10nBd } from '@kosh/l10n_bd';
import { l10nBdPayroll } from '@kosh/l10n_bd_payroll';
import { l10nBdPos } from '@kosh/l10n_bd_pos';
import { livechat } from '@kosh/livechat';
import { livechatAssistant } from '@kosh/livechat_assistant';
import { livechatCrm } from '@kosh/livechat_crm';
import { livechatHelpdesk } from '@kosh/livechat_helpdesk';
import { loyalty } from '@kosh/loyalty';
import { mail } from '@kosh/mail';
import { maintenance } from '@kosh/maintenance';
import { maintenanceStock } from '@kosh/maintenance_stock';
import { marketing } from '@kosh/marketing';
import { marketingJourney } from '@kosh/marketing_journey';
import { marketingSale } from '@kosh/marketing_sale';
import { marketingSocial } from '@kosh/marketing_social';
import { messaging } from '@kosh/messaging';
import type { KoshModule } from '@kosh/modules-sdk';
import { notify } from '@kosh/notify';
import { payroll } from '@kosh/payroll';
import { payrollAccount } from '@kosh/payroll_account';
import { permissions } from '@kosh/permissions';
import { pos } from '@kosh/pos';
import { posLoyalty } from '@kosh/pos_loyalty';
import { posPayment } from '@kosh/pos_payment';
import { posRestaurant } from '@kosh/pos_restaurant';
import { posSelfOrder } from '@kosh/pos_self_order';
import { posSelfOrderPayment } from '@kosh/pos_self_order_payment';
import { posStock } from '@kosh/pos_stock';
import { product } from '@kosh/product';
import { production } from '@kosh/production';
import { productionAccount } from '@kosh/production_account';
import { productionFloor } from '@kosh/production_floor';
import { productionSubcontract } from '@kosh/production_subcontract';
import { productionSubcontractAccount } from '@kosh/production_subcontract_account';
import { project } from '@kosh/project';
import { projectAccount } from '@kosh/project_account';
import { projectBilling } from '@kosh/project_billing';
import { projectPurchase } from '@kosh/project_purchase';
import { purchase } from '@kosh/purchase';
import { purchaseAccount } from '@kosh/purchase_account';
import { purchaseStock } from '@kosh/purchase_stock';
import { purchaseStockAccount } from '@kosh/purchase_stock_account';
import { quality } from '@kosh/quality';
import { qualityProduction } from '@kosh/quality_production';
import { qualityStock } from '@kosh/quality_stock';
import { realtime } from '@kosh/realtime';
import { recruitment } from '@kosh/recruitment';
import { recruitmentCalendar } from '@kosh/recruitment_calendar';
import { rental } from '@kosh/rental';
import { rentalAccount } from '@kosh/rental_account';
import { rentalStock } from '@kosh/rental_stock';
import { repair } from '@kosh/repair';
import { repairAccount } from '@kosh/repair_account';
import { repairStock } from '@kosh/repair_stock';
import { reporting } from '@kosh/reporting';
import { saleAccount } from '@kosh/sale_account';
import { saleCommission } from '@kosh/sale_commission';
import { saleCommissionPayroll } from '@kosh/sale_commission_payroll';
import { saleCrm } from '@kosh/sale_crm';
import { saleProject } from '@kosh/sale_project';
import { saleStock } from '@kosh/sale_stock';
import { sales } from '@kosh/sales';
import { base } from '@kosh/server';
import { settings } from '@kosh/settings';
import { sign } from '@kosh/sign';
import { stock } from '@kosh/stock';
import { stockAccount } from '@kosh/stock_account';
import { stockBarcode } from '@kosh/stock_barcode';
import { stockDelivery } from '@kosh/stock_delivery';
import { subscription } from '@kosh/subscription';
import { survey } from '@kosh/survey';
import { todo } from '@kosh/todo';
import { tradeFinance } from '@kosh/trade_finance';
import { tradeFinanceAccount } from '@kosh/trade_finance_account';
import { tradeFinancePurchase } from '@kosh/trade_finance_purchase';
import { tradeFinanceSale } from '@kosh/trade_finance_sale';
import { voip } from '@kosh/voip';
import { website } from '@kosh/website';
import { websiteCrm } from '@kosh/website_crm';
import { websiteHiring } from '@kosh/website_hiring';
import { websiteSale } from '@kosh/website_sale';
import { websiteSaleLoyalty } from '@kosh/website_sale_loyalty';
import { websiteSaleStock } from '@kosh/website_sale_stock';
import { worktime } from '@kosh/worktime';

/** What the demo installs; the bridges come as proposals of the plan. */
export const DEMO_APPS: readonly string[] = [
  'settings',
  'realtime',
  'notify',
  'mail',
  'automation',
  'sales',
  'purchase',
  'accounting',
  'project',
  'todo',
  'calendar',
  'worktime',
  'subscription',
  'survey',
  'appointment',
  'livechat',
  'loyalty',
  'crm',
  'hr',
  'recruitment',
  'hr_appraisal',
  'stock',
  'production',
  'maintenance',
  'quality',
  'fleet',
  'marketing',
  'repair',
  'rental',
  'field_service',
  'trade_finance',
  'event',
  'website',
  'pos',
  'expense',
  'indent',
  'attendance',
  'payroll',
  'helpdesk',
  'documents',
  'knowledge',
  'voip',
  'inter_company',
  'elearning',
  'sale_commission',
  'sign',
  'approvals',
  'account_asset',
  'account_budget',
  'website_sale',
  'l10n_bd',
];

export function demoCatalogue(): KoshModule[] {
  return [
    base,
    settings,
    realtime,
    notify,
    mail,
    automation,
    permissions,
    reporting,
    messaging,
    contacts,
    product,
    sales,
    purchase,
    accounting,
    project,
    todo,
    calendarApp,
    worktime,
    subscription,
    survey,
    appointment,
    livechat,
    loyalty,
    crm,
    hr,
    recruitment,
    hrAppraisal,
    stock,
    production,
    maintenance,
    quality,
    fleet,
    marketing,
    repair,
    rental,
    fieldService,
    tradeFinance,
    event,
    website,
    pos,
    expense,
    indent,
    attendance,
    payroll,
    helpdesk,
    documents,
    knowledge,
    voip,
    interCompany,
    elearning,
    saleCommission,
    sign,
    approvals,
    accountAsset,
    accountDeferral,
    accountCheque,
    accountConsolidation,
    saleAccount,
    purchaseAccount,
    accountBudget,
    saleProject,
    projectAccount,
    projectBilling,
    stockBarcode,
    projectPurchase,
    approvalsPurchase,
    indentPurchase,
    saleStock,
    purchaseStock,
    stockAccount,
    purchaseStockAccount,
    productionAccount,
    maintenanceStock,
    qualityStock,
    qualityProduction,
    tradeFinanceAccount,
    tradeFinancePurchase,
    tradeFinanceSale,
    eventAccount,
    websiteCrm,
    livechatHelpdesk,
    livechatCrm,
    appointmentCrm,
    livechatAssistant,
    calendarSync,
    websiteHiring,
    recruitmentCalendar,
    saleCrm,
    marketingSale,
    marketingJourney,
    marketingSocial,
    elearningHr,
    saleCommissionPayroll,
    productionSubcontract,
    productionFloor,
    productionSubcontractAccount,
    repairStock,
    repairAccount,
    rentalAccount,
    rentalStock,
    fieldServiceAccount,
    fieldServiceStock,
    websiteSale,
    websiteSaleStock,
    stockDelivery,
    interCompanyStock,
    websiteSaleLoyalty,
    posStock,
    posLoyalty,
    posPayment,
    posSelfOrderPayment,
    posRestaurant,
    posSelfOrder,
    expenseAccount,
    fleetAccount,
    payrollAccount,
    hrAccrual,
    hrOnboarding,
    hrReferral,
    l10nBd,
    l10nBdPayroll,
    l10nBdPos,
  ];
}
