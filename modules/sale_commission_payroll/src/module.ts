/**
 * The data layer of the Commissions ↔ Payroll bridge (RFC 0041 item 3, part 3): an **approved** commission
 * statement becomes a **payroll input** of its salesperson's employee record, once; when the payroll run that
 * carries it is approved, the statement is **paid**; a statement reopened before that takes its input back.
 *
 * It follows the statements and the runs through the outbox (`commission.statement.approved`,
 * `commission.statement.reopened`, `payroll.run.approved`). A salesperson who is not an employee is left to the
 * manager's *Mark as paid*.
 */
import { hrShutro } from '@kosh/hr';
import { payrollShutro } from '@kosh/payroll';
import { saleCommissionShutro } from '@kosh/sale_commission';
import { type Module, type ModuleBase, orm } from '@kosh/server/orm';
import { defineModule, type Env, extendModel, f } from './.kosh/bindings.js';

/** Fields the server maintains: written by its own code and by Administrators only. */
const SYSTEM = ['base.admin'] as const;

export const PlanPayroll = extendModel('commission.plan', {
  fields: {
    payrollCode: f.char({
      size: 40,
      required: true,
      default: 'COMMISSION',
      label: 'Payroll input',
      help: 'The code of the payroll input an approved statement becomes: a salary rule reads it as INPUT_ and the code (INPUT_COMMISSION).',
    }),
  },
  sqlConstraints: {
    payrollCode: {
      check: orm.sql`payroll_code ~ '^[A-Z][A-Z0-9_]*$'`,
      message: 'A payroll input’s code is written in capitals, digits and _.',
    },
  },
});

export const StatementPayroll = extendModel('commission.statement', {
  fields: {
    payrollInput: f.many2one('payroll.input', {
      ondelete: 'set null',
      label: 'Payroll input',
      help: 'The input this statement is paid through: made when it was approved.',
      groups: { write: [...SYSTEM] },
    }),
  },
});

/**
 * An approved statement becomes a payroll input of its salesperson, **as the system**, once: dated today — the
 * month it is paid in —, under the plan's code, for the statement's commission (a negative one takes back).
 * Returns the input, or null when there is nothing to pay, no employee, or it was made already.
 */
export async function inputFor(su: Env, statement: number): Promise<number | null> {
  await su.sql`SELECT id FROM commission_statement WHERE id = ${statement} FOR UPDATE`;
  const [s] = await su
    .model('commission.statement')
    .browse([statement] as never)
    .load({ user: true, assignment: { plan: true }, payrollInput: true, company: true });
  if (s === undefined || s.state !== 'approved' || s.payrollInput !== null || s.amount.isZero())
    return null;
  const [employee] = await su
    .model('hr.employee')
    .search({ where: { user: s.user.id, company: s.company.id } as never, limit: 1 });
  if (employee === undefined) return null;
  const made = await su.model('payroll.input').create([
    {
      employee: employee.id,
      company: s.company.id,
      date: su.today(),
      code: s.assignment.plan.payrollCode,
      amount: s.amount.toFixed(2),
      note: `Commission ${String(s.dateFrom)} to ${String(s.dateTo)}`,
    } as never,
  ]);
  await su
    .model('commission.statement')
    .browse([statement] as never)
    .write({ payrollInput: made.ids[0] } as never);
  await su.flush();
  return made.ids[0] as number;
}

/** A reopened statement takes its input back, **as the system**: it is to be approved again. */
export async function withdrawInput(su: Env, statement: number): Promise<boolean> {
  const [s] = await su
    .model('commission.statement')
    .browse([statement] as never)
    .load({ payrollInput: true });
  if (s === undefined || s.state !== 'draft' || s.payrollInput === null) return false;
  const input = s.payrollInput.id;
  await su
    .model('commission.statement')
    .browse([statement] as never)
    .write({ payrollInput: null } as never);
  await su
    .model('payroll.input')
    .browse([input] as never)
    .unlink();
  await su.flush();
  return true;
}

/**
 * A payroll run was approved: the approved statements whose input falls in its period, for a person it pays, are
 * **paid**. **As the system.** Returns how many.
 */
export async function payFromRun(su: Env, run: number): Promise<number> {
  const rows = await su.sql<{ id: number }>`
    SELECT s.id
      FROM commission_statement s
      JOIN payroll_input i ON i.id = s.payroll_input_id
      JOIN payroll_run r ON r.id = ${run}
      JOIN payroll_slip p ON p.run_id = r.id AND p.employee_id = i.employee_id
     WHERE s.state = 'approved' AND i.date BETWEEN r.date_from AND r.date_to`;
  if (rows.length === 0) return 0;
  await su
    .model('commission.statement')
    .browse(rows.map((r) => Number(r.id)) as never)
    .pay();
  await su.flush();
  return rows.length;
}

// Named so the module's type stays short enough to emit (TS7056) with every model its dependencies carry.
const DEPENDS: readonly ModuleBase[] = [saleCommissionShutro, payrollShutro, hrShutro];
const MODELS = [] as const;
const EXTENSIONS = [PlanPayroll, StatementPayroll] as const;

export const saleCommissionPayrollShutro: Module<
  typeof MODELS,
  readonly ModuleBase[],
  typeof EXTENSIONS
> = defineModule({
  name: 'sale_commission_payroll',
  version: '0.1.0',
  depends: DEPENDS,
  groups: [
    orm.defineGroup({
      code: 'sale_commission_payroll.user',
      label: 'Commissions paid through payroll',
      implies: ['sale_commission.user'],
    }),
  ],
  models: MODELS,
  extensions: EXTENSIONS,
});
