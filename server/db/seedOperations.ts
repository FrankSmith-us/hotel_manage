import { DbQueryRunner } from './adapter';
import { addDays } from '../src/utils/numbers';

// Only called as part of initial demo seeding. No bank transfers or payments are created.
export async function seedOperations(db: DbQueryRunner, hotel: number, users: Record<string, number>, ts: string) {
  const manager = users.mgr_sh;
  const supplier = await db.execute(
    `INSERT INTO suppliers (code, name, bank_name, bank_account, status, created_by, created_at, updated_at)
     VALUES ('YQ-DEMO-01','悦栖示例酒店用品供应商','演示账户','DEMO-ONLY','ACTIVE',?,?,?)`,
    [manager, ts, ts]
  );
  const stock = [
    ['LN-101', '纯棉浴巾', '布草', '条', 18, 25],
    ['CS-201', '一次性拖鞋', '客耗品', '双', 180, 80],
    ['EN-301', '暖白灯泡 9W', '工程备件', '只', 12, 6],
    ['CL-401', '中性清洁剂', '清洁用品', '瓶', 8, 10],
  ] as const;
  const ids: number[] = [];
  for (const [code, name, category, unit, qty, min] of stock) {
    const item = await db.execute(
      `INSERT INTO stock_items (hotel_id, sku, name, category, unit, quantity, minimum_qty, version_no)
       VALUES (?,?,?,?,?,?,?,1)`,
      [hotel, code, name, category, unit, qty, min]
    );
    ids.push(item.insertId);
    await db.execute(
      `INSERT INTO stock_movements (item_id, movement_type, delta_qty, balance_qty, remark, actor_id, created_at)
       VALUES (?, 'OPENING', ?, ?, '演示期初盘点', ?, ?)`,
      [item.insertId, qty, qty, manager, ts]
    );
  }
  const order = await db.execute(
    `INSERT INTO purchase_orders (order_no,hotel_id,supplier_id,applicant_id,status,purpose,quotes_json,amount,created_at)
     VALUES ('PO-DEMO-001',?,?,?,'PENDING','客房布草与清洁用品补库','[]',1580,?)`,
    [hotel, supplier.insertId, manager, ts]
  );
  await db.execute(
    `INSERT INTO purchase_lines (order_id,item_id,unit_price,quantity) VALUES (?,?,35,40),(?,?,18,10)`,
    [order.insertId, ids[0], order.insertId, ids[3]]
  );
  const today = ts.slice(0, 10);
  await db.execute(
    `INSERT INTO facility_cases (case_no,hotel_id,kind,location_name,description,priority,reporter_id,assignee_id,due_date,
     status,checklist_json,created_at,updated_at) VALUES
     ('QC-DEMO-001',?,'INSPECTION','六层客房 · 608','补齐客用毛巾并复核摆放','NORMAL',?,?,?,'FIX',?,?,?),
     ('WO-DEMO-001',?,'REPAIR','大堂 · 东侧走廊','走廊筒灯闪烁，请工程人员检修','URGENT',?,NULL,?,'OPEN','[]',?,?)`,
    [
      hotel,
      manager,
      users.staff_sh_hk,
      addDays(today, 1),
      JSON.stringify([
        { label: '卫浴消毒', pass: true },
        { label: '客用品齐全', pass: false },
      ]),
      ts,
      ts,
      hotel,
      users.staff_sh,
      today,
      ts,
      ts,
    ]
  );
  for (const [ref, action, actor] of [
    ['PO-DEMO-001', '提交采购', manager],
    ['QC-DEMO-001', '要求整改', manager],
    ['WO-DEMO-001', '报修', users.staff_sh],
  ]) {
    await db.execute(
      `INSERT INTO operations_history (hotel_id,reference_no,action_name,remark,actor_id,created_at) VALUES (?,?,?,'演示记录',?,?)`,
      [hotel, ref, action, actor, ts]
    );
  }
}
