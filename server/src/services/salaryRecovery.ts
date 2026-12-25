import { requireOpenPeriod } from './period';
import { DbQueryRunner } from '../../db/adapter';
import { AppError } from '../middleware/auth';
import { AuthUser } from '../types';
import { generateCode, nowIso, roundMoney } from '../utils/numbers';
import { getAvailableAdvanceBalance } from './workflowEngine';
import { logApprovalAction } from './auditService';

export async function reserveRecovery(tx: DbQueryRunner, advanceId: number, month: string, actor: AuthUser, requested?: number) {
  await requireOpenPeriod(tx, month);
  const { advance, availableBalance } = await getAvailableAdvanceBalance(tx, advanceId);
  if (!advance || advance.status !== 'DISBURSED') throw new AppError(409, '借款未放款或已结清');
  const amount = requested ?? availableBalance;
  if (amount <= 0 || amount > availableBalance) throw new AppError(400, '可扣回余额不足');
  const employee = await tx.queryOne<{ employee_id: number }>(
    'SELECT employee_id FROM cash_advances WHERE id = ?', [advanceId]
  );
  if (!employee?.employee_id) throw new AppError(400, '借款未关联员工');
  const eligible = await tx.queryOne(
    `SELECT id FROM employees WHERE id = ? AND SUBSTR(hire_date, 1, 7) <= ?
     AND (resign_date IS NULL OR SUBSTR(resign_date, 1, 7) >= ?)`,
    [employee.employee_id, month, month]
  );
  if (!eligible) throw new AppError(400, '工资扣回月份须在员工任职期内');
  const record = await tx.queryOne<{ status: string; batch_id: number | null }>(
    `SELECT status, batch_id FROM payroll_records WHERE employee_id = ? AND \`year_month\` = ?${tx.forUpdateSuffix()}`,
    [employee.employee_id, month]
  );
  if (record && (record.batch_id || record.status !== 'DRAFT')) throw new AppError(409, '该月工资已送审或锁账');
  const result = await tx.execute(
    `INSERT INTO salary_recoveries (advance_id, employee_id, salary_month, amount, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`, [advanceId, employee.employee_id, month, amount, actor.id, nowIso()]
  );
  await logApprovalAction(tx, {
    bizType: 'CASH_ADVANCE', bizId: advanceId, action: 'REPAY_PLAN', actor,
    comment: `计划于 ${month} 扣回 ¥${amount.toFixed(2)}，发放工资后核销`,
  });
  return result.insertId;
}

export async function pendingRecoveries(tx: DbQueryRunner, employeeId: number, month: string) {
  const plans = await tx.query<{ id: number; advance_id: number; amount: number }>(
    `SELECT id, advance_id, amount FROM salary_recoveries WHERE employee_id = ? AND salary_month = ?
     AND status = 'PENDING' ORDER BY advance_id, id${tx.forUpdateSuffix()}`, [employeeId, month]
  );
  return { plans, total: roundMoney(plans.reduce((sum, p) => sum + Number(p.amount), 0)) };
}

export async function settleRecoveries(tx: DbQueryRunner, employeeId: number, month: string, deduction: number,
  actor: AuthUser, paymentRef: string) {
  const { plans, total } = await pendingRecoveries(tx, employeeId, month);
  if (total !== deduction) throw new AppError(409, '工资扣款与借款计划不一致');
  for (const plan of plans) {
    const ts = nowIso();
    const amount = Number(plan.amount);
    const row = await tx.queryOne<{ balance: number }>(
      `SELECT amount - offset_amount - repaid_amount AS balance FROM cash_advances
       WHERE id = ? AND employee_id = ? AND status = 'DISBURSED'${tx.forUpdateSuffix()}`, [plan.advance_id, employeeId]
    );
    if (!row || roundMoney(Number(row.balance)) < amount) throw new AppError(409, '借款余额已变化');
    await tx.execute(
      'UPDATE cash_advances SET repaid_amount = repaid_amount + ?, status = ?, updated_at = ? WHERE id = ?',
      [amount, roundMoney(Number(row.balance)) === amount ? 'SETTLED' : 'DISBURSED', ts, plan.advance_id]
    );
    const no = generateCode('REP');
    await tx.execute(
      `INSERT INTO cash_advance_repayments (advance_id, repayment_no, amount, repayment_method, payment_ref,
       remark, recorded_by, recorded_by_name, repaid_at, created_at) VALUES (?, ?, ?, 'SALARY_DEDUCTION', ?, ?, ?, ?, ?, ?)`,
      [plan.advance_id, no, amount, paymentRef, month + ' 工资扣回', actor.id, actor.display_name, ts, ts]
    );
    await tx.execute("UPDATE salary_recoveries SET status = 'PAID', repayment_no = ? WHERE id = ?", [no, plan.id]);
    await logApprovalAction(tx, { bizType: 'CASH_ADVANCE', bizId: plan.advance_id, actor, action: 'REPAY',
      comment: `${month} 工资已扣回 ¥${amount.toFixed(2)}，还款单 ${no}` });
  }
  if (plans.length) {
    await tx.execute(
      `UPDATE offboarding_requests SET settlement_status = 'SETTLED', unsettled_advance_amount = 0, updated_at = ?
       WHERE employee_id = ? AND status = 'COMPLETED' AND settlement_status = 'SALARY_DEDUCT'
       AND NOT EXISTS (SELECT 1 FROM cash_advances WHERE employee_id = ? AND status = 'DISBURSED'
         AND amount > offset_amount + repaid_amount)`, [nowIso(), employeeId, employeeId]
    );
  }
}
