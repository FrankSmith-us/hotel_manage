export const titles = {
  purchases: '采购管理',
  inventory: '库存管理',
  inspections: '门店巡检',
  repairs: '工程维修',
};
export type Mode = keyof typeof titles;
export interface Item {
  id: number;
  name: string;
  sku: string;
  unit: string;
  category: string;
  minimum_qty: number;
  quantity: number;
  version_no: number;
}
export interface Purchase {
  id: number;
  order_no: string;
  supplier_id: number;
  supplier: string;
  applicant_id: number;
  applicant: string;
  purpose: string;
  status: string;
  amount: number;
  created_at: string;
  payment_id: number | null;
  payment_status: string;
  payment_no: string;
  payment_applicant: number;
  pay_reference: string;
  canReview: boolean;
  step_name: string;
  lines: {
    item_id: number;
    name: string;
    sku: string;
    unit: string;
    unit_price: number;
    quantity: number;
    received: number;
  }[];
  quotes: { name: string; amount: number }[];
}
export interface Ticket {
  id: number;
  case_no: string;
  kind: string;
  reporter_id: number;
  reporter: string;
  assignee_id: number;
  assignee: string;
  location_name: string;
  description: string;
  priority: string;
  due_date: string;
  created_at: string;
  status: string;
  repair_cost: number;
  canOpenRepair: boolean;
  linked_no: string;
  linked_status: string;
  source_no: string;
  checks: { label: string; pass: boolean }[];
}
export interface Operations {
  manager: boolean;
  buyer: boolean;
  today: string;
  items: Item[];
  orders: Purchase[];
  cases: Ticket[];
  suppliers: { id: number; name: string }[];
  workers: { id: number; name: string; position: string }[];
  movements: {
    id: number;
    item_id: number;
    name: string;
    unit: string;
    sku: string;
    movement_type: string;
    delta_qty: number;
    balance_qty: number;
    reference_no: string;
    remark: string;
    actor: string;
    created_at: string;
  }[];
  history: {
    id: number;
    reference_no: string;
    actor: string;
    action_name: string;
    remark: string;
    created_at: string;
  }[];
}
export const actions = {
  ITEM: '新增物资',
  SUPPLIER: '新增供应商',
  ORDER: '申请采购',
  APPROVE: '批准采购',
  REJECT: '驳回采购',
  CANCEL: '撤回采购',
  RECEIVE: '验收入库',
  PAY_REQUEST: '申请对公付款',
  PAY_APPROVE: '批准付款',
  PAY_REJECT: '驳回付款',
  PAY: '登记付款',
  ISSUE: '领用出库',
  RETURN: '退回入库',
  LOSS: '登记损耗',
  MINIMUM: '调整预警',
  COUNT: '库存盘点',
  INSPECT: '登记巡检',
  REPORT: '发起报修',
  ASSIGN: '指派人员',
  START: '开始维修',
  MATERIAL: '维修领料',
  FINISH: '提交验收',
  ACCEPT: '验收通过',
  REWORK: '退回返工',
  REPAIR: '转维修工单',
  CANCEL_CASE: '取消报修',
};
export type Action = keyof typeof actions;
export interface Dialog {
  action: Action;
  item?: Item;
  order?: Purchase;
  ticket?: Ticket;
}
export const labels: Record<string, string> = {
  PENDING: '待审批',
  REJECTED: '已驳回',
  CANCELLED: '已撤销',
  APPROVED: '待验收',
  PARTIAL: '部分到货',
  RECEIVED: '已入库',
  PENDING_APPROVAL: '付款审批中',
  PAID: '已付款',
  OPEN: '待派工',
  ASSIGNED: '待接单',
  WORKING: '维修中',
  REVIEW: '待复核',
  FIX: '待整改',
  PASSED: '巡检合格',
  CLOSED: '已验收',
  OPENING: '期初',
  RECEIPT: '采购入库',
  REPAIR: '维修领料',
  MINIMUM: '预警调整',
  COUNT: '盘点',
  LOSS: '损耗',
  RETURN: '退回',
  ISSUE: '领用',
};
