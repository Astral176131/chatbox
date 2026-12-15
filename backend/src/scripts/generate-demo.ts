import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';

/**
 * Seeded Reproducible Medium DEMO Dataset Generator (G4-6):
 * - 4 Centres: Noida (NOIDA), Gurugram (GURUGRAM), Delhi (DELHI), Lucknow (LUCKNOW)
 * - 6 months up to DEMO_AS_OF_DATE (default 2026-12-15)
 * - ~120 products across ACTIVITY, GAME, FOOD, RETAIL, PACKAGE, MEMBERSHIP
 * - ~5,000 synthetic customers (clearly fake phone block +9198100xxxxx)
 * - ~50,000 orders + order_lines, plus shifts/tills, party/bookings (including Saturday parties!),
 *   memberships (active, expired, expiring soon), inventory (including low stock items),
 *   activity_admissions, voids and refunds.
 * - Writes CSV and XLSX files to C:\chatbox-data\imports\demo_v1\ so they go through the EXACT
 *   same staging importer as real data!
 */

class Mulberry32 {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0;
  }
  next(): number {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(min: number, maxInclusive: number): number {
    return Math.floor(this.next() * (maxInclusive - min + 1)) + min;
  }
  pick<T>(arr: readonly T[]): T {
    return arr[Math.floor(this.next() * arr.length)];
  }
}

function addDaysIso(ymd: string, delta: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta, 12, 0, 0));
  return dt.toISOString().slice(0, 10);
}

function getDayOfWeek(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).getUTCDay();
}

function csvEscape(v: unknown): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function writeCsv(filePath: string, headers: string[], rows: Array<Array<unknown>>): void {
  const out = fs.createWriteStream(filePath, { encoding: 'utf8' });
  out.write(headers.join(',') + '\n');
  for (const r of rows) {
    out.write(r.map(csvEscape).join(',') + '\n');
  }
  out.end();
}

export async function generateDemoFiles(): Promise<string> {
  const dataDir = process.env.CHATBOX_DATA_DIR || 'C:\\chatbox-data';
  const asOfDate = process.env.DEMO_AS_OF_DATE || '2026-12-15';
  const outDir = path.join(dataDir, 'imports', 'demo_v1');
  fs.mkdirSync(outDir, { recursive: true });

  const rng = new Mulberry32(20261215);

  console.log(`[demo:generate] Generating seeded Medium DEMO dataset (as-of ${asOfDate}) into ${outDir}...`);

  // 1. Centres (XLSX to test ExcelJS importer path!)
  const centres = [
    { code: 'NOIDA', name: 'Noida Sector 38A Arena', city: 'Noida', timezone: 'Asia/Kolkata', legal_entity: 'FunJump North Pvt Ltd', weight: 1.32 },
    { code: 'GURUGRAM', name: 'Gurugram CyberHub Arena', city: 'Gurugram', timezone: 'Asia/Kolkata', legal_entity: 'FunJump Haryana Pvt Ltd', weight: 1.18 },
    { code: 'DELHI', name: 'Delhi Vasant Kunj Arena', city: 'Delhi', timezone: 'Asia/Kolkata', legal_entity: 'FunJump North Pvt Ltd', weight: 1.05 },
    { code: 'LUCKNOW', name: 'Lucknow Gomti Nagar Arena', city: 'Lucknow', timezone: 'Asia/Kolkata', legal_entity: 'FunJump UP Pvt Ltd', weight: 0.75 },
  ];

  // 2. 120 Products (XLSX)
  const productSpecs: Array<{ category: string; type: string; outlet: string; baseNames: string[]; minP: number; maxP: number }> = [
    {
      category: 'Trampoline Jump',
      type: 'ACTIVITY',
      outlet: 'FRONT_DESK',
      baseNames: ['60 Min Freestyle Jump', '90 Min Mega Jump', '120 Min Pro Jump', 'Toddler Soft Play 60m', 'Ninja Course Pass', 'Slam Dunk & Dodgeball Add-on'],
      minP: 550,
      maxP: 1350,
    },
    {
      category: 'Arcade & VR',
      type: 'GAME',
      outlet: 'ARCADE_DESK',
      baseNames: ['Arcade Recharge 500', 'Arcade Recharge 1000', 'VR Coaster Ride', 'VR Zombie Arena', 'Bowling Single Game', 'Bumper Cars Token'],
      minP: 250,
      maxP: 1500,
    },
    {
      category: 'Cafe Food & Beverage',
      type: 'FOOD',
      outlet: 'CAFE_MAIN',
      baseNames: ['Margherita Pizza', 'Farmhouse Pizza', 'Peri Peri Fries', 'Cheese Nachos', 'Veg Club Sandwich', 'Cold Coffee Frappe', 'Mojito Cooler', 'Choco Lava Cake'],
      minP: 140,
      maxP: 480,
    },
    {
      category: 'Retail & Grip Socks',
      type: 'RETAIL',
      outlet: 'FRONT_DESK',
      baseNames: ['Anti-Skid Grip Socks S', 'Anti-Skid Grip Socks M', 'Anti-Skid Grip Socks L', 'Neon Wristband Merch', 'Branded Sipper Bottle', 'Plush Mascot Prize'],
      minP: 120,
      maxP: 599,
    },
    {
      category: 'Party & Combo Packages',
      type: 'PACKAGE',
      outlet: 'PARTY_DESK',
      baseNames: ['Classic Birthday Bash (per child)', 'Gold Trampoline + Arcade Party', 'Platinum VIP Hall Party', 'School Excursion Group Pack'],
      minP: 1100,
      maxP: 2200,
    },
  ];

  const products: Array<{ sku: string; name: string; category: string; product_type: string; outlet_code: string; unit_price: number; active: boolean }> = [];
  let skuCounter = 1;
  while (products.length < 120) {
    for (const spec of productSpecs) {
      for (const base of spec.baseNames) {
        if (products.length >= 120) break;
        const variantIdx = Math.ceil(skuCounter / 30);
        const suffix = variantIdx > 1 ? ` v${variantIdx}` : '';
        const sku = `SKU-${String(skuCounter).padStart(4, '0')}`;
        const price = Math.round(rng.int(spec.minP, spec.maxP) / 10) * 10;
        products.push({
          sku,
          name: `${base}${suffix}`,
          category: spec.category,
          product_type: spec.type,
          outlet_code: spec.outlet,
          unit_price: price,
          active: true,
        });
        skuCounter++;
      }
    }
  }

  // Write Centres + Products + Inventory into an XLSX workbook (`master_catalogue.xlsx`) to test multi-sheet ExcelJS import
  const wb = new ExcelJS.Workbook();
  const wsCentres = wb.addWorksheet('Centres');
  wsCentres.addRow(['code', 'name', 'city', 'timezone', 'legal_entity']);
  centres.forEach((c) => wsCentres.addRow([c.code, c.name, c.city, c.timezone, c.legal_entity]));

  const wsProducts = wb.addWorksheet('Products');
  wsProducts.addRow(['sku', 'name', 'category', 'product_type', 'outlet_code', 'unit_price', 'active']);
  products.forEach((p) => wsProducts.addRow([p.sku, p.name, p.category, p.product_type, p.outlet_code, p.unit_price, p.active]));

  const wsInventory = wb.addWorksheet('Inventory');
  wsInventory.addRow(['centre_code', 'sku', 'qty_on_hand', 'reorder_level', 'as_of_date']);
  const stockableProducts = products.filter((p) => p.product_type === 'RETAIL' || p.product_type === 'FOOD').slice(0, 32);
  for (const c of centres) {
    stockableProducts.forEach((p, idx) => {
      const reorder = p.name.includes('Grip Socks') ? 150 : 40;
      // Deterministically place 3-4 items per centre below reorder level for low-stock queries!
      const isLow = (idx + c.code.length) % 7 === 0;
      const qty = isLow ? Math.max(4, Math.floor(reorder * 0.35)) : rng.int(reorder + 20, reorder * 4);
      wsInventory.addRow([c.code, p.sku, qty, reorder, asOfDate]);
    });
  }
  await wb.xlsx.writeFile(path.join(outDir, 'master_catalogue.xlsx'));

  // 3. 5,000 Synthetic Customers (fake phone block 9810000001..9810005000)
  const firstNames = ['Aarav', 'Priya', 'Rohan', 'Ananya', 'Kabir', 'Ishita', 'Vivaan', 'Diya', 'Aditya', 'Meera', 'Arjun', 'Kavya', 'Siddharth', 'Neha', 'Rahul', 'Pooja', 'Vikram', 'Sneha', 'Karan', 'Riya'];
  const lastNames = ['Sharma', 'Verma', 'Mehta', 'Gupta', 'Singh', 'Kapoor', 'Joshi', 'Malhotra', 'Agarwal', 'Bhatia', 'Nair', 'Reddy', 'Chopra', 'Khanna', 'bansal'];
  const customerRows: Array<Array<unknown>> = [];
  const customerCodes: string[] = [];

  for (let i = 1; i <= 5000; i++) {
    const code = `CUST-${String(i).padStart(5, '0')}`;
    customerCodes.push(code);
    // Guarantee well-known named customers for deterministic lookup tests (9810000123 -> Aarav Sharma, 9810000456 -> Priya Verma, 9810000555 -> Kabir Singh, 9810000789 -> Rohan Mehta)
    let fullName = `${rng.pick(firstNames)} ${rng.pick(lastNames)}`;
    if (i === 123) fullName = 'Aarav Sharma';
    if (i === 456) fullName = 'Priya Verma';
    if (i === 555) fullName = 'Kabir Singh';
    if (i === 789) fullName = 'Rohan Mehta';
    if (i === 234) fullName = 'Ananya Gupta';

    const phone = `98100${String(i).padStart(5, '0')}`;
    const email = `demo.guest${i}@example.invalid`;
    const homeCentre = centres[i % centres.length].code;
    const createdDate = addDaysIso(asOfDate, -rng.int(10, 360));
    customerRows.push([code, fullName, phone, email, homeCentre, createdDate]);
  }
  writeCsv(
    path.join(outDir, 'customers.csv'),
    ['customer_code', 'full_name', 'phone', 'email', 'home_centre_code', 'created_date'],
    customerRows
  );

  // 4. Memberships (~900 rows across centres: ACTIVE, EXPIRED, plus expiring within 14 days)
  const plans = [
    { plan: 'Monthly Unlimited Jump', tier: 'SILVER', price: 2999, visits: 12 },
    { plan: 'Quarterly Family Fun Pass', tier: 'GOLD', price: 6999, visits: 30 },
    { plan: 'Annual VIP All-Access', tier: 'PLATINUM', price: 14999, visits: 90 },
  ];
  const membershipRows: Array<Array<unknown>> = [];
  const mustHaveMembers = [123, 456, 555, 789, 234];
  for (let m = 1; m <= 900; m++) {
    const custIdx = m <= mustHaveMembers.length ? mustHaveMembers[m - 1] : rng.int(1, 5000);
    const custCode = `CUST-${String(custIdx).padStart(5, '0')}`;
    const centreCode = centres[(custIdx + m) % centres.length].code;
    const pl = plans[m % plans.length];

    let startOffset = -rng.int(5, 160);
    let endOffset = rng.int(15, 120);
    let status = 'ACTIVE';
    if (m % 6 === 0 && m > 5) {
      // Expiring within next 1..14 days!
      startOffset = -75;
      endOffset = rng.int(1, 13);
      status = 'ACTIVE';
    } else if (m % 5 === 0 && m > 5) {
      startOffset = -160;
      endOffset = -rng.int(2, 45);
      status = 'EXPIRED';
    }

    const startDate = addDaysIso(asOfDate, startOffset);
    const endDate = addDaysIso(asOfDate, endOffset);
    const visitsLeft = status === 'ACTIVE' ? rng.int(2, pl.visits) : 0;
    membershipRows.push([
      `MEM-${String(m).padStart(5, '0')}`,
      custCode,
      centreCode,
      pl.plan,
      pl.tier,
      startDate,
      endDate,
      status,
      pl.price,
      visitsLeft,
    ]);
  }
  writeCsv(
    path.join(outDir, 'memberships.csv'),
    ['membership_code', 'customer_code', 'centre_code', 'plan_name', 'tier_name', 'start_date', 'end_date', 'status', 'price_paid', 'balance_visits'],
    membershipRows
  );

  // 5. Shifts, 50,000 Orders & Order Lines over 180 days up to asOfDate (plus upcoming 14 days for bookings/parties)
  const shiftRows: Array<Array<unknown>> = [];
  const orderRows: Array<Array<unknown>> = [];
  const orderLineRows: Array<Array<unknown>> = [];
  const admissionRows: Array<Array<unknown>> = [];
  const bookingRows: Array<Array<unknown>> = [];

  // Named staff codes per centre so role-scoped DEMO accounts map 1-to-1 to their own shifts/events/admissions!
  const staffByCentre: Record<string, { cashier: string; cafe: string; crm: string; activity: string }> = {
    NOIDA: { cashier: 'STF-NOIDA-CASH1', cafe: 'STF-NOIDA-CAFE1', crm: 'STF-NOIDA-CRM1', activity: 'STF-NOIDA-ACT1' },
    GURUGRAM: { cashier: 'STF-GGN-CASH1', cafe: 'STF-GGN-CAFE1', crm: 'STF-GGN-CRM1', activity: 'STF-GGN-ACT1' },
    DELHI: { cashier: 'STF-DEL-CASH1', cafe: 'STF-DEL-CAFE1', crm: 'STF-DEL-CRM1', activity: 'STF-DEL-ACT1' },
    LUCKNOW: { cashier: 'STF-LKO-CASH1', cafe: 'STF-LKO-CAFE1', crm: 'STF-LKO-CRM1', activity: 'STF-LKO-ACT1' },
  };

  const daysCount = 180; // 6 months
  const startHistoryDate = addDaysIso(asOfDate, -(daysCount - 1));
  const channels = ['COUNTER', 'KIOSK', 'PORTAL', 'CAFE'] as const;
  const payModes = ['UPI', 'CARD_REF', 'CASH', 'WALLET'] as const;

  // Compute daily weights so total orders hits ~50,000 with realistic weekend spikes
  const dayCentrePlan: Array<{ ymd: string; centre: (typeof centres)[number]; targetOrders: number }> = [];
  let weightSum = 0;
  for (let d = 0; d < daysCount; d++) {
    const ymd = addDaysIso(startHistoryDate, d);
    const dow = getDayOfWeek(ymd);
    const weekendBoost = dow === 0 || dow === 6 ? 1.85 : dow === 5 ? 1.25 : 0.82;
    for (const c of centres) {
      const w = weekendBoost * c.weight;
      weightSum += w;
      dayCentrePlan.push({ ymd, centre: c, targetOrders: w });
    }
  }

  const totalTargetOrders = 50000;
  let orderSeq = 1;
  let admSeq = 1;

  for (const slot of dayCentrePlan) {
    const count = Math.max(12, Math.round((slot.targetOrders / weightSum) * totalTargetOrders));
    const cCode = slot.centre.code;
    const stf = staffByCentre[cCode];
    const isToday = slot.ymd === asOfDate;

    // Create 2 shifts per centre per day: Till 1 (Front Desk Cashier) and Cafe Till (Cafe Staff)
    const cashShiftCode = `SHF-${cCode}-${slot.ymd.replace(/-/g, '')}-T1`;
    const cafeShiftCode = `SHF-${cCode}-${slot.ymd.replace(/-/g, '')}-CF`;

    let cashExpected = 5000;
    let cafeExpected = 2500;

    for (let k = 0; k < count; k++) {
      const ordCode = `ORD-${String(orderSeq++).padStart(6, '0')}`;
      const ch = rng.pick(channels);
      const isCafe = ch === 'CAFE';
      const outlet = isCafe ? 'CAFE_MAIN' : 'FRONT_DESK';
      const shiftCode = isCafe ? cafeShiftCode : cashShiftCode;
      const staffCode = isCafe ? stf.cafe : ch === 'COUNTER' ? stf.cashier : 'SYSTEM_SELF_SVC';
      const payMode = ch === 'KIOSK' || ch === 'PORTAL' ? (rng.next() < 0.7 ? 'UPI' : 'CARD_REF') : rng.pick(payModes);

      const rStatus = rng.next();
      const status = rStatus < 0.955 ? 'COMPLETED' : rStatus < 0.982 ? 'VOID' : 'REFUNDED';
      const voidReason = status === 'VOID' ? 'Duplicate punch / guest slot change before entry' : '';

      const lineCount = rng.int(1, 2);
      let gross = 0;
      let disc = 0;
      let tax = 0;
      let net = 0;

      for (let l = 0; l < lineCount; l++) {
        const pool = isCafe
          ? products.filter((p) => p.product_type === 'FOOD')
          : products.filter((p) => p.product_type !== 'FOOD');
        const prod = rng.pick(pool);
        const qty = rng.int(1, 3);
        const lineGross = prod.unit_price * qty;
        const lineDisc = rng.next() < 0.12 ? Math.round(lineGross * 0.1) : 0;
        const taxable = lineGross - lineDisc;
        const lineTax = Number((taxable * 0.18).toFixed(2));
        const lineNet = Number((taxable + lineTax).toFixed(2));

        gross += lineGross;
        disc += lineDisc;
        tax += lineTax;
        net += lineNet;

        orderLineRows.push([ordCode, prod.sku, qty, prod.unit_price, lineDisc, lineTax, lineNet]);
      }

      if (status === 'COMPLETED' && payMode === 'CASH') {
        if (isCafe) cafeExpected += net;
        else cashExpected += net;
      }

      const hour = rng.int(10, 21);
      const min = rng.int(0, 59);
      const ts = `${slot.ymd}T${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}:00+05:30`;
      const custCode = rng.next() < 0.65 ? rng.pick(customerCodes) : '';

      orderRows.push([
        ordCode,
        cCode,
        slot.ymd,
        ts,
        ch,
        outlet,
        shiftCode,
        staffCode,
        custCode,
        payMode,
        status,
        gross.toFixed(2),
        disc.toFixed(2),
        tax.toFixed(2),
        net.toFixed(2),
        voidReason,
      ]);
    }

    const cashVariance = !isToday && rng.next() < 0.15 ? rng.pick([-100, -50, 50, 120]) : 0;
    shiftRows.push([
      cashShiftCode,
      cCode,
      slot.ymd,
      'TILL-01',
      'FRONT_DESK',
      stf.cashier,
      '5000.00',
      cashExpected.toFixed(2),
      isToday ? '' : (cashExpected + cashVariance).toFixed(2),
      isToday ? '' : cashVariance.toFixed(2),
      `${slot.ymd}T09:45:00+05:30`,
      isToday ? '' : `${slot.ymd}T22:15:00+05:30`,
      isToday ? 'OPEN' : 'CLOSED',
    ]);

    shiftRows.push([
      cafeShiftCode,
      cCode,
      slot.ymd,
      'TILL-CAFE-01',
      'CAFE_MAIN',
      stf.cafe,
      '2500.00',
      cafeExpected.toFixed(2),
      isToday ? '' : cafeExpected.toFixed(2),
      isToday ? '' : '0.00',
      `${slot.ymd}T10:00:00+05:30`,
      isToday ? '' : `${slot.ymd}T22:00:00+05:30`,
      isToday ? 'OPEN' : 'CLOSED',
    ]);

    // Activity admissions for recent 45 days to keep fast & representative
    if (slot.ymd >= addDaysIso(asOfDate, -45)) {
      const admSlots = ['11:00-12:00', '13:00-14:00', '16:00-17:00', '18:00-19:00', '19:30-20:30'];
      const activities = ['Freestyle Trampoline Arena', 'Ninja Warrior Course', 'Toddler Soft Play'];
      const scans = rng.int(10, 24);
      for (let a = 0; a < scans; a++) {
        const sSlot = rng.pick(admSlots);
        const hr = sSlot.slice(0, 2);
        admissionRows.push([
          `ADM-${String(admSeq++).padStart(6, '0')}`,
          cCode,
          slot.ymd,
          `${slot.ymd}T${hr}:${String(rng.int(0, 25)).padStart(2, '0')}:00+05:30`,
          rng.pick(activities),
          sSlot,
          a % 3 === 0 ? `STF-${cCode}-ACT2` : stf.activity,
          rng.int(1, 5),
          'true',
        ]);
      }
    }
  }

  // 6. Bookings & Birthday Parties (past 60 days + upcoming 14 days so "this Saturday" / "tomorrow" party bookings exist!)
  const partyPackages = products.filter((p) => p.product_type === 'PACKAGE').slice(0, 4);
  const halls = ['Party Hall A (Neon)', 'Party Hall B (Galaxy)', 'VIP Sky Lounge'];
  const slots = ['11:30', '14:00', '16:30', '19:00'];
  let bkgSeq = 1;

  for (let offset = -60; offset <= 14; offset++) {
    const ymd = addDaysIso(asOfDate, offset);
    const dow = getDayOfWeek(ymd);
    const isWeekend = dow === 0 || dow === 6;

    for (const c of centres) {
      const stf = staffByCentre[c.code];
      const numParties = isWeekend ? rng.int(3, 5) : rng.int(1, 2);
      for (let p = 0; p < numParties; p++) {
        const pkg = partyPackages[p % partyPackages.length];
        const guests = rng.int(12, 35);
        const baseAmt = pkg.unit_price * guests;
        const manualDisc = rng.next() < 0.2 ? Math.round(baseAmt * 0.08) : 0;
        const totalAmt = baseAmt - manualDisc;
        const deposit = Math.round(totalAmt * 0.5);
        const status =
          offset < 0
            ? rng.next() < 0.9
              ? 'COMPLETED'
              : 'CANCELLED'
            : offset === 0
              ? rng.pick(['CONFIRMED', 'CHECKED_IN'])
              : rng.next() < 0.92
                ? 'CONFIRMED'
                : 'CANCELLED';
        const coordinator = p % 2 === 0 ? stf.crm : `STF-${c.code}-CRM2`;

        bookingRows.push([
          `BKG-${String(bkgSeq++).padStart(6, '0')}`,
          c.code,
          p === 3 ? 'GROUP_EVENT' : 'PARTY',
          ymd,
          slots[p % slots.length],
          halls[p % halls.length],
          pkg.sku,
          pkg.name,
          guests,
          status,
          totalAmt.toFixed(2),
          manualDisc.toFixed(2),
          deposit.toFixed(2),
          rng.pick(customerCodes),
          coordinator,
        ]);
      }

      // Also add regular slot bookings
      const slotBkgs = isWeekend ? rng.int(6, 12) : rng.int(3, 6);
      const jumpProd = products[0];
      for (let sb = 0; sb < slotBkgs; sb++) {
        const guests = rng.int(2, 8);
        const total = jumpProd.unit_price * guests;
        const status = offset < 0 ? (rng.next() < 0.88 ? 'COMPLETED' : 'CANCELLED') : rng.next() < 0.9 ? 'CONFIRMED' : 'CANCELLED';
        bookingRows.push([
          `BKG-${String(bkgSeq++).padStart(6, '0')}`,
          c.code,
          'SLOT_BOOKING',
          ymd,
          slots[sb % slots.length],
          '',
          jumpProd.sku,
          jumpProd.name,
          guests,
          status,
          total.toFixed(2),
          '0.00',
          total.toFixed(2),
          rng.pick(customerCodes),
          '',
        ]);
      }
    }
  }

  writeCsv(
    path.join(outDir, 'shifts.csv'),
    ['shift_code', 'centre_code', 'business_date', 'till_code', 'outlet_code', 'staff_code', 'opening_float', 'expected_cash', 'counted_cash', 'variance_cash', 'opened_at', 'closed_at', 'status'],
    shiftRows
  );
  writeCsv(
    path.join(outDir, 'orders.csv'),
    ['order_code', 'centre_code', 'business_date', 'occurred_at', 'channel_code', 'outlet_code', 'shift_code', 'staff_code', 'customer_code', 'payment_mode', 'status', 'gross_amount', 'discount_amount', 'tax_amount', 'net_amount', 'void_reason'],
    orderRows
  );
  writeCsv(
    path.join(outDir, 'order_lines.csv'),
    ['order_code', 'sku', 'quantity', 'unit_price', 'discount_amount', 'tax_amount', 'net_line_amount'],
    orderLineRows
  );
  writeCsv(
    path.join(outDir, 'bookings.csv'),
    ['booking_code', 'centre_code', 'booking_type', 'event_date', 'slot_start', 'hall_name', 'package_sku', 'package_name', 'guest_count', 'status', 'total_amount', 'manual_discount', 'deposit_paid', 'customer_code', 'coordinator_staff_code'],
    bookingRows
  );
  writeCsv(
    path.join(outDir, 'activity_admissions.csv'),
    ['admission_code', 'centre_code', 'business_date', 'scanned_at', 'activity_name', 'session_slot', 'staff_code', 'guest_count', 'waiver_verified'],
    admissionRows
  );

  await new Promise((r) => setTimeout(r, 400)); // Ensure write streams flush cleanly
  console.log(
    `[demo:generate] Wrote DEMO files: ${centres.length} centres, ${products.length} products, ${customerRows.length} customers, ${membershipRows.length} memberships, ${shiftRows.length} shifts, ${orderRows.length} orders, ${orderLineRows.length} order_lines, ${bookingRows.length} bookings, ${admissionRows.length} admissions.`
  );
  return outDir;
}

if (process.argv[1] && path.resolve(process.argv[1]).endsWith('generate-demo.ts')) {
  generateDemoFiles().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
