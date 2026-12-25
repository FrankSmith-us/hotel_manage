import { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';
import { formatMoney } from '../lib/format';

interface Report {
  bank: { ref: string; amount: number }[];
  details: { ref: string; docs: string[]; book: number; bank: number | null; matched: boolean }[];
  blockers: string[];
  closedAt?: string;
  operator?: string;
}

function parseRows(input: string) {
  return input.trim().split(/\r?\n/).flatMap((line, i) => {
    if (!line.trim()) return [];
    const parts = line.split(/[,，\t]/).map(v => v.trim());
    if (!i && parts[0] === '流水号' && parts[1] === '金额') return [];
    if (parts.length !== 2 || !parts[0] || !/^-?\d+(\.\d{1,2})?$/.test(parts[1]) || !Number(parts[1])) {
      throw new Error('第 ' + (i + 1) + ' 行格式错误，请填写流水号和非零金额');
    }
    return [{ ref: parts[0], amount: Number(parts[1]) }];
  });
}

export function PeriodPanel({ month }: { month: string }) {
  const [input, setInput] = useState('');
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  async function run(action: 'view' | 'check' | 'close') {
    if (action === 'close' && !window.confirm('确认关闭集团 ' + month + '？关闭后不能重开，请确认银行流水已完整导入。')) return;
    setBusy(true);
    setError('');
    try {
      const data = await apiFetch<Report>('/api/reports/periods', {
        method: 'POST', body: JSON.stringify({ month, action, bank: parseRows(input) }),
      });
      setReport(data);
      setInput(data.bank.map(row => row.ref + ',' + row.amount).join('\n'));
      setDirty(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '对账失败');
    } finally { setBusy(false); }
  }
  useEffect(() => { void run('view'); }, [month]);
  function change(text: string) { setInput(text); setDirty(true); setError(''); }
  return (
    <section className="rounded-2xl bg-white border border-stone-200 p-5 space-y-4 text-sm">
      <h2 className="font-semibold">{month} 集团银行对账与月结</h2>
      {report?.closedAt ? <p>已月结 · {report.operator} · {report.closedAt}</p> : <>
        <p>按实际收付月份核对银行报销、供应商付款、工资代发及借还款。同一流水号的系统单据合并计算。支出填正数，收款填负数。</p>
        <p className="text-stone-500">粘贴两列数据，或导入 UTF-8 CSV（流水号,金额）。请只提供本月业务对应的流水。核对会替换该月上次导入的数据。</p>
        <input type="file" accept=".csv,.txt,.tsv" disabled={busy} onChange={async e => {
          const file = e.target.files?.[0];
          if (file) change(await file.text());
        }} />
        <textarea aria-label="银行流水" className="block w-full border rounded-xl p-3 font-mono" rows={4}
          placeholder="BANK-001,1260.50" disabled={busy} value={input} onChange={e => change(e.target.value)} />
        <button disabled={busy} onClick={() => run('check')} className="rounded-xl bg-brand-600 text-white px-4 py-2">保存并核对</button>
        <button disabled={busy || dirty || !report || !!report.blockers.length} onClick={() => run('close')}
          className="ml-3 rounded-xl bg-stone-900 text-white disabled:opacity-40 px-4 py-2">确认月结</button>
        <p className="text-amber-800">{dirty ? '流水已变更，请重新核对' : report?.blockers.join(' · ')}</p>
      </>}
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {report && !dirty && <div className="overflow-auto">
        <table className="w-full text-left text-xs">
          <thead><tr>{['流水号','系统单号','系统金额','银行金额','核对结果'].map(h => <th className="p-2" key={h}>{h}</th>)}</tr></thead>
          <tbody>{report.details.map(row => <tr key={row.ref} className="border-t">
            <td className="p-2">{row.ref || '缺少流水号'}</td><td>{row.docs.join('、') || '无系统单据'}</td>
            <td>{formatMoney(row.book)}</td><td>{row.bank === null ? '未找到' : formatMoney(row.bank)}</td>
            <td className={row.matched ? 'text-emerald-700' : 'text-red-700'}>{row.matched ? '一致' : '待核查'}</td>
          </tr>)}</tbody>
        </table>
        {!report.details.length && <p className="p-3 text-stone-500">本月暂无银行收付记录</p>}
      </div>}
    </section>
  );
}
