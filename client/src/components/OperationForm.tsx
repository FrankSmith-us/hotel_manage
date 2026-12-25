import { useState, FormEvent } from 'react';
import { apiFetch } from '../lib/api';
import { formatMoney } from '../lib/format';
import { actions, Dialog, Operations } from '../lib/operations';
import { useToast } from './Toast';
import { Modal } from './Modal';

interface Props {
  dialog: Dialog;
  data: Operations;
  hotel: number;
  close: () => void;
  saved: () => void;
}
const field = 'w-full rounded-lg bg-white border border-stone-300 px-3 py-2 text-sm text-stone-900';
const control = 'px-3 py-2 rounded-lg text-xs font-medium text-brand-700 border border-brand-200 bg-brand-50';
const initialLine = () => ({ item: '', quantity: '1', price: '' });
const templates = {
  客房: ['布草洁净', '卫浴消毒', '设施完好', '客用品齐全'],
  公区: ['地面清洁', '照明正常', '通道畅通', '标识完整'],
  工程: ['设备运行', '无渗漏异常', '检修记录完整'],
};

export function OperationForm({ dialog: { action, order, item, ticket }, data, hotel, close, saved }: Props) {
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [lines, setLines] = useState([initialLine()]);
  const [quotes, setQuotes] = useState<{ supplier: string; amount: string }[]>([]);
  const [checks, setChecks] = useState<{ label: string; pass: boolean | null }[]>(
    templates.客房.map((label) => ({ label, pass: null }))
  );
  const failed = checks.some((c) => c.pass === false);
  const returnable =
    action === 'RETURN'
      ? Math.max(
          0,
          data.movements.reduce(
            (n, m) =>
              m.item_id === item?.id && ['ISSUE', 'RETURN'].includes(m.movement_type) ? n - m.delta_qty : n,
            0
          )
        )
      : 0;
  const total = lines.reduce((sum, l) => sum + Number(l.quantity) * Math.round(Number(l.price) * 100), 0) / 100;
  const receiving = order?.lines.filter((l) => l.received < l.quantity) || [];
  const stockOptions = data.items.map((i) => (
    <option key={i.id} value={i.id}>
      {i.name} · {i.sku} · 余 {i.quantity}
      {i.unit}
    </option>
  ));
  const supplierOptions = data.suppliers.map((s) => (
    <option key={s.id} value={s.id}>
      {s.name}
    </option>
  ));
  const input = (label: string, name: string, options: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="block text-sm space-y-1">
      <span>{label}</span>
      <input className={field} name={name} required maxLength={100} {...options} />
    </label>
  );
  const assignee = (
    <label className="block text-sm space-y-1">
      负责人
      <select name="assignee" required defaultValue="" className={field}>
        <option value="">选择本店在职人员</option>
        {data.workers.map((w) => (
          <option value={w.id} key={w.id}>
            {w.name} · {w.position}
          </option>
        ))}
      </select>
    </label>
  );
  const due = input('截止日期', 'due', {
    type: 'date',
    min: data.today,
    defaultValue: ticket && ticket.due_date >= data.today ? ticket?.due_date : undefined,
  });
  const text = (label: string, value = '') => (
    <label className="block text-sm space-y-1">
      {label}
      <textarea name="note" rows={2} required className={field} maxLength={500} defaultValue={value} />
    </label>
  );

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const f = new FormData(e.currentTarget);
    const get = (name: string) => String(f.get(name) || '').trim();
    const num = (name: string) => Number(get(name));
    const note = get('note');
    setBusy(true);
    setError('');
    try {
      const post = (path: string, body: unknown) =>
        apiFetch(path.startsWith('/') ? path : '/api/operations/' + hotel + '/' + path, {
          method: 'POST',
          body: JSON.stringify(body),
        });
      if (action === 'SUPPLIER') {
        await post('/api/vendor-payments/suppliers', Object.fromEntries(f));
      } else if (action === 'ITEM') {
        await post('items', { ...Object.fromEntries(f), opening: num('opening'), minimum: num('minimum') });
      } else if (item) {
        await post('movements', {
          item: item.id,
          version: item.version_no,
          type: action,
          quantity: num('quantity'),
          note,
        });
      } else if (action === 'ORDER') {
        await post('orders', {
          supplier: num('supplier'),
          purpose: note,
          quotes: quotes.map((q) => ({ supplier: Number(q.supplier), amount: Number(q.amount) })),
          lines: lines.map((l) => ({
            item: Number(l.item),
            price: Number(l.price),
            quantity: Number(l.quantity),
          })),
        });
      } else if (order) {
        if (action === 'PAY_REQUEST') {
          await post('/api/vendor-payments', {
            purchase_id: order.id,
            supplier_id: order.supplier_id,
            hotel_id: hotel,
            amount: Number(order.amount),
            invoice_no: get('invoice'),
            expense_month: get('month'),
            category: get('category'),
            description: order.order_no + ' ' + order.purpose,
          });
        } else if (action === 'PAY') {
          await post('/api/vendor-payments/' + order.payment_id + '/pay', { pay_reference: get('ref') });
        } else if (action === 'PAY_APPROVE' || action === 'PAY_REJECT') {
          await post('/api/vendor-payments/' + order.payment_id + '/action', {
            action: action.slice(4),
            comment: note,
          });
        } else {
          const accepted = receiving
            .map((l) => ({ item: l.item_id, quantity: num('line' + l.item_id), received: l.received }))
            .filter((l) => l.quantity > 0);
          if (action === 'RECEIVE' && !accepted.length) throw new Error('请填写至少一项实收数量');
          await post('order-action', { order: order.id, action, note, lines: accepted });
        }
      } else if (ticket) {
        await post('case-action', {
          caseId: ticket.id,
          action: action === 'CANCEL_CASE' ? 'CANCEL' : action,
          note,
          assignee: num('assignee') || undefined,
          due: get('due') || undefined,
          cost: num('cost'),
          item: num('item') || undefined,
          quantity: num('quantity') || undefined,
          version: data.items.find((i) => i.id === num('item'))?.version_no,
        });
      } else {
        await post(action === 'REPORT' ? 'repairs' : 'inspections', {
          location: get('location'),
          description: note,
          priority: get('priority'),
          checks,
          due: get('due') || undefined,
          assignee: num('assignee') || undefined,
        });
      }
      showToast(actions[action] + '成功');
      saved();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请重试');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      title={actions[action]}
      onClose={() => !busy && close()}
      subtitle={
        order
          ? order.order_no + ' · ' + order.supplier + ' · ' + formatMoney(order.amount)
          : ticket
            ? ticket.case_no + ' · ' + ticket.location_name
            : item
              ? item.name + ' · 当前库存 ' + item.quantity + item.unit
              : undefined
      }
    >
      <form onSubmit={submit} className="space-y-4">
        {action === 'ITEM' && (
          <div className="grid grid-cols-2 gap-4">
            {input('物资编码', 'sku', { maxLength: 48 })}
            {input('物资名称', 'name')}
            {input('类别', 'category', { maxLength: 40, placeholder: '布草 / 客耗 / 工程' })}
            {input('计量单位', 'unit', { maxLength: 16, placeholder: '件 / 箱 / 瓶' })}
            {input('期初数量', 'opening', { type: 'number', min: 0, max: 1000000, defaultValue: 0 })}
            {input('预警下限', 'minimum', { type: 'number', min: 0, max: 1000000, defaultValue: 0 })}
          </div>
        )}
        {action === 'SUPPLIER' && (
          <div className="grid grid-cols-2 gap-4">
            {input('供应商编码', 'code', { minLength: 2, maxLength: 64 })}
            {input('名称', 'name', { minLength: 2 })}
            {input('开户银行', 'bank_name', { minLength: 2 })}
            {input('银行账号', 'bank_account', { minLength: 4, maxLength: 64 })}
            {input('联系人（选填）', 'contact_name', { required: false, maxLength: 64 })}
            {input('电话（选填）', 'contact_phone', { required: false, maxLength: 32 })}
          </div>
        )}
        {item && action === 'RETURN' && !returnable ? (
          <p role="status">该物资没有可退回的普通领用记录。维修领料单独核算。</p>
        ) : (
          item && (
            <>
              {input(
                action === 'MINIMUM'
                  ? '新预警下限'
                  : action === 'RETURN'
                    ? '退回数量（最多 ' + returnable + item.unit + '）'
                    : action === 'COUNT'
                      ? '实盘总数量（保存后更新库存）'
                      : '数量',
                'quantity',
                {
                  type: 'number',
                  defaultValue: action === 'MINIMUM' ? item.minimum_qty : undefined,
                  min: ['MINIMUM', 'COUNT'].includes(action) ? 0 : 1,
                  max:
                    action === 'RETURN'
                      ? Math.min(returnable, 1000000)
                      : ['ISSUE', 'LOSS'].includes(action)
                        ? item.quantity
                        : 1000000,
                }
              )}
              {text(action === 'ISSUE' ? '领用人及用途' : '经办说明')}
            </>
          )
        )}
        {action === 'ORDER' && (
          <>
            <label className="block text-sm">
              拟采购供应商
              <select required className={field} name="supplier" defaultValue="">
                <option value="">请选择</option>
                {supplierOptions}
              </select>
            </label>
            <div className="space-y-2">
              {lines.map((l, i) => (
                <div key={i} className="grid grid-cols-12 gap-2 items-end">
                  <label className="col-span-12 sm:col-span-5 text-xs">
                    物资
                    <select
                      className={field}
                      required
                      value={l.item}
                      onChange={(e) =>
                        setLines(lines.map((r, k) => (i === k ? { ...r, item: e.target.value } : r)))
                      }
                    >
                      <option value="">选择物资</option>
                      {stockOptions}
                    </select>
                  </label>
                  {(['quantity', 'price'] as const).map((k) => (
                    <label key={k} className="col-span-5 sm:col-span-3 text-xs">
                      {k === 'quantity' ? '数量' : '含税单价'}
                      <input
                        className={field}
                        required
                        type="number"
                        min={k === 'price' ? 0.01 : 1}
                        step={k === 'price' ? 0.01 : 1}
                        max={k === 'price' ? 99999999 : 1000000}
                        value={l[k]}
                        onChange={(e) =>
                          setLines(lines.map((r, j) => (i === j ? { ...r, [k]: e.target.value } : r)))
                        }
                      />
                    </label>
                  ))}
                  <button
                    type="button"
                    aria-label="删除明细"
                    disabled={lines.length === 1}
                    className="mb-2 disabled:opacity-20"
                    onClick={() => setLines(lines.filter((_, k) => i !== k))}
                  >
                    ×
                  </button>
                </div>
              ))}
              <div className="flex justify-between items-center">
                <button
                  type="button"
                  className={control}
                  disabled={lines.length >= 50}
                  onClick={() => setLines([...lines, initialLine()])}
                >
                  ＋ 添加物资
                </button>
                <strong>合计 {formatMoney(total)}</strong>
              </div>
            </div>
            {quotes.map((q, i) => (
              <div className="flex gap-2" key={i}>
                <select
                  className={field}
                  required
                  value={q.supplier}
                  aria-label="比价供应商"
                  onChange={(e) =>
                    setQuotes(quotes.map((r, j) => (i === j ? { ...r, supplier: e.target.value } : r)))
                  }
                >
                  <option value="">比价供应商</option>
                  {supplierOptions}
                </select>
                <input
                  required
                  type="number"
                  aria-label="报价总额"
                  min="0.01"
                  step="0.01"
                  className={field}
                  placeholder="报价总额"
                  value={q.amount}
                  onChange={(e) =>
                    setQuotes(quotes.map((r, j) => (i === j ? { ...r, amount: e.target.value } : r)))
                  }
                />
                <button
                  type="button"
                  aria-label="删除报价"
                  onClick={() => setQuotes(quotes.filter((_, j) => j !== i))}
                >
                  ×
                </button>
              </div>
            ))}
            <button
              type="button"
              className={control}
              disabled={quotes.length >= 8}
              onClick={() => setQuotes([...quotes, { supplier: '', amount: '' }])}
            >
              ＋ 添加比价记录
            </button>
            {text('采购用途及选商理由')}
          </>
        )}
        {order && (
          <>
            {action === 'RECEIVE' &&
              receiving.map((l) => (
                <div key={l.item_id}>
                  {input(
                    l.name + ' · 待收 ' + (l.quantity - l.received) + l.unit + ' · 本次实收',
                    'line' + l.item_id,
                    { type: 'number', min: 0, max: l.quantity - l.received, defaultValue: 0 }
                  )}
                </div>
              ))}
            {action === 'PAY_REQUEST' ? (
              <>
                {input('费用月份', 'month', { type: 'month', defaultValue: data.today.slice(0, 7) })}
                {input('费用类别', 'category', { maxLength: 64 })}
                {input('发票号', 'invoice', { maxLength: 64 })}
              </>
            ) : action === 'PAY' ? (
              input('实际银行付款流水号', 'ref', { minLength: 2, maxLength: 64 })
            ) : (
              text(
                '处理意见',
                action === 'RECEIVE' ? '已核对实物及数量' : action.includes('APPROVE') ? '同意' : ''
              )
            )}
          </>
        )}

        {(action === 'INSPECT' || action === 'REPORT') && (
          <>
            {input('区域 / 房号 / 设备', 'location')}
            <label className="block text-sm">
              优先级
              <select name="priority" className={field}>
                <option value="NORMAL">普通</option>
                <option value="URGENT">紧急</option>
              </select>
            </label>
            {action === 'INSPECT' && (
              <>
                <div className="flex gap-2">
                  {Object.entries(templates).map(([name, list]) => (
                    <button
                      key={name}
                      type="button"
                      className={control}
                      onClick={() => setChecks(list.map((label) => ({ label, pass: null })))}
                    >
                      {name}模板
                    </button>
                  ))}
                </div>
                {checks.map((c, i) => (
                  <div key={i} className="flex gap-3">
                    <input
                      aria-label="检查项"
                      className={field}
                      maxLength={100}
                      required
                      value={c.label}
                      onChange={(e) =>
                        setChecks(checks.map((r, k) => (i === k ? { ...r, label: e.target.value } : r)))
                      }
                    />
                    <select
                      aria-label="检查结果"
                      className="text-sm"
                      required
                      value={c.pass === null ? '' : c.pass ? 'Y' : 'N'}
                      onChange={(e) =>
                        setChecks(checks.map((r, k) => (i === k ? { ...r, pass: e.target.value === 'Y' } : r)))
                      }
                    >
                      <option value="" disabled>
                        请选择
                      </option>
                      <option value="Y">合格</option>
                      <option value="N">不合格</option>
                    </select>
                    <button
                      type="button"
                      aria-label="删除检查项"
                      disabled={checks.length === 1}
                      onClick={() => setChecks(checks.filter((_, k) => k !== i))}
                    >
                      ×
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  className={control}
                  disabled={checks.length >= 30}
                  onClick={() => setChecks([...checks, { label: '', pass: null }])}
                >
                  ＋ 增加检查项
                </button>
                {failed && (
                  <>
                    {assignee}
                    {due}
                  </>
                )}
              </>
            )}
            {text(action === 'REPORT' ? '故障描述' : failed ? '问题与整改要求' : '巡检说明')}
          </>
        )}
        {ticket && (
          <>
            {action === 'ASSIGN' && (
              <>
                {assignee}
                {due}
              </>
            )}
            {action === 'MATERIAL' && (
              <>
                <label className="block text-sm">
                  物资
                  <select className={field} name="item" required defaultValue="">
                    <option value="">请选择</option>
                    {stockOptions}
                  </select>
                </label>
                {input('领用数量', 'quantity', { type: 'number', min: 1 })}
              </>
            )}
            {action === 'FINISH' &&
              ticket.kind === 'REPAIR' &&
              input('累计维修费用（元，仅登记，不自动付款）', 'cost', {
                type: 'number',
                min: 0,
                step: 0.01,
                defaultValue: ticket.repair_cost,
              })}
            {text(
              '处理说明',
              action === 'START'
                ? '已接单，开始维修'
                : action === 'ACCEPT'
                  ? '验收合格'
                  : action === 'REPAIR'
                    ? ticket.description
                    : ''
            )}
          </>
        )}
        {error && (
          <p role="alert" className="text-rose-700 text-sm">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-3 border-t pt-4">
          <button type="button" disabled={busy} onClick={close} className="text-sm px-4">
            取消
          </button>
          <button
            disabled={busy || (action === 'RETURN' && !returnable)}
            className="disabled:opacity-50 px-5 py-2 bg-brand-600 text-white text-sm rounded-xl"
          >
            {busy ? '提交中…' : '确认提交'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
