import { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';
import { formatMoney } from '../lib/format';
import { StatusBadge } from './StatusBadge';

interface Statement {
  month: string; complete: boolean; outstanding: number;
  pay: { status: string; gross_pay: number; social_security: number; income_tax: number;
    advance_deduction: number; other_deduction: number; net_pay: number } | null;
  claims: { claim_no: string; net_pay_amount: number; status: string }[];
  debts: { advance_no: string; balance: number }[];
  pendingWages: { period: string; net_pay: number }[];
  leave: { leave_type: string; remaining: number }[];
  items: { item_label: string; status: string; cleared_by_name: string | null }[];
}

export function ExitStatement({ employeeId }: { employeeId: number }) {
  const [data, setData] = useState<Statement>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    apiFetch<Statement>('/api/reports/exit/' + employeeId)
      .then(d => { if (active) setData(d); })
      .catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [employeeId]);
  if (!data) return <p>{error || '正在读取离职结算单…'}</p>;
  const p = data.pay;
  return <section className="p-4 rounded-xl bg-stone-50 border space-y-2">
    <h3 className="font-bold text-sm">{data.month} 离职结算单 · {data.complete ? '工资、报销与交接已结清' : '尚有未结事项'}</h3>
    {p ? <>
      <div>应发 {formatMoney(p.gross_pay)} · 社保 {formatMoney(p.social_security)} · 个税 {formatMoney(p.income_tax)}
        · 借款扣回 {formatMoney(p.advance_deduction)} · 其他扣款 {formatMoney(p.other_deduction)}</div>
      <div>实发 {formatMoney(p.net_pay)} <StatusBadge status={p.status} /></div>
    </> : <p>离职月工资尚未核算</p>}
    {data.pendingWages.map(w => <p key={w.period}>{w.period} 未发工资 {formatMoney(w.net_pay)}</p>)}
    <p>未结借款 {formatMoney(data.outstanding)} · 在途报销 {data.claims.length} 笔</p>
    {data.debts.map(d => <p key={d.advance_no}>{d.advance_no} 余额 {formatMoney(d.balance)}</p>)}
    {data.claims.map(c => <p key={c.claim_no}>{c.claim_no} {formatMoney(c.net_pay_amount)} <StatusBadge status={c.status} /></p>)}
    {data.leave.map(l => <span className="mr-3" key={l.leave_type}>{l.leave_type === 'ANNUAL' ? '年假' : l.leave_type === 'COMP_OFF' ? '调休' : l.leave_type}剩余 {l.remaining} 天</span>)}
    <p className="text-stone-500">假期余额仅列示，未自动折算为工资。以下为交接记录。</p>
    {!data.items.length && <p>历史档案无交接记录</p>}
    {data.items.map(i => <p key={i.item_label}>{i.item_label} · {i.status === 'CLEARED' ? i.cleared_by_name || '已清' : '待核实'}</p>)}
  </section>;
}
