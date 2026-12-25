import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../../db';
import { DbQueryRunner } from '../../db/adapter';
import { AppError, authenticate, asyncHandler, canAccessHotel, isOwnHotel } from '../middleware/auth';
import { AuthUser, UserRole } from '../types';
import { canUserActOnStep } from '../services/workflowEngine';
import { nowIso, todayStr, generateCode, roundMoney, isoDateSchema } from '../utils/numbers';

const router = Router();
router.use(authenticate);
const id = z.number().int().positive().safe();
const qty = z.number().int().min(0).max(1000000);
const money = z
  .number()
  .min(0)
  .max(99999999)
  .refine((n) => roundMoney(n) === n);
const note = z.string().trim().min(1).max(500);
const date = isoDateSchema.refine((s) => {
  const d = new Date(s);
  return Number.isFinite(+d) && d.toISOString().slice(0, 10) === s;
});
const manage = (u: AuthUser) =>
  ['HQ_ADMIN', 'GENERAL_MANAGER', 'REGIONAL_MANAGER', 'STORE_MANAGER'].includes(u.role);
const purchasing = (u: AuthUser) => manage(u) || u.role === 'FINANCE';
function allow(ok: boolean) {
  if (!ok) throw new AppError(403, '当前账号没有此操作权限');
}
function check(ok: boolean, message = '状态已变化，请刷新后重试') {
  if (!ok) throw new AppError(409, message);
}

interface Context {
  hotel: number;
  user: AuthUser;
  db: DbQueryRunner;
}
async function scope(user: AuthUser, hotel: number) {
  allow((await canAccessHotel(user, hotel)) || isOwnHotel(user, hotel));
  const row = await getDb().queryOne<{ status: string }>('SELECT status FROM hotels WHERE id = ?', [hotel]);
  if (!row) throw new AppError(404, '门店不存在');
  return row;
}
async function log({ db, hotel, user }: Context, ref: string, action: string, text: string) {
  await db.execute(
    `INSERT INTO operations_history (hotel_id, reference_no, action_name, remark, actor_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [hotel, ref, action, text, user.id, nowIso()]
  );
}
async function worker({ db, hotel }: Context, userId: number) {
  const row = await db.queryOne<{ display_name: string }>(
    `SELECT u.display_name FROM users u JOIN employees e ON e.id = u.employee_id
     WHERE u.id = ? AND u.is_active = 1 AND e.hotel_id = ? AND u.hotel_id = e.hotel_id
       AND e.status IN ('ACTIVE','PROBATION')`,
    [userId, hotel]
  );
  if (!row) throw new AppError(400, '请选择本店在职人员');
  return row.display_name;
}

interface Stock {
  id: number;
  quantity: number;
  version_no: number;
  minimum_qty: number;
}
async function stock({ db, hotel }: Context, item: number) {
  const row = await db.queryOne<Stock>(
    `SELECT id, quantity, version_no, minimum_qty FROM stock_items WHERE id = ? AND hotel_id = ?${db.forUpdateSuffix()}`,
    [item, hotel]
  );
  if (!row) throw new AppError(404, '门店物资不存在');
  return row;
}
async function move(c: Context, item: Stock, delta: number, type: string, text: string, ref?: string) {
  const balance = Number(item.quantity) + delta;
  check(balance >= 0, '库存不足，无法出库');
  check(balance <= 2000000000, '库存超过上限');
  const result = await c.db.execute(
    'UPDATE stock_items SET quantity = ?, version_no = version_no + 1 WHERE id = ? AND version_no = ?',
    [balance, item.id, item.version_no]
  );
  check(result.affectedRows === 1);
  await c.db.execute(
    `INSERT INTO stock_movements (item_id, movement_type, delta_qty, balance_qty, reference_no, remark, actor_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [item.id, type, delta, balance, ref || null, text, c.user.id, nowIso()]
  );
}

const createItem = z.object({
  sku: z.string().trim().min(1).max(48),
  name: note.refine((s) => s.length <= 100),
  category: z.string().trim().min(1).max(40),
  unit: z.string().trim().min(1).max(16),
  minimum: qty,
  opening: qty,
});
const movement = z.object({
  item: id,
  version: z.number().int().nonnegative(),
  type: z.enum(['ISSUE', 'RETURN', 'COUNT', 'LOSS', 'MINIMUM']),
  quantity: qty,
  note,
});
const line = z.object({ item: id, quantity: qty.min(1), price: money.refine((n) => n > 0) });
const order = z.object({
  purpose: note,
  supplier: id,
  lines: z.array(line).min(1).max(50),
  quotes: z
    .array(z.object({ supplier: id, amount: money.refine((n) => n > 0) }))
    .max(8)
    .default([]),
});
const decision = z.object({
  order: id,
  action: z.enum(['APPROVE', 'REJECT', 'CANCEL', 'RECEIVE']),
  note,
  lines: z
    .array(z.object({ item: id, quantity: qty.min(1), received: qty }))
    .max(50)
    .default([]),
});
const ticket = z.object({
  location: z.string().trim().min(1).max(100),
  description: note,
  priority: z.enum(['NORMAL', 'URGENT']),
  due: date.optional(),
});
const inspection = ticket.extend({
  checks: z
    .array(z.object({ label: z.string().trim().min(1).max(100), pass: z.boolean() }))
    .min(1)
    .max(30),
  assignee: id.optional(),
});
const update = z.object({
  caseId: id,
  action: z.enum(['ASSIGN', 'START', 'MATERIAL', 'FINISH', 'ACCEPT', 'REWORK', 'REPAIR', 'CANCEL']),
  note,
  assignee: id.optional(),
  due: date.optional(),
  cost: money.optional(),
  item: id.optional(),
  quantity: qty.min(1).optional(),
  version: z.number().int().nonnegative().optional(),
});

async function submitOrder(c: Context, data: z.infer<typeof order>) {
  allow(purchasing(c.user));
  const ids = [data.supplier, ...data.quotes.map((q) => q.supplier)];
  check(new Set(ids).size === ids.length, '比价供应商不能重复');
  const suppliers = await c.db.query<{ id: number; name: string }>(
    `SELECT id, name FROM suppliers WHERE status = 'ACTIVE' AND id IN (${ids.map(() => '?').join(',')})`,
    ids
  );
  check(suppliers.length === ids.length, '供应商不存在或已停用');
  const quotes = data.quotes.map((q) => ({ ...q, name: suppliers.find((s) => s.id === q.supplier)!.name }));
  const lines = data.lines.sort((a, b) => a.item - b.item);
  check(new Set(lines.map((l) => l.item)).size === lines.length, '请合并相同物资');
  let cents = 0;
  for (const l of lines) {
    await stock(c, l.item);
    cents += Math.round(l.price * 100) * l.quantity;
    check(cents <= 9999999999, '采购金额超出范围');
  }
  const ref = generateCode('PO');
  const result = await c.db.execute(
    `INSERT INTO purchase_orders (order_no, hotel_id, supplier_id, applicant_id, status, purpose, quotes_json, amount, created_at)
     VALUES (?, ?, ?, ?, 'PENDING', ?, ?, ?, ?)`,
    [ref, c.hotel, data.supplier, c.user.id, data.purpose, JSON.stringify(quotes), cents / 100, nowIso()]
  );
  for (const l of lines) {
    await c.db.execute(
      'INSERT INTO purchase_lines (order_id, item_id, unit_price, quantity) VALUES (?, ?, ?, ?)',
      [result.insertId, l.item, l.price, l.quantity]
    );
  }
  await log(c, ref, '提交采购', data.purpose);
  return result.insertId;
}

async function actOnOrder(c: Context, data: z.infer<typeof decision>) {
  const po = await c.db.queryOne<{ order_no: string; applicant_id: number; status: string; supplier_id: number }>(
    `SELECT * FROM purchase_orders WHERE id = ? AND hotel_id = ?${c.db.forUpdateSuffix()}`,
    [data.order, c.hotel]
  );
  if (!po) throw new AppError(404, '采购单不存在');
  let next: string;
  if (data.action === 'RECEIVE') {
    allow(manage(c.user));
    check(['APPROVED', 'PARTIAL'].includes(po.status), '仅可验收已审批且未收齐的采购单');
    check(data.lines.length > 0, '请填写本次实收数量');
    for (const l of data.lines.sort((a, b) => a.item - b.item)) {
      const result = await c.db.execute(
        `UPDATE purchase_lines SET received = received + ?
         WHERE order_id = ? AND item_id = ? AND received = ? AND received + ? <= quantity`,
        [l.quantity, data.order, l.item, l.received, l.quantity]
      );
      check(result.affectedRows === 1, '实收数量超限或已验收，请刷新');
      await move(c, await stock(c, l.item), l.quantity, 'RECEIPT', data.note, po.order_no);
    }
    const missing = await c.db.queryOne(
      'SELECT item_id FROM purchase_lines WHERE order_id = ? AND received < quantity',
      [data.order]
    );
    next = missing ? 'PARTIAL' : 'RECEIVED';
  } else {
    check(po.status === 'PENDING');
    if (data.action === 'CANCEL') {
      allow(c.user.id === po.applicant_id);
      next = 'CANCELLED';
    } else {
      allow(manage(c.user) && c.user.id !== po.applicant_id);
      next = data.action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
      if (next === 'APPROVED')
        check(
          !!(await c.db.queryOne("SELECT id FROM suppliers WHERE id = ? AND status = 'ACTIVE'", [po.supplier_id])),
          '供应商已停用'
        );
    }
  }
  await c.db.execute('UPDATE purchase_orders SET status = ? WHERE id = ?', [next, data.order]);
  await log(
    c,
    po.order_no,
    { APPROVE: '审批通过', REJECT: '驳回', CANCEL: '撤回', RECEIVE: '验收入库' }[data.action],
    data.note
  );
  return data.order;
}

interface CaseRow {
  id: number;
  case_no: string;
  kind: string;
  status: string;
  assignee_id: number | null;
  reporter_id: number;
  location_name: string;
  priority: string;
  inspection_id: number | null;
  due_date: string;
  checklist_json: string;
  linked_no: string;
  source_no: string;
}
async function createCase(c: Context, data: z.infer<typeof ticket> | z.infer<typeof inspection>, source?: number) {
  const audit = 'checks' in data;
  if (audit) allow(manage(c.user));
  const failed = audit && data.checks.some((i) => !i.pass);
  const owner = failed ? data.assignee : undefined;
  if (failed && (!owner || !data.due)) throw new AppError(400, '不合格项目需指定整改人和期限');
  if (owner) await worker(c, owner);
  const ref = generateCode(audit ? 'QC' : 'WO');
  const ts = nowIso();
  const result = await c.db.execute(
    `INSERT INTO facility_cases (case_no, hotel_id, kind, location_name, description, priority, reporter_id,
     assignee_id, due_date, status, checklist_json, inspection_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      ref,
      c.hotel,
      audit ? 'INSPECTION' : 'REPAIR',
      data.location,
      data.description,
      data.priority,
      c.user.id,
      owner || null,
      data.due || null,
      audit ? (failed ? 'FIX' : 'PASSED') : 'OPEN',
      JSON.stringify(audit ? data.checks : []),
      source || null,
      ts,
      ts,
    ]
  );
  await log(c, ref, audit ? (failed ? '要求整改' : '巡检通过') : '报修', data.description);
  return result.insertId;
}
async function actOnCase(c: Context, data: z.infer<typeof update>) {
  const { db, user, hotel } = c;
  const row = await db.queryOne<CaseRow>(
    `SELECT * FROM facility_cases WHERE id = ? AND hotel_id = ?${db.forUpdateSuffix()}`,
    [data.caseId, hotel]
  );
  if (!row) throw new AppError(404, '记录不存在');
  const audit = row.kind === 'INSPECTION';
  const owner = row.assignee_id === user.id;
  const manager = manage(user);
  let next = row.status;
  let text = data.note;
  const related =
    audit &&
    (await db.queryOne<{ status: string }>('SELECT status FROM facility_cases WHERE inspection_id = ?', [row.id]));
  const action = data.action;
  switch (action) {
    case 'REPAIR':
      allow(manager);
      check(audit && row.status === 'FIX' && !related, '已转工单或无需维修');
      await createCase(
        c,
        {
          location: row.location_name,
          description: text,
          priority: row.priority as 'NORMAL' | 'URGENT',
          due: row.due_date,
        },
        row.id
      );
      break;
    case 'ASSIGN': {
      allow(manager);
      check(['OPEN', 'ASSIGNED', 'WORKING', 'FIX'].includes(row.status));
      if (!data.assignee || !data.due) throw new AppError(400, '请指定负责人和期限');
      const name = await worker(c, data.assignee);
      text = (name + ' · ' + data.due + ' · ' + text).slice(0, 500);
      await db.execute('UPDATE facility_cases SET assignee_id = ?, due_date = ? WHERE id = ?', [
        data.assignee,
        data.due,
        row.id,
      ]);
      next = audit ? 'FIX' : 'ASSIGNED';
      break;
    }
    case 'START':
      allow(owner);
      check(!audit && row.status === 'ASSIGNED');
      next = 'WORKING';
      break;
    case 'MATERIAL': {
      allow(manager || owner);
      check(!audit && row.status === 'WORKING');
      if (!data.item || !data.quantity) throw new AppError(400, '请选择物资及数量');
      const item = await stock(c, data.item);
      check(data.version === item.version_no);
      await move(c, item, -data.quantity, 'REPAIR', text, row.case_no);
      text = ('物资 #' + data.item + ' × ' + data.quantity + ' · ' + text).slice(0, 500);
      break;
    }
    case 'FINISH':
      allow(owner);
      check(row.status === (audit ? 'FIX' : 'WORKING'));
      check(!related || related.status === 'CLOSED', '请先完成关联维修工单的验收');
      if (!audit)
        await db.execute('UPDATE facility_cases SET repair_cost = ? WHERE id = ?', [data.cost ?? 0, row.id]);
      next = 'REVIEW';
      break;
    case 'ACCEPT':
    case 'REWORK':
      allow((manager || (!audit && row.reporter_id === user.id)) && !owner);
      check(row.status === 'REVIEW');
      next = action === 'ACCEPT' ? 'CLOSED' : audit ? 'FIX' : 'WORKING';
      break;
    case 'CANCEL':
      allow(row.reporter_id === user.id || manager);
      check(!audit && !row.inspection_id && row.status === 'OPEN');
      next = 'CANCELLED';
      break;
  }
  const labels = {
    REPAIR: '转维修',
    ASSIGN: '指派',
    START: '开始维修',
    MATERIAL: '维修领料',
    FINISH: '提交验收',
    ACCEPT: '验收通过',
    REWORK: '退回返工',
    CANCEL: '取消报修',
  };
  await db.execute('UPDATE facility_cases SET status = ?, updated_at = ? WHERE id = ?', [next, nowIso(), row.id]);
  await log(c, row.case_no, labels[action], text);
  return row.id;
}

async function mutate(c: Context, path: string, body: unknown) {
  switch (path) {
    case 'items': {
      allow(manage(c.user));
      const data = createItem.parse(body);
      const sku = data.sku.toUpperCase();
      const exists = await c.db.queryOne('SELECT id FROM stock_items WHERE hotel_id = ? AND sku = ?', [
        c.hotel,
        sku,
      ]);
      check(!exists, '本店已存在该物资编码');
      const result = await c.db.execute(
        'INSERT INTO stock_items (hotel_id, sku, name, category, unit, minimum_qty) VALUES (?, ?, ?, ?, ?, ?)',
        [c.hotel, sku, data.name, data.category, data.unit, data.minimum]
      );
      await move(c, await stock(c, result.insertId), data.opening, 'OPENING', '建档期初');
      return result.insertId;
    }
    case 'movements': {
      allow(manage(c.user));
      const data = movement.parse(body);
      const item = await stock(c, data.item);
      check(item.version_no === data.version, '库存已发生变化，请刷新');
      if (data.type === 'MINIMUM') {
        check(data.quantity !== item.minimum_qty, '预警下限未变化');
        await c.db.execute('UPDATE stock_items SET minimum_qty = ? WHERE id = ?', [data.quantity, item.id]);
        await move(
          c,
          item,
          0,
          data.type,
          ('预警下限 ' + item.minimum_qty + ' → ' + data.quantity + ' · ' + data.note).slice(0, 500)
        );
        return item.id;
      }
      if (data.type === 'RETURN') {
        const ledger = await c.db.queryOne<{ remaining: number }>(
          "SELECT -COALESCE(SUM(delta_qty), 0) AS remaining FROM stock_movements WHERE item_id = ? AND movement_type IN ('ISSUE', 'RETURN')",
          [item.id]
        );
        check(data.quantity <= Number(ledger?.remaining ?? 0), '退回数量超过本物资尚未退回的普通领用量');
      }
      if (data.type !== 'COUNT' && !data.quantity) throw new AppError(400, '数量必须大于零');
      const delta =
        data.type === 'COUNT'
          ? data.quantity - item.quantity
          : data.type === 'RETURN'
            ? data.quantity
            : -data.quantity;
      await move(c, item, delta, data.type, data.note);
      return data.item;
    }
    case 'orders':
      return submitOrder(c, order.parse(body));
    case 'order-action':
      return actOnOrder(c, decision.parse(body));
    case 'inspections':
      return createCase(c, inspection.parse(body));
    case 'repairs':
      return createCase(c, ticket.parse(body));
    case 'case-action':
      return actOnCase(c, update.parse(body));
    default:
      throw new AppError(404, '操作不存在');
  }
}
router.post(
  '/:hotel/:path',
  asyncHandler(async (req, res) => {
    const hotel = id.parse(Number(req.params.hotel));
    const user = req.user!;
    const site = await scope(user, hotel);
    check(!['CLOSED', 'INACTIVE'].includes(site.status), '门店已停用');
    const result = await getDb().transaction((db) =>
      mutate({ hotel, db, user }, String(req.params.path), req.body)
    );
    res.json({ id: result });
  })
);

router.get(
  '/:hotel',
  asyncHandler(async (req, res) => {
    const hotel = id.parse(Number(req.params.hotel));
    const user = req.user!;
    await scope(user, hotel);
    const db = getDb();
    const manager = manage(user);
    const buyer = purchasing(user);
    const cases = await db.query<CaseRow>(
      `SELECT f.*, r.display_name AS reporter, a.display_name AS assignee, linked.case_no AS linked_no,
            linked.status AS linked_status, orig.case_no AS source_no
     FROM facility_cases f JOIN users r ON r.id = f.reporter_id LEFT JOIN users a ON a.id = f.assignee_id
     LEFT JOIN facility_cases linked ON linked.inspection_id = f.id LEFT JOIN facility_cases orig ON orig.id = f.inspection_id
     WHERE f.hotel_id = ? ${manager ? '' : 'AND (f.assignee_id = ? OR f.reporter_id = ?)'}
     ORDER BY f.id DESC`,
      manager ? [hotel] : [hotel, user.id, user.id]
    );
    const workers = manager
      ? await db.query(
          `SELECT u.id, u.display_name AS name, e.position FROM users u JOIN employees e ON e.id = u.employee_id
     WHERE u.hotel_id = ? AND e.hotel_id = ? AND u.is_active = 1 AND e.status IN ('ACTIVE','PROBATION') ORDER BY e.position, u.id`,
          [hotel, hotel]
        )
      : [];
    const items =
      buyer || cases.some((r) => r.assignee_id === user.id && r.status === 'WORKING')
        ? await db.query('SELECT * FROM stock_items WHERE hotel_id = ? ORDER BY name', [hotel])
        : [];
    const movements = buyer
      ? await db.query(
          `SELECT m.*, i.name, i.sku, i.unit, u.display_name AS actor FROM stock_movements m
     JOIN stock_items i ON m.item_id = i.id JOIN users u ON m.actor_id = u.id WHERE i.hotel_id = ? ORDER BY m.id DESC`,
          [hotel]
        )
      : [];
    const suppliers = buyer
      ? await db.query("SELECT id, name FROM suppliers WHERE status = 'ACTIVE' ORDER BY name")
      : [];
    const orders = buyer
      ? await db.query<{
          id: number;
          order_no: string;
          payment_id: number | null;
          payment_status: string;
          payment_applicant: number;
          approver_role: UserRole;
          approver_user_id: number | null;
          quotes_json: string;
        }>(
          `SELECT p.*, s.name AS supplier, u.display_name AS applicant, vp.status AS payment_status, vp.payment_no,
       vp.applicant_id AS payment_applicant, vp.pay_reference, st.approver_role, st.approver_user_id, st.step_name
     FROM purchase_orders p JOIN suppliers s ON p.supplier_id = s.id JOIN users u ON u.id = p.applicant_id
     LEFT JOIN vendor_payments vp ON vp.id = p.payment_id
     LEFT JOIN approval_steps st ON st.biz_type = 'VENDOR_PAYMENT' AND st.biz_id = vp.id AND st.status = 'PENDING'
       AND st.step_order = vp.current_step
     WHERE p.hotel_id = ? ORDER BY p.id DESC`,
          [hotel]
        )
      : [];
    const lines = buyer
      ? await db.query<{ order_id: number }>(
          `SELECT l.*, i.name, i.sku, i.unit FROM purchase_lines l JOIN stock_items i ON l.item_id = i.id
     WHERE i.hotel_id = ? ORDER BY l.item_id`,
          [hotel]
        )
      : [];
    const visible = new Set([...orders.map((o) => o.order_no), ...cases.map((f) => f.case_no)]);
    const history = await db.query<{ reference_no: string }>(
      `SELECT h.*, u.display_name AS actor FROM operations_history h JOIN users u ON u.id = h.actor_id
     WHERE h.hotel_id = ? ORDER BY h.id DESC`,
      [hotel]
    );
    const purchases = [];
    for (const o of orders) {
      const canReview =
        !!o.approver_role &&
        (await canUserActOnStep(db, user, o.approver_role, hotel, o.payment_applicant, {
          approverUserId: o.approver_user_id,
          bizType: 'VENDOR_PAYMENT',
        }));
      purchases.push({
        ...o,
        canReview,
        quotes: JSON.parse(o.quotes_json),
        lines: lines.filter((l) => l.order_id === o.id),
      });
    }
    res.json({
      manager,
      buyer,
      today: todayStr(),
      items,
      movements,
      workers,
      suppliers,
      orders: purchases,
      cases: cases.map((f) => ({
        ...f,
        checks: JSON.parse(f.checklist_json),
        canOpenRepair: visible.has(f.linked_no),
        source_no: visible.has(String(f.source_no)) ? f.source_no : null,
      })),
      history: history.filter((h) => visible.has(h.reference_no)),
    });
  })
);

export default router;
