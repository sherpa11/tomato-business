import { test, describe, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import Buyer from '../src/models/Buyer.js';
import Transaction from '../src/models/Transaction.js';
import { connectDB } from '../src/config/db.js';
import { recalculateBuyerLedger } from '../src/services/ledgerService.js';
import { createBulkTransactions } from '../src/controllers/transactionController.js';
import { getConsolidatedBuyerBill } from '../src/services/buyerBillService.js';
import {
  computeQuickEntryRow,
  computeQuickEntrySummary,
  findSuggestedBuyers,
  parseHandwrittenLines,
  HANDWRITTEN_SHEET_PAYMENTS
} from '../../frontend/src/utils/quickEntryHelpers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..', '..');

const mockResponse = () => {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    }
  };
  return res;
};

describe('Quick Daily Entry & Bulk Billing Suite', () => {
  let buyerA;
  let buyerB;
  let buyerC;
  let existing500Bill;
  const testDate = '2026-12-11';

  before(async () => {
    await connectDB();

    buyerA = await Buyer.create({
      name: `Test_Quick_PVT_RR_Palani_${Date.now()}`,
      phone: '9000011111',
      initialBalance: 500,
      currentBalance: 500,
      active: true
    });

    buyerB = await Buyer.create({
      name: `Test_Quick_Magesh_${Date.now()}`,
      phone: '9000022222',
      initialBalance: 10000,
      currentBalance: 10000,
      active: true
    });

    buyerC = await Buyer.create({
      name: `Test_Quick_Suresh_${Date.now()}`,
      phone: '9000033333',
      initialBalance: 2000,
      currentBalance: 2000,
      active: true
    });

    // Simulate an existing ₹500 bill already created earlier today (must remain untouched!)
    existing500Bill = await Transaction.create({
      buyerId: buyerA._id,
      buyerName: buyerA.name,
      transactionDate: testDate,
      type: 'SALE',
      bigBoxes: 1,
      smallBoxes: 0,
      bigEquivalent: 1,
      ratePerBigBox: 500,
      billAmount: 500,
      items: [
        {
          bigBoxes: 1,
          smallBoxes: 0,
          bigEquivalent: 1,
          ratePerBigBox: 500,
          lineAmount: 500,
          billAmount: 500
        }
      ],
      amountPaid: 0,
      oldBalance: 500,
      totalDue: 1000,
      newBalance: 1000,
      notes: 'Historical 500 bill'
    });
    await recalculateBuyerLedger(buyerA._id);
    buyerA = await Buyer.findById(buyerA._id);
  });

  after(async () => {
    const ids = [buyerA?._id, buyerB?._id, buyerC?._id].filter(Boolean);
    if (ids.length > 0) {
      await Transaction.deleteMany({ buyerId: { $in: ids } });
      await Buyer.deleteMany({ _id: { $in: ids } });
    }
    await mongoose.connection.close();
  });

  test('1. ₹600 box calculations and balance formula work accurately in quickEntryHelpers', () => {
    const buyerMap = new Map([
      [String(buyerB._id), buyerB],
      [String(buyerC._id), buyerC]
    ]);

    // 1 box @ 600 = 600
    const r1 = computeQuickEntryRow({ buyerId: buyerB._id, bigBoxes: '1', smallBoxes: '0', ratePerBigBox: '600', amountPaid: '0' }, buyerMap);
    assert.strictEqual(r1.todayBill, 600);
    assert.strictEqual(r1.newBalance, 10600);

    // 2 boxes @ 600 = 1200, partial payment 500 -> 10000 + 1200 - 500 = 10700
    const r2 = computeQuickEntryRow({ buyerId: buyerB._id, bigBoxes: '2', smallBoxes: '0', ratePerBigBox: '600', amountPaid: '500' }, buyerMap);
    assert.strictEqual(r2.todayBill, 1200);
    assert.strictEqual(r2.newBalance, 10700);

    // 3 boxes @ 600 = 1800, full due payment (2000 + 1800 = 3800) -> 0
    const r3 = computeQuickEntryRow({ buyerId: buyerC._id, bigBoxes: '3', smallBoxes: '0', ratePerBigBox: '600', amountPaid: '3800' }, buyerMap);
    assert.strictEqual(r3.todayBill, 1800);
    assert.strictEqual(r3.newBalance, 0);

    // Unconfirmed row with values stays PENDING_CUSTOMER
    const pending = computeQuickEntryRow({ buyerId: '', bigBoxes: '2', ratePerBigBox: '600', amountPaid: '900' }, buyerMap);
    assert.strictEqual(pending.status, 'PENDING_CUSTOMER');

    // Summary aggregates only READY rows
    const summary = computeQuickEntrySummary([r1, r2, r3, pending]);
    assert.strictEqual(summary.readyCount, 3);
    assert.strictEqual(summary.pendingCount, 1);
    assert.strictEqual(summary.totalBigBoxes, 6);
    assert.strictEqual(summary.totalBillAmount, 3600);
    assert.strictEqual(summary.totalAmountPaid, 4300);
  });

  test('2. Handwritten sheet template sums to ₹23,200 and matcher never auto-assigns unclear names', () => {
    const sum = HANDWRITTEN_SHEET_PAYMENTS.reduce((acc, item) => acc + item.amountPaid, 0);
    assert.strictEqual(sum, 23200, 'Handwritten payments template must total ₹23,200');

    const buyersList = [buyerA, buyerB, buyerC];
    const suggested = findSuggestedBuyers('PVT RR Palani', buyersList, 5);
    assert.ok(suggested.length >= 1, 'Should suggest matching PVT RR Palani buyer');
    assert.strictEqual(String(suggested[0]._id), String(buyerA._id));

    const parsed = parseHandwrittenLines('PVT 4100\n900', buyersList);
    assert.strictEqual(parsed.length, 2);
    assert.strictEqual(parsed[0].confirmedBuyerId, '', 'Must never auto-assign without manual confirmation');
    assert.strictEqual(parsed[0].amountPaid, 4100);
    assert.strictEqual(parsed[1].amountPaid, 900);
  });

  test('3. Backend bulk save creates bills at ₹600 and payments while preserving existing ₹500 bill', async () => {
    const batchId = `test_batch_${Date.now()}`;
    const req = {
      body: {
        transactionDate: testDate,
        batchId,
        entries: [
          // Buyer A already had ₹500 bill (oldBalance = 1000). Add ₹4,100 payment only!
          { buyerId: String(buyerA._id), bigBoxes: 0, smallBoxes: 0, ratePerBigBox: 0, amountPaid: 4100, notes: 'PVT sheet payment' },
          // Buyer B: 2 boxes @ ₹600 = ₹1,200 + ₹2,300 paid (old 10,000 -> new 8,900)
          { buyerId: String(buyerB._id), bigBoxes: 2, smallBoxes: 0, ratePerBigBox: 600, amountPaid: 2300, notes: '' },
          // Buyer C: 3 boxes @ ₹600 = ₹1,800 + ₹5,000 paid (old 2,000 -> new -1,200 credit)
          { buyerId: String(buyerC._id), bigBoxes: 3, smallBoxes: 0, ratePerBigBox: 600, amountPaid: 5000, notes: '' }
        ]
      }
    };
    const res = mockResponse();
    let caughtErr = null;
    await createBulkTransactions(req, res, (err) => { caughtErr = err; });
    assert.strictEqual(caughtErr, null);
    assert.strictEqual(res.statusCode, 201);
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.count, 3);
    assert.strictEqual(res.body.summary.totalBillAmount, 3000);
    assert.strictEqual(res.body.summary.totalAmountPaid, 11400);

    // Verify existing ₹500 bill was NOT modified or deleted
    const preservedBill = await Transaction.findById(existing500Bill._id);
    assert.ok(preservedBill);
    assert.strictEqual(preservedBill.ratePerBigBox, 500);
    assert.strictEqual(preservedBill.billAmount, 500);
    assert.strictEqual(preservedBill.isVoid, false);

    // Verify recalculated buyer balances
    const updatedA = await Buyer.findById(buyerA._id);
    const updatedB = await Buyer.findById(buyerB._id);
    const updatedC = await Buyer.findById(buyerC._id);
    assert.strictEqual(updatedA.currentBalance, -3100, '500 initial + 500 bill - 4100 paid = -3100');
    assert.strictEqual(updatedB.currentBalance, 8900, '10000 initial + 1200 bill - 2300 paid = 8900');
    assert.strictEqual(updatedC.currentBalance, -1200, '2000 initial + 1800 bill - 5000 paid = -1200');

    // Verify consolidated bill for printing combines cleanly
    const consolidatedA = await getConsolidatedBuyerBill({ buyerId: buyerA._id, transactionDate: testDate });
    assert.strictEqual(consolidatedA.todayBill, 500);
    assert.strictEqual(consolidatedA.amountPaid, 4100);
    assert.strictEqual(consolidatedA.newBalance, -3100);

    // Test Duplicate Batch Submission Prevention (same batchId)
    const dupRes = mockResponse();
    await createBulkTransactions(req, dupRes, (err) => { caughtErr = err; });
    assert.strictEqual(caughtErr, null);
    assert.strictEqual(dupRes.statusCode, 200);
    assert.strictEqual(dupRes.body.duplicatePrevented, true);

    const txCountForBatch = await Transaction.countDocuments({ batchId, isVoid: false });
    assert.strictEqual(txCountForBatch, 3, 'Duplicate batch submission must not create extra transactions');
  });

  test('4. Frontend Dashboard button, route, and QuickDailyEntry page structure exist', () => {
    const dashboardCode = fs.readFileSync(path.join(rootDir, 'frontend', 'src', 'pages', 'Dashboard.jsx'), 'utf8');
    const appCode = fs.readFileSync(path.join(rootDir, 'frontend', 'src', 'App.jsx'), 'utf8');
    const quickEntryCode = fs.readFileSync(path.join(rootDir, 'frontend', 'src', 'pages', 'QuickDailyEntry.jsx'), 'utf8');

    assert.match(dashboardCode, /to="\/quick-entry"/, 'Dashboard must link to /quick-entry');
    assert.match(dashboardCode, /Quick Daily Entry/, 'Dashboard must show prominent Quick Daily Entry button');
    assert.match(appCode, /path="\/quick-entry"/, 'App.jsx must register /quick-entry route');
    assert.match(quickEntryCode, /defaultRate.*'600'|useState\('600'\)/, 'QuickDailyEntry must default rate to ₹600');
    assert.match(quickEntryCode, /Review Daily Entries Before Saving/, 'QuickDailyEntry must include review screen before saving');
  });
});
