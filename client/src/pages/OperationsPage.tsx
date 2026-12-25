import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Boxes, ClipboardCheck, RefreshCw, ShoppingCart, Wrench } from 'lucide-react';
import { OperationForm } from '../components/OperationForm';
import { useAuth } from '../lib/auth';
import { apiFetch } from '../lib/api';
import { formatMoney } from '../lib/format';
import { Action, actions, Dialog, labels, Mode, Operations, titles } from '../lib/operations';

const primary = 'px-4 py-2 rounded-xl text-sm font-semibold bg-brand-600 hover:bg-brand-700 text-white';
const secondary =
  'px-3 py-2 rounded-lg text-xs font-semibold border border-stone-200 bg-white hover:border-brand-400 hover:text-brand-700';
const panel = 'bg-white border border-stone-200 rounded-2xl overflow-hidden';
const icons = { purchases: ShoppingCart, inventory: Boxes, inspections: ClipboardCheck, repairs: Wrench };
const hints = {
  purchases: '从申请、比价到分批收货，收齐后可发起对公付款。',
  inventory: '按门店管理物资、领用、损耗与实盘差异。',
  inspections: '登记检查结果，跟进整改进度和关联维修工单。',
  repairs: '跟踪报修、派工、领料、维修费用和验收结果。',
};
const terminal = ['PASSED', 'CLOSED', 'CANCELLED', 'REJECTED', 'PAID'];
function badge(status: string) {
  const color = ['PASSED', 'RECEIVED', 'CLOSED', 'PAID'].includes(status)
    ? 'bg-emerald-50 text-emerald-800'
    : ['FIX', 'REJECTED'].includes(status)
      ? 'bg-rose-50 text-rose-700'
      : 'bg-amber-50 text-amber-800';
  return (
    <span className={'rounded-full px-2 py-1 text-xs font-semibold ' + color}>{labels[status] || status}</span>
  );
}
export function OperationsPage({ mode }: { mode: Mode }) {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const [hotels, setHotels] = useState<{ id: number; name: string; is_hq: number }[]>([]);
  const [hotel, setHotel] = useState(0);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const Icon = icons[mode];
  useEffect(() => {
    let active = true;
    apiFetch<{ hotels: typeof hotels }>('/api/organization/hotels')
      .then(({ hotels: list }) => {
        if (!active) return;
        const first =
          list.find((h) => h.id === Number(params.get('hotel'))) ||
          list.find((h) => !h.is_hq && h.id === user?.hotel_id) ||
          list.find((h) => !h.is_hq) ||
          list[0];
        setHotels(list);
        setHotel(first?.id || 0);
        setError(first ? '' : '没有可访问的门店');
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [user?.id, params, reload]);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="bg-brand-50 text-brand-700 p-3 rounded-2xl">
            <Icon className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-2xl font-bold">{titles[mode]}</h1>
            <p className="text-sm text-stone-500 mt-1">{hints[mode]}</p>
          </div>
        </div>
        <div className="flex gap-2 items-center">
          <select
            aria-label="选择门店"
            className="text-sm px-3 py-2.5 rounded-xl border max-w-[70vw]"
            value={hotel}
            onChange={(e) => {
              setHotel(Number(e.target.value));
              setParams({ hotel: e.target.value });
            }}
          >
            {hotels.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name}
              </option>
            ))}
          </select>
          <button aria-label="刷新" className={secondary} onClick={() => setReload((n) => n + 1)}>
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>
      {error ? (
        <p className="text-rose-700">{error}</p>
      ) : (
        !!hotel && <Board key={hotel + '-' + reload} mode={mode} hotel={hotel} initial={params.get('q') || ''} />
      )}
    </div>
  );
}

function Board({ mode, hotel, initial }: { mode: Mode; hotel: number; initial: string }) {
  const { user } = useAuth();
  const [data, setData] = useState<Operations>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [query, setQuery] = useState(initial);
  const [filter, setFilter] = useState('全部');
  const [dialog, setDialog] = useState<Dialog>();
  useEffect(() => {
    let active = true;
    apiFetch<Operations>('/api/operations/' + hotel)
      .then((d) => {
        if (active) setData(d);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [hotel, refresh]);
  if (error) return <p className="text-rose-700">{error}，请刷新重试</p>;
  if (!data) return <p className="p-8 text-stone-500">正在读取门店数据…</p>;
  const { items, orders, manager, movements, history, today } = data;
  const inventory = mode === 'inventory',
    buying = mode === 'purchases',
    audit = mode === 'inspections';
  const match = (...values: unknown[]) => values.join(' ').toLowerCase().includes(query.trim().toLowerCase());
  const low = items.filter((i) => i.quantity <= i.minimum_qty);
  const tickets = data.cases.filter((c) => c.kind === (audit ? 'INSPECTION' : 'REPAIR'));
  const overdue = (c: (typeof tickets)[number]) =>
    !!c.due_date && c.due_date < today && !terminal.includes(c.status);
  const filters = inventory
    ? ['全部', '库存预警', '出入库流水']
    : buying
      ? ['全部', '待审批', '待收货', '待付款', '已付款', '已撤销或驳回']
      : [
          '全部',
          '待我处理',
          '已超期',
          ...(audit ? ['待整改', '待复核', '巡检合格'] : ['待派工', '待接单', '维修中', '待复核']),
          '已验收',
        ];
  const summary = inventory
    ? [
        ['物资种类', items.length],
        ['库存预警', low.length],
        ['库存为零', items.filter((i) => !i.quantity).length],
        ['今日变动', movements.filter((m) => m.movement_type !== 'MINIMUM' && m.created_at.startsWith(today)).length],
      ]
    : buying
      ? [
          ['采购单', orders.length],
          ['待审批', orders.filter((o) => o.status === 'PENDING').length],
          ['待收货', orders.filter((o) => ['APPROVED', 'PARTIAL'].includes(o.status)).length],
          [
            '已收未付',
            formatMoney(
              orders
                .filter((o) => o.status === 'RECEIVED' && o.payment_status !== 'PAID')
                .reduce((n, o) => n + Number(o.amount), 0)
            ),
          ],
        ]
      : [
          [audit ? '巡检记录' : '维修工单', tickets.length],
          ['处理中', tickets.filter((t) => !terminal.includes(t.status)).length],
          ['超期', tickets.filter(overdue).length],
          ['待复核', tickets.filter((t) => t.status === 'REVIEW').length],
        ];
  const button = (action: Action, row: Omit<Dialog, 'action'> = {}, main = false) => (
    <button className={main ? primary : secondary} onClick={() => setDialog({ action, ...row })}>
      {actions[action]}
    </button>
  );
  const timeline = (ref: string) => (
    <details className="text-xs text-stone-600">
      <summary className="cursor-pointer hover:text-brand-700">操作记录</summary>
      {history
        .filter((h) => h.reference_no === ref)
        .map((h) => (
          <p key={h.id} className="mt-2 break-words">
            {h.created_at} · {h.actor} · <b>{h.action_name}</b> · {h.remark}
          </p>
        ))}
    </details>
  );
  const visibleItems = items.filter(
    (i) => match(i.name, i.sku, i.category) && (filter !== '库存预警' || i.quantity <= i.minimum_qty)
  );
  const ledger = movements.filter((m) => match(m.sku, m.name, m.actor, m.reference_no, m.remark));
  const visibleOrders = orders.filter((o) => {
    const stage =
      o.payment_status === 'PAID'
        ? '已付款'
        : o.status === 'PENDING'
          ? '待审批'
          : o.status === 'RECEIVED'
            ? '待付款'
            : ['APPROVED', 'PARTIAL'].includes(o.status)
              ? '待收货'
              : '已撤销或驳回';
    return (
      (filter === '全部' || filter === stage) &&
      match(o.order_no, o.supplier, o.applicant, o.purpose, o.payment_no, ...o.lines.map((l) => l.name))
    );
  });
  const visibleCases = tickets.filter((c) => {
    const mine =
      (c.assignee_id === user?.id && ['FIX', 'WORKING', 'ASSIGNED'].includes(c.status)) ||
      (manager && c.status === 'OPEN') ||
      (c.status === 'REVIEW' && c.assignee_id !== user?.id && (manager || (!audit && c.reporter_id === user?.id)));
    return (
      (filter === '全部' ||
        filter === labels[c.status] ||
        (filter === '待我处理' && mine) ||
        (filter === '已超期' && overdue(c))) &&
      match(c.case_no, c.location_name, c.description, c.reporter, c.assignee, c.source_no, c.linked_no)
    );
  });
  const empty = <div className="py-12 text-center text-stone-500 text-sm">暂无符合条件的记录</div>;
  const table = (heads: string[], rows: React.ReactNode[]) => (
    <div className={panel + ' overflow-x-auto'}>
      <table className="w-full text-left text-sm whitespace-nowrap">
        <thead className="bg-stone-50 text-stone-500 text-xs">
          <tr>
            {heads.map((h) => (
              <th key={h} className="p-4">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-100 [&_td]:p-4">{rows}</tbody>
      </table>
      {!rows.length && empty}
    </div>
  );
  return (
    <>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {summary.map(([title, value]) => (
          <div className={panel + ' p-4'} key={title}>
            <div className="text-xs text-stone-500">{title}</div>
            <div className="text-xl font-semibold tabular-nums mt-1">{value}</div>
          </div>
        ))}
      </div>
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex gap-2 flex-wrap">
          <input
            type="search"
            aria-label="搜索"
            placeholder={inventory ? '物资名称、编码或类别' : '单号、名称或人员'}
            className="bg-white border rounded-xl px-3 py-2 text-sm"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <select
            className="border rounded-xl px-3 py-2 text-sm"
            aria-label="筛选"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            {filters.map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
        </div>
        <div className="flex gap-2 flex-wrap items-center">
          {inventory && manager && button('ITEM', {}, true)}
          {buying && (
            <>
              {manager && button('ITEM')}
              {user?.role !== 'GENERAL_MANAGER' && button('SUPPLIER')}
              {items.length > 0 && data.suppliers.length > 0 ? (
                button('ORDER', {}, true)
              ) : (
                <span className="text-xs text-stone-500">采购前请先建立物资和供应商档案</span>
              )}
            </>
          )}
          {audit && manager && button('INSPECT', {}, true)}
          {mode === 'repairs' && button('REPORT', {}, true)}
        </div>
      </div>
      {inventory &&
        (filter === '出入库流水'
          ? table(
              ['时间', '物资', '类型', '变动', '结存', '关联单号', '经办人', '说明'],
              ledger.map((m) => (
                <tr key={m.id}>
                  <td>{m.created_at}</td>
                  <td>
                    {m.name} · {m.sku}
                  </td>
                  <td>{labels[m.movement_type]}</td>
                  <td className={m.delta_qty < 0 ? 'text-rose-700' : 'text-emerald-700'}>
                    {m.delta_qty > 0 ? '+' : ''}
                    {m.delta_qty}
                    {m.unit}
                  </td>
                  <td>{m.balance_qty}</td>
                  <td>{m.reference_no || '—'}</td>
                  <td>{m.actor}</td>
                  <td>{m.remark}</td>
                </tr>
              ))
            )
          : table(
              ['物资 / 编码', '类别', '当前库存', '预警下限', '状态', '操作'],
              visibleItems.map((i) => (
                <tr key={i.id}>
                  <td className="font-semibold">
                    {i.name}
                    <p className="text-xs font-normal text-stone-400">{i.sku}</p>
                  </td>
                  <td>{i.category}</td>
                  <td>
                    {i.quantity} {i.unit}
                  </td>
                  <td>{i.minimum_qty}</td>
                  <td>
                    {i.quantity <= i.minimum_qty ? (
                      <span className="text-rose-700">需补货</span>
                    ) : (
                      <span className="text-emerald-700">正常</span>
                    )}
                  </td>
                  <td>
                    <div className="flex gap-2">
                      {manager &&
                        (['ISSUE', 'RETURN', 'COUNT', 'LOSS', 'MINIMUM'] as const).map((k) => (
                          <span key={k}>{button(k, { item: i })}</span>
                        ))}
                      <button
                        className={secondary}
                        onClick={() => {
                          setQuery(i.sku);
                          setFilter('出入库流水');
                        }}
                      >
                        流水
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            ))}

      {buying &&
        (!visibleOrders.length
          ? empty
          : visibleOrders.map((o) => {
              const row = { order: o };
              const self = o.applicant_id === user?.id;
              return (
                <article key={o.id} className={panel + ' p-5 space-y-3'}>
                  <div className="flex flex-wrap justify-between gap-2 items-center">
                    <h2 className="font-semibold">
                      {o.supplier} · {formatMoney(o.amount)}
                    </h2>
                    <div className="flex gap-2">
                      {badge(o.status)}
                      {o.payment_id && badge(o.payment_status === 'APPROVED' ? '待付款' : o.payment_status)}
                    </div>
                  </div>
                  <p className="text-xs text-stone-500">
                    {o.order_no} · {o.applicant} · {o.created_at}
                  </p>
                  <p className="text-sm break-words">{o.purpose}</p>
                  <div className="bg-stone-50 rounded-xl p-3 space-y-2 text-sm">
                    {o.lines.map((l) => (
                      <div key={l.item_id} className="flex flex-wrap justify-between gap-2">
                        <span>
                          {l.name} · {l.sku} · {formatMoney(l.unit_price)} × {l.quantity}
                          {l.unit}
                        </span>
                        <span>
                          实收 {l.received} / {l.quantity}
                        </span>
                      </div>
                    ))}
                  </div>
                  {o.quotes.map((q) => (
                    <p className="text-xs text-stone-600" key={q.name}>
                      比价 · {q.name} · {formatMoney(q.amount)}
                    </p>
                  ))}
                  {o.payment_no && (
                    <p className="text-sm">
                      付款单 {o.payment_no} · {o.step_name || o.pay_reference || labels[o.payment_status]}
                    </p>
                  )}
                  {timeline(o.order_no)}
                  <div className="flex flex-wrap gap-2">
                    {o.status === 'PENDING' &&
                      (self
                        ? button('CANCEL', row)
                        : manager && (
                            <>
                              {button('APPROVE', row, true)}
                              {button('REJECT', row)}
                            </>
                          ))}
                    {manager && ['APPROVED', 'PARTIAL'].includes(o.status) && button('RECEIVE', row, true)}
                    {o.status === 'RECEIVED' &&
                      (!o.payment_id || o.payment_status === 'REJECTED') &&
                      button('PAY_REQUEST', row, true)}
                    {o.payment_status === 'PENDING_APPROVAL' && o.canReview && (
                      <>
                        {button('PAY_APPROVE', row, true)}
                        {button('PAY_REJECT', row)}
                      </>
                    )}
                    {o.payment_status === 'APPROVED' &&
                      ['FINANCE', 'HQ_ADMIN'].includes(user?.role || '') &&
                      o.payment_applicant !== user?.id &&
                      button('PAY', row, true)}
                  </div>
                </article>
              );
            }))}
      {!inventory &&
        !buying &&
        (!visibleCases.length
          ? empty
          : visibleCases.map((c) => {
              const row = { ticket: c };
              const owner = c.assignee_id === user?.id;
              const reporter = c.reporter_id === user?.id;
              return (
                <article className={panel + ' p-5 space-y-3'} key={c.id}>
                  <div className="flex justify-between gap-2 items-center flex-wrap">
                    <h2 className="font-semibold">
                      {c.priority === 'URGENT' && <span className="text-rose-700 mr-2">紧急</span>}
                      {c.location_name}
                    </h2>
                    <div>
                      {overdue(c) && <span className="text-rose-700 text-xs mr-3">已超期</span>}
                      {badge(c.status)}
                    </div>
                  </div>
                  <p className="text-xs text-stone-500">
                    {c.case_no} · {c.reporter} · {c.created_at}
                  </p>
                  <p className="text-sm break-words">{c.description}</p>
                  {audit && (
                    <div className="flex flex-wrap gap-2">
                      {c.checks.map((r, i) => (
                        <span
                          key={i}
                          className={
                            'p-2 rounded-lg text-xs ' +
                            (r.pass ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-800')
                          }
                        >
                          {r.pass ? '✓' : '×'} {r.label}
                        </span>
                      ))}
                    </div>
                  )}
                  {c.assignee && (
                    <div className="text-sm">
                      负责人 {c.assignee} · 截止 {c.due_date}
                      {!audit && <> · 维修费用 {formatMoney(c.repair_cost)}</>}
                    </div>
                  )}
                  {c.linked_no && !c.canOpenRepair && (
                    <span className="text-sm">关联维修 · {labels[c.linked_status]}</span>
                  )}
                  {c.linked_no && c.canOpenRepair && (
                    <Link
                      className="text-sm text-brand-700 underline"
                      to={'/repairs?hotel=' + hotel + '&q=' + c.linked_no}
                    >
                      维修单 {c.linked_no} · {labels[c.linked_status]}
                    </Link>
                  )}
                  {c.source_no && (
                    <Link
                      className="text-sm text-brand-700 underline"
                      to={'/inspections?hotel=' + hotel + '&q=' + c.source_no}
                    >
                      巡检单 {c.source_no}
                    </Link>
                  )}
                  {timeline(c.case_no)}
                  <div className="flex gap-2 flex-wrap">
                    {manager && ['OPEN', 'FIX', 'ASSIGNED', 'WORKING'].includes(c.status) && button('ASSIGN', row)}
                    {manager && c.status === 'FIX' && !c.linked_no && button('REPAIR', row)}
                    {owner && c.status === 'ASSIGNED' && button('START', row, true)}
                    {(owner || manager) && c.status === 'WORKING' && button('MATERIAL', row)}
                    {owner &&
                      ['FIX', 'WORKING'].includes(c.status) &&
                      (!c.linked_no || c.linked_status === 'CLOSED') &&
                      button('FINISH', row, true)}
                    {!owner && (manager || (!audit && reporter)) && c.status === 'REVIEW' && (
                      <>
                        {button('ACCEPT', row, true)}
                        {button('REWORK', row)}
                      </>
                    )}
                    {c.status === 'OPEN' && !c.source_no && (reporter || manager) && button('CANCEL_CASE', row)}
                  </div>
                </article>
              );
            }))}
      {dialog && (
        <OperationForm
          dialog={dialog}
          hotel={hotel}
          data={data}
          close={() => setDialog(undefined)}
          saved={() => {
            setDialog(undefined);
            if (!dialog.item) {
              setFilter('全部');
              setQuery('');
            }
            setData(undefined);
            setRefresh((n) => n + 1);
          }}
        />
      )}
    </>
  );
}
