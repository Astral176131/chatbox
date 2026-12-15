import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseCsvSync } from 'csv-parse/sync';
import ExcelJS from 'exceljs';
import pg from 'pg';
import { closePools, getOwnerPool } from '../db/pool.js';
import { redactPaymentCards } from '../security/card-redactor.js';
import { computePhoneHmac, encryptPiiField, maskPhone, normalisePhoneE164 } from '../security/pii-crypto.js';

/**
 * Staging Importer & Column Mapper (Step B3, G4-1, G4-5):
 * - Supports CSV (`csv-parse`) and multi-worksheet XLSX (`exceljs`).
 * - Idempotent by file + worksheet SHA-256 hash (`import_batches.file_sha256`).
 * - Logs raw staging diagnostics (`import_batches.report_json` + sample/rejected `staging_raw_rows`).
 * - Scans every imported row for accidental payment-card numbers (`redactPaymentCards`) and rejects/masks them!
 * - Encrypts customer phone & email with AES-256-GCM + HMAC-SHA256 index (`G4-5`).
 */

export interface ImportReport {
  fileName: string;
  entityType: string;
  sha256: string;
  skippedDuplicate: boolean;
  totalRows: number;
  acceptedRows: number;
  rejectedRows: number;
  detectedColumns: string[];
  sampleRejections: Array<{ row: number; reason: string }>;
}

function sha256Buffer(buf: Buffer, suffix = ''): string {
  return crypto.createHash('sha256').update(buf).update(suffix, 'utf8').digest('hex');
}

async function readXlsxWorksheetRows(filePath: string, sheetName: string): Promise<Array<Record<string, string>>> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(filePath);
  const ws = wb.getWorksheet(sheetName);
  if (!ws) throw new Error(`Worksheet "${sheetName}" not found in ${filePath}`);

  const headers: string[] = [];
  const rows: Array<Record<string, string>> = [];

  ws.eachRow((row, rowNumber) => {
    if (rowNumber === 1) {
      row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        headers[colNumber] = String(cell.value ?? '').trim();
      });
      return;
    }
    const rec: Record<string, string> = {};
    let nonEmpty = false;
    for (let c = 1; c < headers.length; c++) {
      const h = headers[c];
      if (!h) continue;
      const rawVal = row.getCell(c).value;
      const strVal =
        rawVal instanceof Date
          ? rawVal.toISOString().slice(0, 10)
          : rawVal === null || rawVal === undefined
            ? ''
            : String(rawVal).trim();
      if (strVal !== '') nonEmpty = true;
      rec[h] = strVal;
    }
    if (nonEmpty) rows.push(rec);
  });

  return rows;
}

function readCsvRows(filePath: string): Array<Record<string, string>> {
  const content = fs.readFileSync(filePath, 'utf8');
  return parseCsvSync(content, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
  }) as Array<Record<string, string>>;
}

async function importEntityRows(
  client: pg.PoolClient,
  meta: {
    fileName: string;
    filePath: string;
    sha256: string;
    entityType: string;
    datasetTag: 'DEMO' | 'REAL';
  },
  rows: Array<Record<string, string>>,
  insertCanonicalBatch: (validRows: Array<Record<string, string>>) => Promise<void>,
  validateRow: (rec: Record<string, string>) => string | null
): Promise<ImportReport> {
  const existing = await client.query('SELECT id, total_rows, accepted_rows, rejected_rows FROM import_batches WHERE file_sha256 = $1', [
    meta.sha256,
  ]);

  const detectedColumns = rows.length > 0 ? Object.keys(rows[0]) : [];

  if (existing.rowCount && existing.rowCount > 0) {
    const r = existing.rows[0];
    return {
      fileName: meta.fileName,
      entityType: meta.entityType,
      sha256: meta.sha256,
      skippedDuplicate: true,
      totalRows: r.total_rows,
      acceptedRows: r.accepted_rows,
      rejectedRows: r.rejected_rows,
      detectedColumns,
      sampleRejections: [],
    };
  }

  const validRows: Array<Record<string, string>> = [];
  const rejectedDetails: Array<{ row: number; reason: string; raw: Record<string, string> }> = [];

  rows.forEach((rec, idx) => {
    // Defense-in-depth: check each individual field value for an accidental payment-card PAN!
    let hasCard = false;
    for (const val of Object.values(rec)) {
      if (val && redactPaymentCards(val).cardDetected) {
        hasCard = true;
        break;
      }
    }
    if (hasCard) {
      rejectedDetails.push({
        row: idx + 2,
        reason: 'Payment-card PAN detected in field and blocked before storage (Section 11)',
        raw: { redacted: '[REDACTED_PAYMENT_CARD_ROW]' },
      });
      return;
    }

    const err = validateRow(rec);
    if (err) {
      rejectedDetails.push({ row: idx + 2, reason: err, raw: rec });
    } else {
      validRows.push(rec);
    }
  });

  await client.query('BEGIN');
  try {
    const reportObj = {
      detectedColumns,
      sampleRejections: rejectedDetails.slice(0, 20).map((x) => ({ row: x.row, reason: x.reason })),
    };

    const batchRes = await client.query<{ id: string }>(
      `INSERT INTO import_batches (file_name, file_path, file_sha256, entity_type, dataset_tag, total_rows, accepted_rows, rejected_rows, report_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
       RETURNING id`,
      [
        meta.fileName,
        meta.filePath,
        meta.sha256,
        meta.entityType,
        meta.datasetTag,
        rows.length,
        validRows.length,
        rejectedDetails.length,
        JSON.stringify(reportObj),
      ]
    );
    const batchId = batchRes.rows[0].id;

    // Persist rejected rows + sample of accepted staging rows (keeps staging audit fast for 100k+ line items)
    for (const rej of rejectedDetails.slice(0, 200)) {
      await client.query(
        `INSERT INTO staging_raw_rows (batch_id, row_number, raw_record, status, reject_reason)
         VALUES ($1, $2, $3::jsonb, 'REJECTED', $4)`,
        [batchId, rej.row, JSON.stringify(rej.raw), rej.reason]
      );
    }
    const stagingSampleCount = Math.min(validRows.length, 50);
    for (let i = 0; i < stagingSampleCount; i++) {
      // Mask phone/email before writing to staging_raw_rows!
      const safeCopy = { ...validRows[i] };
      if (safeCopy.phone) safeCopy.phone = maskPhone(safeCopy.phone);
      if (safeCopy.email) safeCopy.email = '[ENCRYPTED_EMAIL]';
      await client.query(
        `INSERT INTO staging_raw_rows (batch_id, row_number, raw_record, status)
         VALUES ($1, $2, $3::jsonb, 'ACCEPTED')`,
        [batchId, i + 2, JSON.stringify(safeCopy)]
      );
    }

    await insertCanonicalBatch(validRows);
    await client.query('COMMIT');

    return {
      fileName: meta.fileName,
      entityType: meta.entityType,
      sha256: meta.sha256,
      skippedDuplicate: false,
      totalRows: rows.length,
      acceptedRows: validRows.length,
      rejectedRows: rejectedDetails.length,
      detectedColumns,
      sampleRejections: reportObj.sampleRejections,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

async function bulkInsert(
  client: pg.PoolClient,
  tableName: string,
  columns: string[],
  rows: Array<Array<unknown>>,
  conflictClause: string,
  chunkSize = 1000
): Promise<void> {
  for (let offset = 0; offset < rows.length; offset += chunkSize) {
    const slice = rows.slice(offset, offset + chunkSize);
    const values: unknown[] = [];
    const placeholders: string[] = [];
    let paramIdx = 1;

    for (const row of slice) {
      const rowPh: string[] = [];
      for (const val of row) {
        rowPh.push(`$${paramIdx++}`);
        values.push(val);
      }
      placeholders.push(`(${rowPh.join(',')})`);
    }

    const sql = `INSERT INTO ${tableName} (${columns.join(',')}) VALUES ${placeholders.join(',')} ${conflictClause}`;
    await client.query(sql, values);
  }
}

export async function importDirectory(dirPath: string, datasetTag: 'DEMO' | 'REAL' = 'DEMO'): Promise<ImportReport[]> {
  const pool = getOwnerPool();
  const client = await pool.connect();
  const reports: ImportReport[] = [];

  try {
    const xlsxPath = path.join(dirPath, 'master_catalogue.xlsx');
    if (fs.existsSync(xlsxPath)) {
      const xlsxBuf = fs.readFileSync(xlsxPath);

      // 1. Centres sheet
      const centreRows = await readXlsxWorksheetRows(xlsxPath, 'Centres');
      reports.push(
        await importEntityRows(
          client,
          {
            fileName: 'master_catalogue.xlsx#Centres',
            filePath: xlsxPath,
            sha256: sha256Buffer(xlsxBuf, '#Centres'),
            entityType: 'centres',
            datasetTag,
          },
          centreRows,
          async (valid) => {
            await bulkInsert(
              client,
              'centres',
              ['code', 'name', 'city', 'timezone', 'legal_entity', 'dataset_tag'],
              valid.map((r) => [r.code, r.name, r.city, r.timezone || 'Asia/Kolkata', r.legal_entity, datasetTag]),
              'ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, city = EXCLUDED.city'
            );
          },
          (r) => (!r.code || !r.name ? 'Missing centre code or name' : null)
        )
      );

      // 2. Products sheet
      const prodRows = await readXlsxWorksheetRows(xlsxPath, 'Products');
      reports.push(
        await importEntityRows(
          client,
          {
            fileName: 'master_catalogue.xlsx#Products',
            filePath: xlsxPath,
            sha256: sha256Buffer(xlsxBuf, '#Products'),
            entityType: 'products',
            datasetTag,
          },
          prodRows,
          async (valid) => {
            await bulkInsert(
              client,
              'products',
              ['sku', 'name', 'category', 'product_type', 'outlet_code', 'unit_price', 'active', 'dataset_tag'],
              valid.map((r) => [
                r.sku,
                r.name,
                r.category,
                r.product_type,
                r.outlet_code || null,
                Number(r.unit_price),
                r.active !== 'false',
                datasetTag,
              ]),
              'ON CONFLICT (sku) DO UPDATE SET unit_price = EXCLUDED.unit_price, name = EXCLUDED.name'
            );
          },
          (r) => (!r.sku || isNaN(Number(r.unit_price)) ? 'Missing SKU or invalid unit_price' : null)
        )
      );

      // 3. Inventory sheet
      const invRows = await readXlsxWorksheetRows(xlsxPath, 'Inventory');
      reports.push(
        await importEntityRows(
          client,
          {
            fileName: 'master_catalogue.xlsx#Inventory',
            filePath: xlsxPath,
            sha256: sha256Buffer(xlsxBuf, '#Inventory'),
            entityType: 'inventory',
            datasetTag,
          },
          invRows,
          async (valid) => {
            await bulkInsert(
              client,
              'inventory',
              ['centre_code', 'sku', 'qty_on_hand', 'reorder_level', 'as_of_date', 'dataset_tag'],
              valid.map((r) => [r.centre_code, r.sku, Number(r.qty_on_hand), Number(r.reorder_level), r.as_of_date, datasetTag]),
              'ON CONFLICT (centre_code, sku) DO UPDATE SET qty_on_hand = EXCLUDED.qty_on_hand, as_of_date = EXCLUDED.as_of_date'
            );
          },
          (r) => (!r.centre_code || !r.sku ? 'Missing centre_code or sku' : null)
        )
      );
    }

    // 4. Customers CSV (AES-256-GCM encryption + HMAC-SHA256 index!)
    const custCsv = path.join(dirPath, 'customers.csv');
    if (fs.existsSync(custCsv)) {
      const buf = fs.readFileSync(custCsv);
      const rows = readCsvRows(custCsv);
      reports.push(
        await importEntityRows(
          client,
          { fileName: 'customers.csv', filePath: custCsv, sha256: sha256Buffer(buf), entityType: 'customers', datasetTag },
          rows,
          async (valid) => {
            await bulkInsert(
              client,
              'customers',
              ['customer_code', 'full_name', 'phone_encrypted', 'phone_hmac', 'phone_masked', 'email_encrypted', 'home_centre_code', 'created_date', 'dataset_tag'],
              valid.map((r) => {
                const e164 = normalisePhoneE164(r.phone);
                return [
                  r.customer_code,
                  r.full_name,
                  encryptPiiField(e164),
                  computePhoneHmac(e164),
                  maskPhone(e164),
                  r.email ? encryptPiiField(r.email) : null,
                  r.home_centre_code,
                  r.created_date,
                  datasetTag,
                ];
              }),
              'ON CONFLICT (customer_code) DO NOTHING'
            );
          },
          (r) => (!r.customer_code || !r.phone || !r.full_name ? 'Missing customer_code, full_name or phone' : null)
        )
      );
    }

    // 5. Memberships CSV
    const memCsv = path.join(dirPath, 'memberships.csv');
    if (fs.existsSync(memCsv)) {
      const buf = fs.readFileSync(memCsv);
      const rows = readCsvRows(memCsv);
      reports.push(
        await importEntityRows(
          client,
          { fileName: 'memberships.csv', filePath: memCsv, sha256: sha256Buffer(buf), entityType: 'memberships', datasetTag },
          rows,
          async (valid) => {
            await bulkInsert(
              client,
              'memberships',
              ['membership_code', 'customer_code', 'centre_code', 'plan_name', 'tier_name', 'start_date', 'end_date', 'status', 'price_paid', 'balance_visits', 'dataset_tag'],
              valid.map((r) => [
                r.membership_code,
                r.customer_code,
                r.centre_code,
                r.plan_name,
                r.tier_name,
                r.start_date,
                r.end_date,
                r.status,
                Number(r.price_paid),
                Number(r.balance_visits || 0),
                datasetTag,
              ]),
              'ON CONFLICT (membership_code) DO NOTHING'
            );
          },
          (r) => (!r.membership_code || !r.customer_code ? 'Missing membership_code or customer_code' : null)
        )
      );
    }

    // 6. Shifts CSV
    const shfCsv = path.join(dirPath, 'shifts.csv');
    if (fs.existsSync(shfCsv)) {
      const buf = fs.readFileSync(shfCsv);
      const rows = readCsvRows(shfCsv);
      reports.push(
        await importEntityRows(
          client,
          { fileName: 'shifts.csv', filePath: shfCsv, sha256: sha256Buffer(buf), entityType: 'shifts', datasetTag },
          rows,
          async (valid) => {
            await bulkInsert(
              client,
              'shifts',
              ['shift_code', 'centre_code', 'business_date', 'till_code', 'outlet_code', 'staff_code', 'opening_float', 'expected_cash', 'counted_cash', 'variance_cash', 'opened_at', 'closed_at', 'status', 'dataset_tag'],
              valid.map((r) => [
                r.shift_code,
                r.centre_code,
                r.business_date,
                r.till_code,
                r.outlet_code || null,
                r.staff_code,
                Number(r.opening_float),
                Number(r.expected_cash),
                r.counted_cash !== '' ? Number(r.counted_cash) : null,
                r.variance_cash !== '' ? Number(r.variance_cash) : null,
                r.opened_at,
                r.closed_at !== '' ? r.closed_at : null,
                r.status,
                datasetTag,
              ]),
              'ON CONFLICT (shift_code) DO NOTHING'
            );
          },
          (r) => (!r.shift_code || !r.centre_code ? 'Missing shift_code or centre_code' : null)
        )
      );
    }

    // 7. Orders CSV
    const ordCsv = path.join(dirPath, 'orders.csv');
    if (fs.existsSync(ordCsv)) {
      const buf = fs.readFileSync(ordCsv);
      const rows = readCsvRows(ordCsv);
      reports.push(
        await importEntityRows(
          client,
          { fileName: 'orders.csv', filePath: ordCsv, sha256: sha256Buffer(buf), entityType: 'orders', datasetTag },
          rows,
          async (valid) => {
            await bulkInsert(
              client,
              'orders',
              ['order_code', 'centre_code', 'business_date', 'occurred_at', 'channel_code', 'outlet_code', 'shift_code', 'staff_code', 'customer_code', 'payment_mode', 'status', 'gross_amount', 'discount_amount', 'tax_amount', 'net_amount', 'void_reason', 'dataset_tag'],
              valid.map((r) => [
                r.order_code,
                r.centre_code,
                r.business_date,
                r.occurred_at,
                r.channel_code,
                r.outlet_code || null,
                r.shift_code || null,
                r.staff_code || null,
                r.customer_code !== '' ? r.customer_code : null,
                r.payment_mode,
                r.status,
                Number(r.gross_amount),
                Number(r.discount_amount),
                Number(r.tax_amount),
                Number(r.net_amount),
                r.void_reason !== '' ? r.void_reason : null,
                datasetTag,
              ]),
              'ON CONFLICT (order_code) DO NOTHING'
            );
          },
          (r) => (!r.order_code || !r.centre_code || isNaN(Number(r.net_amount)) ? 'Invalid order row' : null)
        )
      );
    }

    // 8. Order Lines CSV
    const olCsv = path.join(dirPath, 'order_lines.csv');
    if (fs.existsSync(olCsv)) {
      const buf = fs.readFileSync(olCsv);
      const rows = readCsvRows(olCsv);
      reports.push(
        await importEntityRows(
          client,
          { fileName: 'order_lines.csv', filePath: olCsv, sha256: sha256Buffer(buf), entityType: 'order_lines', datasetTag },
          rows,
          async (valid) => {
            await bulkInsert(
              client,
              'order_lines',
              ['order_code', 'sku', 'quantity', 'unit_price', 'discount_amount', 'tax_amount', 'net_line_amount'],
              valid.map((r) => [
                r.order_code,
                r.sku,
                Number(r.quantity),
                Number(r.unit_price),
                Number(r.discount_amount),
                Number(r.tax_amount),
                Number(r.net_line_amount),
              ]),
              ''
            );
          },
          (r) => (!r.order_code || !r.sku ? 'Missing order_code or sku' : null)
        )
      );
    }

    // 9. Bookings CSV
    const bkgCsv = path.join(dirPath, 'bookings.csv');
    if (fs.existsSync(bkgCsv)) {
      const buf = fs.readFileSync(bkgCsv);
      const rows = readCsvRows(bkgCsv);
      reports.push(
        await importEntityRows(
          client,
          { fileName: 'bookings.csv', filePath: bkgCsv, sha256: sha256Buffer(buf), entityType: 'bookings', datasetTag },
          rows,
          async (valid) => {
            await bulkInsert(
              client,
              'bookings',
              ['booking_code', 'centre_code', 'booking_type', 'event_date', 'slot_start', 'hall_name', 'package_sku', 'package_name', 'guest_count', 'status', 'total_amount', 'manual_discount', 'deposit_paid', 'customer_code', 'coordinator_staff_code', 'dataset_tag'],
              valid.map((r) => [
                r.booking_code,
                r.centre_code,
                r.booking_type,
                r.event_date,
                r.slot_start,
                r.hall_name !== '' ? r.hall_name : null,
                r.package_sku !== '' ? r.package_sku : null,
                r.package_name,
                Number(r.guest_count),
                r.status,
                Number(r.total_amount),
                Number(r.manual_discount || 0),
                Number(r.deposit_paid || 0),
                r.customer_code !== '' ? r.customer_code : null,
                r.coordinator_staff_code !== '' ? r.coordinator_staff_code : null,
                datasetTag,
              ]),
              'ON CONFLICT (booking_code) DO NOTHING'
            );
          },
          (r) => (!r.booking_code || !r.centre_code ? 'Missing booking_code or centre_code' : null)
        )
      );
    }

    // 10. Activity Admissions CSV
    const admCsv = path.join(dirPath, 'activity_admissions.csv');
    if (fs.existsSync(admCsv)) {
      const buf = fs.readFileSync(admCsv);
      const rows = readCsvRows(admCsv);
      reports.push(
        await importEntityRows(
          client,
          { fileName: 'activity_admissions.csv', filePath: admCsv, sha256: sha256Buffer(buf), entityType: 'activity_admissions', datasetTag },
          rows,
          async (valid) => {
            await bulkInsert(
              client,
              'activity_admissions',
              ['admission_code', 'centre_code', 'business_date', 'scanned_at', 'activity_name', 'session_slot', 'staff_code', 'guest_count', 'waiver_verified', 'dataset_tag'],
              valid.map((r) => [
                r.admission_code,
                r.centre_code,
                r.business_date,
                r.scanned_at,
                r.activity_name,
                r.session_slot,
                r.staff_code,
                Number(r.guest_count),
                r.waiver_verified !== 'false',
                datasetTag,
              ]),
              'ON CONFLICT (admission_code) DO NOTHING'
            );
          },
          (r) => (!r.admission_code || !r.centre_code ? 'Missing admission_code or centre_code' : null)
        )
      );
    }

    return reports;
  } finally {
    client.release();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]).endsWith('import-data.ts')) {
  const dataDir = process.env.CHATBOX_DATA_DIR || 'C:\\chatbox-data';
  const targetDir = process.argv[2] || path.join(dataDir, 'imports', 'demo_v1');
  const tag = (process.argv[3] as 'DEMO' | 'REAL') || 'DEMO';
  const forceReset = process.argv.includes('--reset');

  (async () => {
    if (forceReset) {
      const pool = getOwnerPool();
      await pool.query('TRUNCATE import_batches, order_lines, orders, shifts, bookings, memberships, activity_admissions CASCADE');
    }
    const reports = await importDirectory(targetDir, tag);
    console.log('\n=== STAGING IMPORT REPORT ===');
    for (const r of reports) {
      console.log(
        `  - ${r.fileName.padEnd(32)} | accepted=${String(r.acceptedRows).padStart(6)} | rejected=${String(r.rejectedRows).padStart(3)} | duplicateSkipped=${r.skippedDuplicate}`
      );
    }
    await closePools();
  })().catch((err) => {
    console.error('[data:import] Failed:', err);
    process.exit(1);
  });
}
