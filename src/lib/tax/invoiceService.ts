import { PoolClient, Pool } from "pg";
import {
  calculateGstSplit,
  getStateGstCode,
  numberToWordsIndian,
  ItemGstBreakdown,
} from "./gstCalculator";

type Queryable = Pool | PoolClient;

export function getFinancialYearCode(date: Date = new Date()): string {
  const month = date.getMonth(); // 0 = Jan, 3 = April
  const year = date.getFullYear();
  if (month >= 3) {
    const nextYearShort = String(year + 1).slice(-2);
    return `${String(year).slice(-2)}-${nextYearShort}`;
  } else {
    const currentYearShort = String(year).slice(-2);
    return `${String(year - 1).slice(-2)}-${currentYearShort}`;
  }
}

export async function generateNextInvoiceNumber(
  client: Queryable,
  schema: string,
  prefix: string = "INV"
): Promise<{ invoiceNo: string; financialYear: string }> {
  const fy = getFinancialYearCode();
  const fyPattern = `${prefix}/${fy}/%`;

  const countRes = await client.query(
    `SELECT COUNT(*) FROM "${schema}".tax_invoices WHERE invoice_no LIKE $1`,
    [fyPattern]
  );
  const nextSeq = parseInt(countRes.rows[0]?.count || "0", 10) + 1;
  const seqPadded = String(nextSeq).padStart(6, "0");
  const invoiceNo = `${prefix}/${fy}/${seqPadded}`;

  return { invoiceNo, financialYear: fy };
}

export async function generateNextCreditNoteNumber(
  client: Queryable,
  schema: string,
  prefix: string = "CN"
): Promise<{ creditNoteNo: string; financialYear: string }> {
  const fy = getFinancialYearCode();
  const fyPattern = `${prefix}/${fy}/%`;

  const countRes = await client.query(
    `SELECT COUNT(*) FROM "${schema}".credit_notes WHERE credit_note_no LIKE $1`,
    [fyPattern]
  );
  const nextSeq = parseInt(countRes.rows[0]?.count || "0", 10) + 1;
  const seqPadded = String(nextSeq).padStart(6, "0");
  const creditNoteNo = `${prefix}/${fy}/${seqPadded}`;

  return { creditNoteNo, financialYear: fy };
}

function cleanStreetAddress(
  line1?: string | null,
  line2?: string | null,
  line3?: string | null,
  city?: string | null,
  name?: string | null
): string {
  let l1 = (line1 || "").trim();
  if (name && l1) {
    const cleanName = name.trim().toLowerCase();
    if (l1.toLowerCase().startsWith(cleanName)) {
      l1 = l1.substring(cleanName.length).replace(/^[,\s-]+/, "").trim();
    }
  }
  return [l1, line2, line3, city].filter(Boolean).map((s) => String(s).trim()).filter(Boolean).join(", ");
}

function formatPaymentMode(method?: string | null): string {
  if (!method) return "Prepaid";
  const m = method.toLowerCase();
  if (m === "cod") return "Cash on Delivery (COD)";
  if (m === "upi") return "Prepaid (UPI)";
  if (m === "card") return "Prepaid (Card)";
  if (m === "netbanking") return "Prepaid (Net Banking)";
  if (m === "wallet") return "Prepaid (Wallet)";
  return `Prepaid (${method.toUpperCase()})`;
}

function formatInvoiceDate(d?: string | Date | null): string {
  if (!d) return "-";
  const date = new Date(d);
  return isNaN(date.getTime())
    ? String(d)
    : date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

export async function generateTaxInvoiceForOrder(
  client: Queryable,
  schema: string,
  orderId: number
): Promise<any> {
  // Load Order with Customer & Address
  const orderRes = await client.query(
    `SELECT
       o.id, o.order_no, o.company_id, o.customer_id, o.total_amount, o.subtotal,
       o.tax_amount, o.shipping_fee, o.discount_amount, o.payment_method, o.created_at,
       ca.recipient_name, ca.address_line1, ca.address_line2, ca.address_line3, ca.city, ca.state, ca.pincode, ca.recipient_phone,
       ba.recipient_name AS billing_name, ba.address_line1 AS billing_line1, ba.address_line2 AS billing_line2,
       ba.address_line3 AS billing_line3, ba.city AS billing_city, ba.state AS billing_state, ba.pincode AS billing_pincode,
       ba.recipient_phone AS billing_phone,
       c.name AS customer_name, c.email AS customer_email, c.phone AS customer_phone,
       comp.company_name, comp.gst_number AS seller_gstin, comp.state AS seller_state, comp.address AS seller_address, comp.city AS seller_city
     FROM "${schema}".online_orders o
     LEFT JOIN "${schema}".customer_addresses ca ON ca.id = o.shipping_address_id
     LEFT JOIN "${schema}".customer_addresses ba ON ba.id = o.billing_address_id
     LEFT JOIN "${schema}".customers c ON c.id = o.customer_id
     LEFT JOIN public.companies comp ON comp.id = o.company_id
     WHERE o.id = $1`,
    [orderId]
  );

  if (orderRes.rowCount === 0) {
    throw new Error(`Order #${orderId} not found.`);
  }

  const order = orderRes.rows[0];
  const sellerState = order.seller_state || "Tamil Nadu";
  const buyerState = order.state || "Tamil Nadu";

  // Fetch Items with Variant Details
  const itemsRes = await client.query(
    `SELECT oi.id, oi.variant_id, oi.product_name, oi.hsn_no, oi.qty, oi.rate, oi.discount, oi.tax_amount, oi.line_total,
            pv.sku, pcl.color_name as color, pv.size
     FROM "${schema}".online_order_items oi
     LEFT JOIN "${schema}".product_variants pv ON pv.id = oi.variant_id
     LEFT JOIN "${schema}".product_colors pcl ON pcl.id = pv.color_id
     WHERE oi.order_id = $1
     ORDER BY oi.id ASC`,
    [orderId]
  );

  const rawSubtotal = Number(order.subtotal || 0);
  const gstSplit = calculateGstSplit(sellerState, buyerState, rawSubtotal, 5);

  const itemsJson: ItemGstBreakdown[] = itemsRes.rows.map((r) => {
    const qty = Number(r.qty || 1);
    const rate = Number(r.rate || 0);
    const discount = Number(r.discount || 0);
    const grossVal = Number((qty * rate).toFixed(2));
    const taxableVal = Math.max(0, Number((grossVal - discount).toFixed(2)));
    const itemGst = calculateGstSplit(sellerState, buyerState, taxableVal, 5);

    return {
      variantId: Number(r.variant_id || 0),
      productName: r.product_name,
      sku: r.sku || undefined,
      color: r.color || undefined,
      size: r.size || undefined,
      hsnCode: r.hsn_no || "5208", // standard textile/apparel HSN
      qty,
      rate,
      grossRate: rate,
      discount,
      taxableValue: taxableVal,
      taxRatePercent: 5,
      cgstAmount: itemGst.cgstAmount,
      sgstAmount: itemGst.sgstAmount,
      igstAmount: itemGst.igstAmount,
      totalTax: itemGst.totalTax,
      lineTotal: Number((taxableVal + itemGst.totalTax).toFixed(2)),
    };
  });

  const billingName = order.billing_name || order.customer_name || order.recipient_name || "Valued Customer";
  const billingStreet = cleanStreetAddress(
    order.billing_line1 || order.address_line1,
    order.billing_line2 || order.address_line2,
    order.billing_line3 || order.address_line3,
    order.billing_city || order.city,
    billingName
  );
  const billingState = order.billing_state || order.state || "Tamil Nadu";
  const billingPincode = order.billing_pincode || order.pincode || "";
  const billingPhone = order.billing_phone || order.customer_phone || order.recipient_phone || "";

  const shippingName = order.recipient_name || order.customer_name || "Valued Customer";
  const shippingStreet = cleanStreetAddress(
    order.address_line1,
    order.address_line2,
    order.address_line3,
    order.city,
    shippingName
  );
  const shippingState = order.state || "Tamil Nadu";
  const shippingPincode = order.pincode || "";
  const shippingPhone = order.recipient_phone || order.customer_phone || "";

  // Check if invoice already exists
  const existingRes = await client.query(
    `SELECT * FROM "${schema}".tax_invoices WHERE order_id = $1 LIMIT 1`,
    [orderId]
  );

  let invoiceRow: any;
  if (existingRes.rowCount && existingRes.rowCount > 0) {
    invoiceRow = existingRes.rows[0];
  } else {
    const { invoiceNo, financialYear } = await generateNextInvoiceNumber(client, schema);
    const insertRes = await client.query(
      `INSERT INTO "${schema}".tax_invoices (
         company_id, order_id, invoice_no, financial_year, invoice_date,
         customer_name, customer_gstin, billing_address, shipping_address,
         place_of_supply, state_code, is_interstate,
         subtotal, cgst_amount, sgst_amount, igst_amount, total_tax, total_amount,
         items, created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, NOW(), $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, NOW(), NOW())
       ON CONFLICT (order_id) DO UPDATE
       SET updated_at = NOW()
       RETURNING *`,
      [
        order.company_id,
        orderId,
        invoiceNo,
        financialYear,
        billingName,
        null, // Retail B2C customer GSTIN null
        billingStreet ? `${billingStreet}, ${billingState} - ${billingPincode}` : "Customer Address",
        shippingStreet ? `${shippingStreet}, ${shippingState} - ${shippingPincode}` : "Customer Address",
        gstSplit.placeOfSupply,
        gstSplit.stateCode,
        gstSplit.isInterstate,
        rawSubtotal,
        gstSplit.cgstAmount,
        gstSplit.sgstAmount,
        gstSplit.igstAmount,
        gstSplit.totalTax,
        Number(order.total_amount),
        JSON.stringify(itemsJson),
      ]
    );
    invoiceRow = insertRes.rows[0];
  }

  return {
    ...invoiceRow,
    order_no: order.order_no,
    order_date: order.created_at,
    payment_method: order.payment_method,
    shipping_fee: Number(order.shipping_fee || 0),
    discount_amount: Number(order.discount_amount || 0),
    billing_name: billingName,
    billing_street: billingStreet,
    billing_state: billingState,
    billing_pincode: billingPincode,
    billing_phone: billingPhone,
    shipping_name: shippingName,
    shipping_street: shippingStreet,
    shipping_state: shippingState,
    shipping_pincode: shippingPincode,
    shipping_phone: shippingPhone,
    customer_phone: order.customer_phone,
    items: itemsJson,
  };
}

export async function generateCreditNoteForReturn(
  client: Queryable,
  schema: string,
  returnId: number,
  orderId: number
): Promise<any> {
  const existingRes = await client.query(
    `SELECT * FROM "${schema}".credit_notes WHERE return_id = $1 LIMIT 1`,
    [returnId]
  );
  if (existingRes.rowCount && existingRes.rowCount > 0) {
    return existingRes.rows[0];
  }

  // Load Return & Invoice details
  const returnRes = await client.query(
    `SELECT r.*, ti.id AS invoice_id, ti.invoice_no, ti.is_interstate, ti.state_code, o.company_id
     FROM "${schema}".order_returns r
     JOIN "${schema}".online_orders o ON o.id = r.order_id
     LEFT JOIN "${schema}".tax_invoices ti ON ti.order_id = r.order_id
     WHERE r.id = $1`,
    [returnId]
  );

  if (returnRes.rowCount === 0) {
    throw new Error(`Return #${returnId} not found.`);
  }

  const ret = returnRes.rows[0];
  const { creditNoteNo } = await generateNextCreditNoteNumber(client, schema);

  const refundAmt = Number(ret.refund_amount || 0);
  const taxableAmt = Number((refundAmt / 1.05).toFixed(2));
  const taxAmt = Number((refundAmt - taxableAmt).toFixed(2));

  let cgst = 0;
  let sgst = 0;
  let igst = 0;

  if (ret.is_interstate) {
    igst = taxAmt;
  } else {
    cgst = Number((taxAmt / 2).toFixed(2));
    sgst = Number((taxAmt - cgst).toFixed(2));
  }

  const cnInsertRes = await client.query(
    `INSERT INTO "${schema}".credit_notes (
       company_id, order_id, return_id, invoice_id,
       credit_note_no, credit_note_date, original_invoice_no, reason,
       taxable_amount, cgst_amount, sgst_amount, igst_amount, total_amount,
       items, created_at
     )
     VALUES ($1, $2, $3, $4, $5, NOW(), $6, $7, $8, $9, $10, $11, $12, $13, NOW())
     RETURNING *`,
    [
      ret.company_id,
      orderId,
      returnId,
      ret.invoice_id || null,
      creditNoteNo,
      ret.invoice_no || `INV-REF-${orderId}`,
      ret.return_reason || "Customer Return",
      taxableAmt,
      cgst,
      sgst,
      igst,
      refundAmt,
      ret.items || "[]",
    ]
  );

  return cnInsertRes.rows[0];
}

export function renderInvoiceHtml(
  invoice: any,
  company: any,
  options?: { companySlug?: string; orderId?: number }
): string {
  const items: ItemGstBreakdown[] = Array.isArray(invoice.items) ? invoice.items : [];
  const wordsTotal = numberToWordsIndian(Number(invoice.total_amount || 0));
  const companySlug = options?.companySlug || "";
  const orderId = options?.orderId || invoice.order_id || "";
  const backUrl = companySlug
    ? (orderId ? `/${companySlug}/workspace/ecom-orders/${orderId}` : `/${companySlug}/workspace/ecom-orders`)
    : "/workspace/ecom-orders";

  const sellerName = company.company_name || "Noble Shoppers";
  const sellerAddress = [company.address, company.city, company.state, company.country].filter(Boolean).join(", ") || "Corporate Office, Chennai, Tamil Nadu";
  const sellerGstin = company.gst_number || "33AAAAA0000A1Z5";

  const orderNo = invoice.order_no || (invoice.order_id ? `ORD-${invoice.order_id}` : "-");
  const orderDate = formatInvoiceDate(invoice.order_date || invoice.invoice_date);
  const paymentMode = formatPaymentMode(invoice.payment_method);
  const invoiceNo = invoice.invoice_no || `INV-${orderId}`;
  const invoiceDate = formatInvoiceDate(invoice.invoice_date);
  const placeOfSupply = invoice.place_of_supply || "Tamil Nadu";
  const stateCode = invoice.state_code || "33";

  const billingName = invoice.billing_name || invoice.customer_name || "Valued Customer";
  const billingStreet = invoice.billing_street || invoice.billing_address || "Customer Address";
  const billingState = invoice.billing_state || placeOfSupply;
  const billingPincode = invoice.billing_pincode || "";
  const billingPhone = invoice.billing_phone || invoice.customer_phone || "";

  const shippingName = invoice.shipping_name || invoice.customer_name || "Valued Customer";
  const shippingStreet = invoice.shipping_street || invoice.shipping_address || "Customer Address";
  const shippingState = invoice.shipping_state || placeOfSupply;
  const shippingPincode = invoice.shipping_pincode || "";
  const shippingPhone = invoice.shipping_phone || invoice.customer_phone || "";

  const totalQty = items.reduce((acc, it) => acc + (Number(it.qty) || 0), 0);
  const totalDiscount = items.reduce((acc, it) => acc + (Number(it.discount) || 0), 0);
  const totalTaxable = items.reduce((acc, it) => acc + (Number(it.taxableValue) || 0), 0);
  const totalTax = items.reduce((acc, it) => acc + (Number(it.totalTax) || 0), 0);
  const totalLineTotal = items.reduce((acc, it) => acc + (Number(it.lineTotal) || 0), 0);

  const orderDiscount = Number(invoice.discount_amount || 0);
  const shippingFee = Number(invoice.shipping_fee || 0);
  const grandTotal = Number(invoice.total_amount || 0);

  // Exact paisa reconciliation
  const calculatedSum = totalTaxable - orderDiscount + totalTax + shippingFee;
  const roundOff = Number((grandTotal - calculatedSum).toFixed(2));

  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Tax Invoice - ${invoiceNo}</title>
  <style>
    @page {
      size: A4 portrait;
      margin: 8mm 10mm;
    }
    *, *::before, *::after {
      box-sizing: border-box;
    }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      font-size: 11px;
      line-height: 1.35;
      color: #111827;
      margin: 0;
      padding: 16px;
      background: #f8fafc;
    }
    .screen-controls {
      max-width: 780px;
      margin: 0 auto 12px auto;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .btn-back {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 12px;
      background: #ffffff;
      color: #374151;
      border: 1px solid #d1d5db;
      border-radius: 6px;
      font-size: 12px;
      font-weight: 500;
      text-decoration: none;
      cursor: pointer;
    }
    .btn-back:hover {
      background: #f3f4f6;
    }
    .btn-print {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 14px;
      background: #111827;
      color: #ffffff;
      border: none;
      border-radius: 6px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .btn-print:hover {
      background: #1f2937;
    }
    .invoice-card {
      max-width: 780px;
      margin: 0 auto;
      background: #ffffff;
      border: 1px solid #d1d5db;
      border-radius: 4px;
      padding: 18px 22px;
    }
    .header-table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 10px;
    }
    .header-table td {
      vertical-align: top;
      padding: 0;
    }
    .company-title {
      font-size: 16px;
      font-weight: 700;
      color: #111827;
      line-height: 1.2;
    }
    .company-sub {
      font-size: 10.5px;
      color: #4b5563;
      margin-top: 2px;
    }
    .invoice-title {
      font-size: 18px;
      font-weight: 800;
      letter-spacing: 0.5px;
      color: #111827;
      text-align: right;
      line-height: 1.1;
    }
    .invoice-subtitle {
      font-size: 10px;
      font-weight: 600;
      text-transform: uppercase;
      color: #6b7280;
      text-align: right;
      margin-top: 2px;
    }
    .meta-bar {
      width: 100%;
      border-collapse: collapse;
      border: 1px solid #e5e7eb;
      margin-bottom: 10px;
    }
    .meta-col {
      width: 50%;
      padding: 6px 10px;
      vertical-align: top;
      font-size: 10.5px;
    }
    .meta-col:first-child {
      border-right: 1px solid #e5e7eb;
    }
    .meta-item {
      display: flex;
      justify-content: space-between;
      margin-bottom: 2px;
    }
    .meta-label {
      color: #6b7280;
      font-weight: 500;
    }
    .meta-value {
      color: #111827;
      font-weight: 600;
    }
    .address-bar {
      width: 100%;
      border-collapse: collapse;
      border: 1px solid #e5e7eb;
      margin-bottom: 10px;
    }
    .address-col {
      width: 50%;
      padding: 6px 10px;
      vertical-align: top;
      font-size: 10.5px;
    }
    .address-col:first-child {
      border-right: 1px solid #e5e7eb;
    }
    .address-header {
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      color: #374151;
      margin-bottom: 4px;
      border-bottom: 1px solid #f3f4f6;
      padding-bottom: 2px;
    }
    .address-name {
      font-size: 11px;
      font-weight: 700;
      color: #111827;
    }
    .address-body {
      color: #4b5563;
      margin-top: 2px;
      line-height: 1.3;
    }
    .address-meta {
      color: #374151;
      margin-top: 3px;
      font-size: 10px;
    }
    .items-table {
      width: 100%;
      border-collapse: collapse;
      border: 1px solid #e5e7eb;
      margin-bottom: 10px;
    }
    .items-table th {
      background: #f9fafb;
      border: 1px solid #e5e7eb;
      padding: 5px 6px;
      font-size: 10px;
      font-weight: 700;
      color: #374151;
      text-transform: uppercase;
      letter-spacing: 0.2px;
    }
    .items-table td {
      border: 1px solid #e5e7eb;
      padding: 5px 6px;
      font-size: 10.5px;
      vertical-align: top;
    }
    .items-table tfoot td {
      background: #f9fafb;
      border: 1px solid #e5e7eb;
      padding: 5px 6px;
      font-size: 10.5px;
      font-weight: 700;
    }
    .product-title {
      font-weight: 700;
      color: #111827;
    }
    .product-variant {
      font-size: 9.5px;
      color: #4b5563;
      margin-top: 1px;
    }
    .tax-rate-sub {
      font-size: 8.5px;
      color: #6b7280;
      line-height: 1.1;
    }
    .text-center { text-align: center; }
    .text-right { text-align: right; }
    .text-left { text-align: left; }
    .font-bold { font-weight: 700; }
    .summary-container {
      width: 100%;
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      margin-bottom: 10px;
    }
    .words-block {
      flex: 1;
      border: 1px solid #e5e7eb;
      padding: 8px 10px;
      border-radius: 4px;
      font-size: 10.5px;
      background: #fafafa;
    }
    .words-title {
      font-weight: 700;
      font-size: 10px;
      text-transform: uppercase;
      color: #6b7280;
      margin-bottom: 2px;
    }
    .words-text {
      font-weight: 600;
      color: #111827;
      line-height: 1.3;
    }
    .summary-table {
      width: 320px;
      border-collapse: collapse;
      border: 1px solid #e5e7eb;
    }
    .summary-table td {
      padding: 4px 8px;
      font-size: 10.5px;
      border-bottom: 1px solid #f3f4f6;
    }
    .summary-table tr:last-child td {
      border-bottom: none;
    }
    .summary-table tr.grand-total td {
      border-top: 1px solid #111827;
      border-bottom: 1px solid #111827;
      background: #f9fafb;
      font-size: 12px;
      font-weight: 800;
    }
    .invoice-footer {
      border-top: 1px solid #e5e7eb;
      padding-top: 8px;
      margin-top: 6px;
      font-size: 9.5px;
      color: #6b7280;
      text-align: center;
      line-height: 1.4;
    }
    @media print {
      body {
        padding: 0 !important;
        margin: 0 !important;
        background: #ffffff !important;
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
      }
      .screen-controls, .no-print, .print\\:hidden {
        display: none !important;
      }
      .invoice-card {
        border: none !important;
        padding: 0 !important;
        max-width: 100% !important;
        margin: 0 !important;
        box-shadow: none !important;
      }
    }
  </style>
</head>
<body>
  <div class="screen-controls no-print print:hidden">
   
    <button onclick="window.print()" class="btn-print">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px;">
        <polyline points="6 9 6 2 18 2 18 9"></polyline>
        <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path>
        <rect x="6" y="14" width="12" height="8"></rect>
      </svg>
      Print / Save as PDF
    </button>
  </div>

  <div class="invoice-card">
    <table class="header-table">
      <tr>
        <td style="width: 60%;">
          <div class="company-title">${sellerName}</div>
          <div class="company-sub">${sellerAddress}</div>
          <div class="company-sub" style="font-weight: 600; margin-top: 3px;">GSTIN: ${sellerGstin}</div>
        </td>
        <td style="width: 40%; text-align: right;">
          <div class="invoice-title">TAX INVOICE</div>
          <div class="invoice-subtitle">Original For Recipient</div>
        </td>
      </tr>
    </table>

    <table class="meta-bar">
      <tr>
        <td class="meta-col">
          <div class="meta-item"><span class="meta-label">Order Number:</span> <span class="meta-value">${orderNo}</span></div>
          <div class="meta-item"><span class="meta-label">Order Date:</span> <span class="meta-value">${orderDate}</span></div>
          <div class="meta-item"><span class="meta-label">Payment Mode:</span> <span class="meta-value">${paymentMode}</span></div>
        </td>
        <td class="meta-col">
          <div class="meta-item"><span class="meta-label">Invoice Number:</span> <span class="meta-value">${invoiceNo}</span></div>
          <div class="meta-item"><span class="meta-label">Invoice Date:</span> <span class="meta-value">${invoiceDate}</span></div>
          <div class="meta-item"><span class="meta-label">Place of Supply:</span> <span class="meta-value">${placeOfSupply} (${stateCode})</span></div>
        </td>
      </tr>
    </table>

    <table class="address-bar">
      <tr>
        <td class="address-col">
          <div class="address-header">BILL TO</div>
          <div class="address-name">${billingName}</div>
          <div class="address-body">
            ${billingStreet || "Address on File"}<br/>
            ${billingState}${billingPincode ? ` - ${billingPincode}` : ""}
          </div>
          <div class="address-meta">
            ${billingPhone ? `Phone: ${billingPhone}<br/>` : ""}
            GSTIN/UIN: <em>${invoice.customer_gstin || "Unregistered (B2C)"}</em>
          </div>
        </td>
        <td class="address-col">
          <div class="address-header">SHIP TO</div>
          <div class="address-name">${shippingName}</div>
          <div class="address-body">
            ${shippingStreet || "Address on File"}<br/>
            ${shippingState}${shippingPincode ? ` - ${shippingPincode}` : ""}
          </div>
          <div class="address-meta">
            ${shippingPhone ? `Phone: ${shippingPhone}` : ""}
          </div>
        </td>
      </tr>
    </table>

    <table class="items-table">
      <thead>
        <tr>
          <th style="width: 28px;" class="text-center">SN.</th>
          <th>Description</th>
          <th style="width: 55px;" class="text-center">HSN</th>
          <th style="width: 36px;" class="text-center">Qty.</th>
          <th style="width: 75px;" class="text-right">Gross Rate (Rs.)</th>
          <th style="width: 65px;" class="text-right">Discount (Rs.)</th>
          <th style="width: 80px;" class="text-right">Taxable Value (Rs.)</th>
          <th style="width: 95px;" class="text-right">Tax (Rs.)</th>
          <th style="width: 80px;" class="text-right">Total (Rs.)</th>
        </tr>
      </thead>
      <tbody>
        ${items.map((it, idx) => {
    const variantParts: string[] = [];
    if (it.color) variantParts.push(`Color: ${it.color}`);
    if (it.size) variantParts.push(`Size: ${it.size}`);
    const variantStr = variantParts.length > 0 ? variantParts.join(" | ") : "";
    const grossRate = Number(it.grossRate || it.rate || 0);
    const discount = Number(it.discount || 0);
    const taxableVal = Number(it.taxableValue || 0);
    const lineTax = Number(it.totalTax || 0);
    const lineTot = Number(it.lineTotal || 0);

    return `
          <tr>
            <td class="text-center">${idx + 1}</td>
            <td>
              <div class="product-title">${it.productName}</div>
              ${variantStr ? `<div class="product-variant">${variantStr}</div>` : ""}
            </td>
            <td class="text-center">${it.hsnCode || "5208"}</td>
            <td class="text-center">${it.qty}</td>
            <td class="text-right">Rs. ${grossRate.toFixed(2)}</td>
            <td class="text-right">${discount > 0 ? `Rs. ${discount.toFixed(2)}` : "-"}</td>
            <td class="text-right">Rs. ${taxableVal.toFixed(2)}</td>
            <td class="text-right">
              Rs. ${lineTax.toFixed(2)}
              <div class="tax-rate-sub">${invoice.is_interstate ? `(IGST ${it.taxRatePercent}%)` : `(CGST ${it.taxRatePercent / 2}% + SGST ${it.taxRatePercent / 2}%)`}</div>
            </td>
            <td class="text-right font-bold">Rs. ${lineTot.toFixed(2)}</td>
          </tr>`;
  }).join("")}
      </tbody>
      <tfoot>
        <tr>
          <td colspan="3" class="text-right font-bold">Total</td>
          <td class="text-center font-bold">${totalQty}</td>
          <td></td>
          <td class="text-right font-bold">${totalDiscount > 0 ? `Rs. ${totalDiscount.toFixed(2)}` : "-"}</td>
          <td class="text-right font-bold">Rs. ${totalTaxable.toFixed(2)}</td>
          <td class="text-right font-bold">Rs. ${totalTax.toFixed(2)}</td>
          <td class="text-right font-bold">Rs. ${totalLineTotal.toFixed(2)}</td>
        </tr>
      </tfoot>
    </table>

    <div class="summary-container">
      <div class="words-block">
        <div class="words-title">Amount in Words</div>
        <div class="words-text">${wordsTotal}</div>
      </div>

      <table class="summary-table">
        <tr>
          <td>Taxable Amount:</td>
          <td class="text-right">Rs. ${totalTaxable.toFixed(2)}</td>
        </tr>
        ${orderDiscount > 0 ? `
        <tr>
          <td>Discount:</td>
          <td class="text-right">-Rs. ${orderDiscount.toFixed(2)}</td>
        </tr>` : ""}
        ${invoice.is_interstate ? `
        <tr>
          <td>Integrated Tax (IGST 5%):</td>
          <td class="text-right">Rs. ${Number(invoice.igst_amount || totalTax).toFixed(2)}</td>
        </tr>` : `
        <tr>
          <td>Central Tax (CGST 2.5%):</td>
          <td class="text-right">Rs. ${Number(invoice.cgst_amount || (totalTax / 2)).toFixed(2)}</td>
        </tr>
        <tr>
          <td>State Tax (SGST 2.5%):</td>
          <td class="text-right">Rs. ${Number(invoice.sgst_amount || (totalTax / 2)).toFixed(2)}</td>
        </tr>`}
        ${shippingFee > 0 ? `
        <tr>
          <td>Shipping / Delivery Charges:</td>
          <td class="text-right">Rs. ${shippingFee.toFixed(2)}</td>
        </tr>` : ""}
        ${Math.abs(roundOff) >= 0.01 ? `
        <tr>
          <td>Round Off:</td>
          <td class="text-right">${roundOff > 0 ? "+" : ""}Rs. ${roundOff.toFixed(2)}</td>
        </tr>` : ""}
        <tr class="grand-total">
          <td>Total Invoice Value:</td>
          <td class="text-right">Rs. ${grandTotal.toFixed(2)}</td>
        </tr>
      </table>
    </div>

    <div class="invoice-footer">
      <div>Whether tax is payable under reverse charge: <strong>No</strong></div>
      <div>This is a computer-generated invoice and does not require a physical signature.</div>
    </div>
  </div>
</body>
</html>
  `.trim();
}

