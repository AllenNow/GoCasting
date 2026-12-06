const COST_KEYS = [
  'unit_price',
  'purchase_price',
  'unit_cost',
  'avg_cost',
  'cost',
  'cost_snapshot',
  'cost_total',
  'goods_cost',
  'allocated_cost',
  'total_cost',
  'received_cost',
  'received_extra',
  'repair_cost',
  'gross_profit',
  'profit',
  'profit_rate',
  'month_profit_rate',
  'margin',
  'roi',
  'avgCost',
  'costTotal',
  'stock_value',
  'total_value',
  'total_profit',
  'today_profit',
  'month_profit',
  'dropship_freight',
  'freight',
  'other_cost',
  'supplier_payable',
  'supplier_paid_amount',
  'supplier_payments',
  'refund_cost',
  'loss_amount',
  'return_cost',
  'order_profit',
  'gain_amount',
  'good_amount',
  'defect_amount',
  'credit_amount',
  'trade_in_credit',
  'parts_cost',
  'labor_cost',
  'source_unit_cost',
]

const COST_KEY_SET = {}
COST_KEYS.forEach((key) => {
  COST_KEY_SET[key] = true
})

function clone(value) {
  if (value === null || value === undefined) return value
  if (value instanceof Date) return value
  if (Array.isArray(value)) return value.map(clone)
  if (typeof value === 'object') {
    const out = {}
    Object.keys(value).forEach((key) => {
      out[key] = clone(value[key])
    })
    return out
  }
  return value
}

function stripCost(value) {
  if (value === null || value === undefined) return value
  if (Array.isArray(value)) return value.map(stripCost)
  if (value instanceof Date) return value
  if (typeof value === 'object') {
    const out = {}
    const keys = Object.keys(value)
    // 采购明细、库存流水等对象里 amount 属于成本金额；订单明细的 amount 是销售收入，需保留
    const costAmount = keys.some((key) => key === 'unit_price' || key === 'unit_cost')
    // 采购单与付款记录中的金额属于采购成本；销售订单的 paid_amount 是收入，不能误裁
    const isPurchase =
      keys.indexOf('supplier_id') >= 0 &&
      (keys.indexOf('pay_status') >= 0 ||
        (Array.isArray(value.items) && value.items.some((item) => item && item.unit_price !== undefined)))
    const isPayment = keys.indexOf('paid_at') >= 0 && keys.indexOf('account_name') >= 0 && keys.indexOf('type') < 0
    keys.forEach((key) => {
      if (COST_KEY_SET[key]) return
      if (key === 'amount' && (costAmount || isPayment)) return
      if (isPurchase && (key === 'goods_amount' || key === 'paid_amount' || key === 'payments')) return
      out[key] = stripCost(value[key])
    })
    return out
  }
  return value
}

/**
 * 服务端字段裁剪：仓库/客服角色不返回任何成本与利润字段。
 * 前端隐藏只是体验，安全边界在这里。
 */
function sanitize(data, role) {
  if (role !== 'warehouse' && role !== 'service') return data
  return stripCost(clone(data))
}

module.exports = { sanitize }
