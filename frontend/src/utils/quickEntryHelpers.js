import { calculateBigEquivalent, roundMoney } from './formatters.js';

/**
 * Compute row financials strictly in whole rupees:
 * Today's Bill = roundMoney(BigEquivalent * Rate)
 * New Balance  = roundMoney(Old Balance + Today's Bill - Amount Paid)
 */
export function computeQuickEntryRow(row, existingBuyerMap = new Map()) {
  const buyer = row.buyerId ? existingBuyerMap.get(String(row.buyerId)) : null;
  const oldBalance = buyer
    ? roundMoney(buyer.currentBalance || 0)
    : roundMoney(row.oldBalance || 0);

  const bigBoxes = Number(row.bigBoxes) || 0;
  const smallBoxes = Number(row.smallBoxes) || 0;
  const bigEquivalent = calculateBigEquivalent(bigBoxes, smallBoxes);
  const ratePerBigBox = Math.round(Number(row.ratePerBigBox) || 0);
  const hasBoxes = bigBoxes > 0 || smallBoxes > 0;

  const todayBill = hasBoxes && ratePerBigBox > 0 ? roundMoney(bigEquivalent * ratePerBigBox) : 0;
  const amountPaid = Math.round(Number(row.amountPaid) || 0);
  const totalDue = roundMoney(oldBalance + todayBill);
  const newBalance = roundMoney(totalDue - amountPaid);

  const hasAnyValues = hasBoxes || amountPaid > 0;
  const isConfirmed = Boolean(row.buyerId && buyer);

  let status = 'EMPTY';
  let error = '';

  if (!row.buyerId && !hasAnyValues) {
    status = 'EMPTY';
  } else if (!row.buyerId && hasAnyValues) {
    status = 'PENDING_CUSTOMER';
    error = 'Select an existing registered customer or keep pending';
  } else if (row.buyerId && !hasAnyValues) {
    status = 'INCOMPLETE';
    error = 'Enter boxes or payment amount';
  } else if (hasBoxes && ratePerBigBox <= 0) {
    status = 'INVALID_RATE';
    error = 'Rate must be greater than ₹0';
  } else if (bigBoxes < 0 || smallBoxes < 0 || amountPaid < 0) {
    status = 'INVALID_VALUE';
    error = 'Quantities and payments cannot be negative';
  } else {
    status = 'READY';
  }

  return {
    buyer,
    oldBalance,
    bigBoxes,
    smallBoxes,
    bigEquivalent,
    ratePerBigBox,
    hasBoxes,
    todayBill,
    amountPaid,
    totalDue,
    newBalance,
    hasAnyValues,
    isConfirmed,
    status,
    error
  };
}

/**
 * Compute aggregate live summary across all READY rows.
 */
export function computeQuickEntrySummary(computedRows) {
  let customersSet = new Set();
  let billsCount = 0;
  let paymentOnlyCount = 0;
  let totalBigBoxes = 0;
  let totalSmallBoxes = 0;
  let totalBigEquivalent = 0;
  let totalBillAmount = 0;
  let totalAmountPaid = 0;
  let totalNewBalance = 0;
  let pendingCount = 0;
  let invalidCount = 0;

  computedRows.forEach((item) => {
    if (item.status === 'PENDING_CUSTOMER') {
      pendingCount += 1;
      return;
    }
    if (item.status === 'INVALID_RATE' || item.status === 'INVALID_VALUE') {
      invalidCount += 1;
      return;
    }
    if (item.status !== 'READY') return;

    if (item.buyer?._id) {
      customersSet.add(String(item.buyer._id));
    }
    if (item.hasBoxes) {
      billsCount += 1;
    } else if (item.amountPaid > 0) {
      paymentOnlyCount += 1;
    }

    totalBigBoxes += item.bigBoxes;
    totalSmallBoxes += item.smallBoxes;
    totalBigEquivalent += item.bigEquivalent;
    totalBillAmount += item.todayBill;
    totalAmountPaid += item.amountPaid;
    totalNewBalance += item.newBalance;
  });

  return {
    customersBilled: billsCount,
    uniqueCustomers: customersSet.size,
    paymentOnlyCount,
    readyCount: billsCount + paymentOnlyCount,
    pendingCount,
    invalidCount,
    totalBigBoxes,
    totalSmallBoxes,
    totalBigEquivalent: Math.round((totalBigEquivalent + Number.EPSILON) * 10) / 10,
    totalBillAmount: roundMoney(totalBillAmount),
    totalAmountPaid: roundMoney(totalAmountPaid),
    totalNewBalance: roundMoney(totalNewBalance)
  };
}

/**
 * Suggest matching registered buyers for a handwritten / shorthand query without auto-assigning.
 * Returns ranked candidates with match score (highest first).
 */
export function findSuggestedBuyers(queryText, buyers = [], limit = 5) {
  const raw = String(queryText || '').trim().toLowerCase();
  if (!raw || !Array.isArray(buyers) || buyers.length === 0) return [];

  // Extract alpha/numeric search tokens (ignoring punctuation & numbers unless part of name)
  const cleanTokens = raw
    .replace(/[().,\-:/₹]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !/^\d+$/.test(t));

  const scored = [];

  for (const b of buyers) {
    const name = String(b.name || '');
    const nameLower = name.toLowerCase();
    const phoneLower = String(b.phone || '').toLowerCase();
    const addressLower = String(b.address || '').toLowerCase();
    const nameWords = nameLower.split(/\s+/).filter(Boolean);

    let score = 0;

    if (nameLower === raw) {
      score += 100;
    } else if (nameLower.startsWith(raw)) {
      score += 70;
    } else if (nameLower.includes(raw)) {
      score += 50;
    }

    for (const token of cleanTokens) {
      if (nameWords.some((w) => w === token)) {
        score += 40;
      } else if (nameWords.some((w) => w.startsWith(token))) {
        score += 25;
      } else if (nameLower.includes(token)) {
        score += 18;
      } else if (addressLower.includes(token)) {
        score += 10;
      } else if (phoneLower.includes(token)) {
        score += 8;
      }

      // Acronym check (e.g., "pvt" -> initials)
      if (token.length >= 2 && token.length <= 5 && nameWords.length >= token.length) {
        const initials = nameWords.map((w) => w[0]).join('');
        if (initials.includes(token)) {
          score += 22;
        }
      }
    }

    if (score > 0) {
      scored.push({ buyer: b, score });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.buyer.name.localeCompare(b.buyer.name));
  return scored.slice(0, limit).map((item) => item.buyer);
}

/**
 * Parse shorthand text lines (e.g. "PVT 4100", "Suresh - 5000", "900") into pending items.
 * Never guesses a buyer automatically; always holds them pending manual confirmation.
 */
export function parseHandwrittenLines(text, buyers = []) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  return lines.map((line, index) => {
    const nums = line.match(/\d+/g) || [];
    const lastNum = nums.length > 0 ? Math.round(Number(nums[nums.length - 1])) : 0;
    const label = line.replace(/₹/g, '').replace(/\d+/g, '').replace(/[-–:|]+/g, ' ').trim();

    // Heuristic: numbers >= 100 are typically rupee amounts, smaller numbers could be boxes if specified
    const amountPaid = lastNum >= 100 ? lastNum : 0;
    const bigBoxes = lastNum > 0 && lastNum < 100 ? lastNum : 0;

    return {
      id: `pending_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 6)}`,
      rawText: line,
      hint: label || 'Unidentified entry',
      bigBoxes,
      amountPaid,
      suggestedBuyers: label ? findSuggestedBuyers(label, buyers, 5) : [],
      confirmedBuyerId: ''
    };
  });
}

/**
 * Built-in pending payment amounts from the user's handwritten account sheet (Total = ₹23,200).
 * Only PVT (RR Palani) has a named hint; all unclear amounts remain unidentified & pending
 * until the user manually confirms a registered customer from their website buyer list.
 */
export const HANDWRITTEN_SHEET_PAYMENTS = [
  { label: 'PVT (RR Palani)', searchHint: 'PVT RR Palani', amountPaid: 4100, note: 'Handwritten Sheet - Top Right' },
  { label: 'Unidentified Handwritten Payment #2', searchHint: '', amountPaid: 900, note: 'Pending customer confirmation' },
  { label: 'Unidentified Handwritten Payment #3', searchHint: '', amountPaid: 4000, note: 'Pending customer confirmation' },
  { label: 'Unidentified Handwritten Payment #4', searchHint: '', amountPaid: 2500, note: 'Pending customer confirmation' },
  { label: 'Unidentified Handwritten Payment #5', searchHint: '', amountPaid: 2300, note: 'Pending customer confirmation' },
  { label: 'Unidentified Handwritten Payment #6', searchHint: '', amountPaid: 700, note: 'Pending customer confirmation' },
  { label: 'Unidentified Handwritten Payment #7', searchHint: '', amountPaid: 1700, note: 'Pending customer confirmation' },
  { label: 'Unidentified Handwritten Payment #8', searchHint: '', amountPaid: 1000, note: 'Pending customer confirmation' },
  { label: 'Unidentified Handwritten Payment #9', searchHint: '', amountPaid: 1000, note: 'Pending customer confirmation' },
  { label: 'Unidentified Handwritten Payment #10', searchHint: '', amountPaid: 5000, note: 'Pending customer confirmation' }
];
