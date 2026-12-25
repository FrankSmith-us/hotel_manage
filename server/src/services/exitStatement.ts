import { DbQueryRunner } from '../../db/adapter';
import { AppError } from '../middleware/auth';
import { roundMoney } from '../utils/numbers';

export async function exitStatement(tx: DbQueryRunner, employeeId: number) {
  const archive = await tx.queryOne<{ resign_date: string; offboarding_request_id: number | null }>(
    'SELECT resign_date, offboarding_request_id FROM employee_archives WHERE employee_id = ?', [employeeId]
  );
  if (!archive) throw new AppError(404, '找不到离职归档');
  const month = archive.resign_date.slice(0, 7);
  const pay = await tx.queryOne<{ status: string; gross_pay: number; net_pay: number; advance_deduction: number;
    social_security: number; income_tax: number; other_deduction: number }>(
    `SELECT status, gross_pay, net_pay, advance_deduction, social_security, income_tax, other_deduction
     FROM payroll_records WHERE employee_id = ? AND payroll_records.year_month = ?`, [employeeId, month]
  );
  const claims = await tx.query<{ claim_no: string; net_pay_amount: number; status: string }>(
    `SELECT claim_no, net_pay_amount, status FROM reimbursements
     WHERE employee_id = ? AND status IN ('RETURNED','PENDING_APPROVAL','APPROVED','PAYMENT_FAILED')`, [employeeId]
  );
  const debts = await tx.query<{ advance_no: string; balance: number }>(
    `SELECT advance_no, amount - offset_amount - repaid_amount AS balance FROM cash_advances
     WHERE employee_id = ? AND status = 'DISBURSED' AND amount > offset_amount + repaid_amount`, [employeeId]
  );
  const leave = await tx.query<{ leave_type: string; remaining: number }>(
    'SELECT leave_type, total_days - used_days - pending_days AS remaining FROM leave_balances WHERE employee_id = ? AND year = ?',
    [employeeId, Number(month.slice(0, 4))]
  );
  const items = await tx.query<{ item_label: string; status: string; cleared_by_name: string | null }>(
    'SELECT item_label, status, cleared_by_name FROM offboarding_clearance_items WHERE offboarding_id = ? ORDER BY id',
    [archive.offboarding_request_id]
  );
  const pendingWages = await tx.query<{ period: string; net_pay: number }>(
    "SELECT p.year_month AS period, p.net_pay FROM payroll_records p WHERE employee_id = ? AND p.year_month < ? AND status <> 'PAID'",
    [employeeId, month]
  );
  return {
    month, pay, claims, debts, leave, items, pendingWages,
    outstanding: roundMoney(debts.reduce((n, d) => n + Number(d.balance), 0)),
    complete: pay?.status === 'PAID' && !pendingWages.length && !claims.length && !debts.length &&
      items.length > 0 && items.every(i => i.status === 'CLEARED'),
  };
}
