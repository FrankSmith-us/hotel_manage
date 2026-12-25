import { DbQueryRunner } from '../../db/adapter';
import { AppError } from '../middleware/auth';

export async function lockPeriod(tx: DbQueryRunner, month: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new AppError(400, '月份无效');
  const insert = tx.dialect === 'mysql' ? 'INSERT IGNORE' : 'INSERT OR IGNORE';
  await tx.execute(`${insert} INTO finance_periods (period_month) VALUES (?)`, [month]);
  const row = await tx.queryOne<{ closed_at: string | null; statement_json: string | null }>(
    `SELECT closed_at, statement_json FROM finance_periods WHERE period_month = ?${tx.forUpdateSuffix()}`, [month]
  );
  if (!row) throw new AppError(409, '无法锁定会计期间');
  return row;
}

export async function requireOpenPeriod(tx: DbQueryRunner, month: string) {
  if ((await lockPeriod(tx, month)).closed_at) throw new AppError(409, month + ' 已月结，不能变更历史数据');
}
