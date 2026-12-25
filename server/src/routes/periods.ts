import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../../db';
import { DbQueryRunner } from '../../db/adapter';
import { AppError, asyncHandler, requireRoles } from '../middleware/auth';
import { lockPeriod } from '../services/period';
import { currentYearMonth, nowIso, roundMoney } from '../utils/numbers';

const router = Router();
router.use(requireRoles('FINANCE', 'HQ_ADMIN'));

type Entry = { ref: string; amount: number };
async function reconcile(tx: DbQueryRunner, month: string, bank: Entry[]) {
  // Positive amounts are outflows. Multiple documents may share one transfer reference.
  const rows = await tx.query<Entry & { doc: string }>(
    `SELECT payment_ref AS ref, net_pay_amount AS amount, claim_no AS doc FROM reimbursements
       WHERE status = 'PAID' AND payment_channel = 'BANK_TRANSFER' AND paid_at LIKE ? AND net_pay_amount > 0
     UNION ALL SELECT pay_reference, amount, payment_no FROM vendor_payments WHERE status = 'PAID' AND paid_at LIKE ?
     UNION ALL SELECT payment_ref, total_net, batch_no FROM payroll_batches WHERE status = 'PAID' AND paid_at LIKE ? AND total_net > 0
     UNION ALL SELECT payment_ref, amount, advance_no FROM cash_advances WHERE disbursed_at LIKE ?
     UNION ALL SELECT payment_ref, -amount, repayment_no FROM cash_advance_repayments
       WHERE repayment_method = 'BANK_TRANSFER' AND repaid_at LIKE ?`, Array(5).fill(month + '-%')
  );
  const matches = new Map<string, { ref: string; docs: string[]; book: number; bank: number | null }>();
  for (const row of rows) {
    const ref = (row.ref || '').trim();
    const item = matches.get(ref) || { ref, docs: [], book: 0, bank: null };
    item.docs.push(row.doc);
    item.book = roundMoney(item.book + Number(row.amount));
    matches.set(ref, item);
  }
  for (const entry of bank) {
    const item = matches.get(entry.ref) || { ref: entry.ref, docs: [], book: 0, bank: null };
    if (item.bank !== null) throw new AppError(400, '银行流水号重复：' + entry.ref);
    item.bank = entry.amount;
    matches.set(entry.ref, item);
  }
  const details = Array.from(matches.values()).map(item => ({
    ...item, matched: !!item.ref && item.docs.length > 0 && item.bank === item.book,
  }));
  const checks = [
    ['未结报销', "reimbursements WHERE expense_month = ? AND status IN ('PENDING_APPROVAL','RETURNED','APPROVED','PAYMENT_FAILED')"],
    ['未结供应商付款', "vendor_payments WHERE expense_month = ? AND status IN ('PENDING_APPROVAL','RETURNED','APPROVED')"],
    ['未发工资', "payroll_records WHERE payroll_records.year_month = ? AND status <> 'PAID'"],
    ['待扣借款', "salary_recoveries WHERE salary_month = ? AND status = 'PENDING'"],
  ];
  const blockers: string[] = [];
  for (const [label, source] of checks) {
    const count = await tx.queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM ' + source, [month]);
    if (Number(count?.n)) blockers.push(label + ' ' + count!.n + ' 笔');
  }
  if (month >= currentYearMonth()) blockers.push('仅能关闭已结束月份');
  if (details.some(item => !item.matched)) blockers.push('存在未匹配的银行流水');
  return { month, bank, details, blockers };
}

router.post('/', asyncHandler(async (req, res) => {
  const { month, action, bank } = z.object({
    month: z.string(), action: z.enum(['view', 'check', 'close']),
    bank: z.array(z.object({
      ref: z.string().trim().min(1).max(128),
      amount: z.number().finite().min(-1e12).max(1e12).refine(n => n !== 0 && roundMoney(n) === n),
    })).max(10000).default([]),
  }).parse(req.body);
  const result = await getDb().transaction(async tx => {
    const period = await lockPeriod(tx, month);
    if (period.closed_at) {
      if (action !== 'view') throw new AppError(409, '已月结，不可重复提交');
      return JSON.parse(period.statement_json!);
    }
    const previous = period.statement_json ? JSON.parse(period.statement_json) : null;
    const report = await reconcile(tx, month, action === 'view' ? previous?.bank || [] : bank);
    if (action === 'view') return report;
    if (action === 'close' && JSON.stringify(bank) !== JSON.stringify(previous?.bank || [])) {
      throw new AppError(409, '流水尚未核对或已被更新，请重新核对');
    }
    if (action === 'close' && report.blockers.length) throw new AppError(409, report.blockers.join('，'));
    const closedAt = action === 'close' ? nowIso() : null;
    const snapshot = { ...report, closedAt, operator: req.user!.display_name };
    await tx.execute(
      'UPDATE finance_periods SET statement_json = ?, closed_at = ?, operator_id = ? WHERE period_month = ?',
      [JSON.stringify(snapshot), closedAt, req.user!.id, month]
    );
    return snapshot;
  });
  res.json(result);
}));

export default router;
