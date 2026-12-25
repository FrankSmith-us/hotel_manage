import { DbQueryRunner } from '../../db/adapter';
import { BUSINESS_RULES } from '../config/businessRules';
import { nowIso, todayStr } from '../utils/numbers';

export async function ensureAnnualLeave(tx: DbQueryRunner, year = Number(todayStr().slice(0, 4)), employeeId?: number) {
  const rules = BUSINESS_RULES.annualLeave;
  const insert = tx.dialect === 'mysql' ? 'INSERT IGNORE' : 'INSERT OR IGNORE';
  const result = await tx.execute(
    `${insert} INTO leave_balances (employee_id, year, leave_type, total_days, used_days, pending_days, updated_at)
     SELECT e.id, ?, 'ANNUAL',
       CASE WHEN e.hire_date <= ? THEN ? WHEN e.hire_date <= ? THEN ? ELSE ? END, 0, 0, ?
     FROM employees e WHERE e.status IN ('ACTIVE','PROBATION') AND e.hire_date <= ?
       ${employeeId ? 'AND e.id = ?' : ''}`,
    [year, (year - 20) + '-12-31', rules.over20Years, (year - 10) + '-12-31', rules.under20Years,
      rules.under10Years, nowIso(), year + '-12-31', ...(employeeId ? [employeeId] : [])]
  );
  return result.affectedRows;
}
