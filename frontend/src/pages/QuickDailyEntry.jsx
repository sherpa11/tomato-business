import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Plus,
  Trash2,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  ClipboardList,
  Receipt,
  CreditCard,
  Package,
  Sparkles,
  Eye,
  X,
  FileText,
  IndianRupee,
  RefreshCw,
  Clock
} from 'lucide-react';
import { buyersAPI, dashboardAPI, transactionsAPI } from '../api/client';
import { useDate } from '../context/DateContext';
import SearchableBuyerSelect from '../components/common/SearchableBuyerSelect';
import { formatCurrency, formatBalance, formatDate } from '../utils/formatters';
import {
  computeQuickEntryRow,
  computeQuickEntrySummary,
  findSuggestedBuyers,
  parseHandwrittenLines,
  HANDWRITTEN_SHEET_PAYMENTS
} from '../utils/quickEntryHelpers';

const createEmptyRow = (defaultRate = '600') => ({
  id: `row_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
  buyerId: '',
  bigBoxes: '',
  smallBoxes: '',
  ratePerBigBox: String(defaultRate || '600'),
  amountPaid: '',
  notes: '',
  showSmall: false
});

const generateBatchId = () => {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `bulk_${crypto.randomUUID()}`;
  }
  return `bulk_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
};

export default function QuickDailyEntry() {
  const navigate = useNavigate();
  const { operationalDate, setOperationalDate, resetToToday, isToday } = useDate();

  const [buyers, setBuyers] = useState([]);
  const [existingTally, setExistingTally] = useState([]);
  const [loadingData, setLoadingData] = useState(true);
  const [loadError, setLoadError] = useState('');

  // Today's default box rate: ₹600
  const [defaultRate, setDefaultRate] = useState('600');

  // Editable bulk rows
  const [rows, setRows] = useState(() => [
    createEmptyRow('600'),
    createEmptyRow('600'),
    createEmptyRow('600')
  ]);

  // Handwritten Sheet / Pending Confirmation Queue
  const [showMatcher, setShowMatcher] = useState(false);
  const [shorthandInput, setShorthandInput] = useState('');
  const [pendingEntries, setPendingEntries] = useState([]);

  // Review & Save state
  const [reviewOpen, setReviewOpen] = useState(false);
  const [batchId, setBatchId] = useState(() => generateBatchId());
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saveResult, setSaveResult] = useState(null);

  const rowRefs = useRef({});

  const loadReferenceData = useCallback(async () => {
    setLoadingData(true);
    setLoadError('');
    try {
      const [buyersRes, dashRes] = await Promise.all([
        buyersAPI.getBuyers({ active: true, dropdown: true }),
        dashboardAPI.getSummary(operationalDate)
      ]);
      if (buyersRes?.success) {
        setBuyers(buyersRes.buyers || []);
      }
      if (dashRes?.success) {
        setExistingTally(dashRes.todayTally || []);
      }
    } catch (err) {
      setLoadError(err.message || 'Failed to load customers and existing daily tally');
    } finally {
      setLoadingData(false);
    }
  }, [operationalDate]);

  useEffect(() => {
    loadReferenceData();
  }, [loadReferenceData]);

  // Buyer lookup map
  const buyerMap = useMemo(() => {
    const map = new Map();
    buyers.forEach((b) => map.set(String(b._id), b));
    return map;
  }, [buyers]);

  // Existing transactions today per buyerId (for duplicate-bill / duplicate-payment awareness)
  const existingTodayByBuyer = useMemo(() => {
    const map = new Map();
    existingTally.forEach((tx) => {
      if (tx.isVoid || !tx.buyerId) return;
      const key = String(tx.buyerId);
      if (!map.has(key)) {
        map.set(key, {
          count: 0,
          billAmount: 0,
          amountPaid: 0,
          bigBoxes: 0,
          smallBoxes: 0
        });
      }
      const entry = map.get(key);
      entry.count += 1;
      entry.billAmount += Number(tx.todayBill) || 0;
      entry.amountPaid += Number(tx.paid) || 0;
      entry.bigBoxes += Number(tx.bigBoxes) || 0;
      entry.smallBoxes += Number(tx.smallBoxes) || 0;
    });
    return map;
  }, [existingTally]);

  // Track duplicate buyer selections within current bulk sheet
  const sheetCountByBuyer = useMemo(() => {
    const map = new Map();
    rows.forEach((r) => {
      if (!r.buyerId) return;
      const key = String(r.buyerId);
      map.set(key, (map.get(key) || 0) + 1);
    });
    return map;
  }, [rows]);

  // Computed rows & live totals
  const computedRows = useMemo(() => {
    return rows.map((row) => ({
      row,
      ...computeQuickEntryRow(row, buyerMap)
    }));
  }, [rows, buyerMap]);

  const summary = useMemo(() => {
    return computeQuickEntrySummary(computedRows);
  }, [computedRows]);

  const readyEntries = useMemo(() => {
    return computedRows.filter((item) => item.status === 'READY');
  }, [computedRows]);

  const unconfirmedRows = useMemo(() => {
    return computedRows.filter((item) => item.status === 'PENDING_CUSTOMER');
  }, [computedRows]);

  const invalidRows = useMemo(() => {
    return computedRows.filter((item) => item.status === 'INVALID_RATE' || item.status === 'INVALID_VALUE');
  }, [computedRows]);

  // Row Actions
  const handleAddRows = (count = 1, focusNew = false) => {
    const newRows = Array.from({ length: count }, () => createEmptyRow(defaultRate));
    setRows((prev) => [...prev, ...newRows]);
    if (focusNew && newRows[0]) {
      setTimeout(() => {
        const el = rowRefs.current[newRows[0].id];
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 60);
    }
  };

  const handleRemoveRow = (rowId) => {
    setRows((prev) => {
      if (prev.length <= 1) {
        return [createEmptyRow(defaultRate)];
      }
      return prev.filter((r) => r.id !== rowId);
    });
  };

  const handleRowChange = (rowId, field, value) => {
    setRows((prev) =>
      prev.map((r) => (r.id === rowId ? { ...r, [field]: value } : r))
    );
  };

  const handleApplyDefaultRate = (overwriteAll = false) => {
    const cleanRate = String(Math.round(Number(defaultRate) || 600));
    setRows((prev) =>
      prev.map((r) => {
        if (overwriteAll || !r.ratePerBigBox || Number(r.ratePerBigBox) <= 0) {
          return { ...r, ratePerBigBox: cleanRate };
        }
        return r;
      })
    );
  };

  const handleToggleSmallBoxes = (rowId) => {
    setRows((prev) =>
      prev.map((r) => (r.id === rowId ? { ...r, showSmall: !r.showSmall } : r))
    );
  };

  // Handwritten / Shorthand Pending Queue handlers
  const handleParseShorthand = () => {
    if (!shorthandInput.trim()) return;
    const parsed = parseHandwrittenLines(shorthandInput, buyers);
    setPendingEntries((prev) => [...prev, ...parsed]);
    setShorthandInput('');
  };

  const handleLoadHandwrittenPaymentsTemplate = () => {
    const items = HANDWRITTEN_SHEET_PAYMENTS.map((item, idx) => ({
      id: `hw_${Date.now()}_${idx}`,
      rawText: `${item.label} - ₹${item.amountPaid.toLocaleString('en-IN')}`,
      hint: item.label,
      bigBoxes: 0,
      amountPaid: item.amountPaid,
      notes: item.note,
      suggestedBuyers: item.searchHint ? findSuggestedBuyers(item.searchHint, buyers, 5) : [],
      confirmedBuyerId: ''
    }));
    setPendingEntries(items);
  };

  const handleConfirmPendingEntry = (pendingId, selectedBuyerId) => {
    const pendingItem = pendingEntries.find((p) => p.id === pendingId);
    if (!pendingItem || !selectedBuyerId) return;

    setRows((prev) => {
      // Check if an empty row exists we can fill, or if customer already exists in sheet with no payment yet
      const existingIdx = prev.findIndex(
        (r) =>
          String(r.buyerId) === String(selectedBuyerId) &&
          Number(r.amountPaid || 0) === 0 &&
          pendingItem.amountPaid > 0 &&
          pendingItem.bigBoxes === 0
      );
      if (existingIdx !== -1) {
        const next = [...prev];
        next[existingIdx] = {
          ...next[existingIdx],
          amountPaid: String(pendingItem.amountPaid),
          notes: pendingItem.notes || next[existingIdx].notes
        };
        return next;
      }

      const emptyIdx = prev.findIndex(
        (r) => !r.buyerId && !r.bigBoxes && !r.smallBoxes && !r.amountPaid
      );
      const newRow = {
        ...createEmptyRow(defaultRate),
        buyerId: selectedBuyerId,
        bigBoxes: pendingItem.bigBoxes > 0 ? String(pendingItem.bigBoxes) : '',
        amountPaid: pendingItem.amountPaid > 0 ? String(pendingItem.amountPaid) : '',
        notes: pendingItem.notes || ''
      };

      if (emptyIdx !== -1) {
        const next = [...prev];
        next[emptyIdx] = newRow;
        return next;
      }
      return [...prev, newRow];
    });

    setPendingEntries((prev) => prev.filter((p) => p.id !== pendingId));
  };

  const handleRemovePendingEntry = (pendingId) => {
    setPendingEntries((prev) => prev.filter((p) => p.id !== pendingId));
  };

  // Open Review Screen
  const handleOpenReview = () => {
    setSaveError('');
    if (readyEntries.length === 0) {
      setSaveError('Please enter at least one valid customer bill or payment before reviewing.');
      return;
    }
    if (invalidRows.length > 0) {
      setSaveError('Please fix rows with invalid rate or negative values before saving.');
      return;
    }
    setBatchId(generateBatchId());
    setReviewOpen(true);
  };

  // Confirm & Submit Bulk Batch
  const handleConfirmSave = async () => {
    if (saving || readyEntries.length === 0) return;

    setSaving(true);
    setSaveError('');
    try {
      const payloadEntries = readyEntries.map(({ row, bigBoxes, smallBoxes, ratePerBigBox, amountPaid }) => ({
        buyerId: row.buyerId,
        bigBoxes,
        smallBoxes,
        ratePerBigBox: bigBoxes > 0 || smallBoxes > 0 ? ratePerBigBox : 0,
        amountPaid,
        notes: row.notes || ''
      }));

      const res = await transactionsAPI.createBulk({
        transactionDate: operationalDate,
        batchId,
        entries: payloadEntries
      });

      if (res.success) {
        setSaveResult(res);
        setReviewOpen(false);
        // Refresh buyer balances & tally for any subsequent entries
        await loadReferenceData();
      }
    } catch (err) {
      setSaveError(err.message || 'Failed to save bulk daily entries');
    } finally {
      setSaving(false);
    }
  };

  const handleStartNewBatch = () => {
    setSaveResult(null);
    setRows([createEmptyRow(defaultRate), createEmptyRow(defaultRate), createEmptyRow(defaultRate)]);
    setBatchId(generateBatchId());
    setSaveError('');
  };

  const pendingPaymentsTotal = pendingEntries.reduce((sum, p) => sum + (Number(p.amountPaid) || 0), 0);

  return (
    <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-6 space-y-4 sm:space-y-5">
      {/* Top Navigation & Header */}
      <div className="bg-white rounded-2xl border border-slate-200/90 p-4 sm:p-5 shadow-xs space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex items-start sm:items-center gap-3">
            <Link
              to="/"
              className="w-9 h-9 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center transition-colors shrink-0"
              title="Back to Dashboard"
            >
              <ArrowLeft className="w-4 h-4" />
            </Link>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg sm:text-xl font-black text-slate-900 tracking-tight">
                  Quick Daily Entry
                </h1>
                <span className="text-[11px] font-bold bg-red-50 text-red-700 border border-red-200 px-2 py-0.5 rounded-full">
                  Bulk Bills & Payments
                </span>
              </div>
              <p className="text-xs text-slate-500 font-medium mt-0.5">
                Enter multiple customer bills and payments in one sheet, verify totals, and save safely.
              </p>
            </div>
          </div>

          {/* Operational Date & Default Rate Toolbar */}
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            {/* Operational Date */}
            <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-1.5">
              <span className="text-[11px] font-bold text-slate-500">Date:</span>
              <input
                type="date"
                value={operationalDate}
                onChange={(e) => setOperationalDate(e.target.value)}
                className="text-xs font-bold text-slate-900 bg-transparent focus:outline-none font-mono cursor-pointer"
              />
              {!isToday && (
                <button
                  type="button"
                  onClick={resetToToday}
                  className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-red-50 text-red-700 border border-red-200 cursor-pointer hover:bg-red-100"
                >
                  Today
                </button>
              )}
            </div>

            {/* Default Rate Control (₹600) */}
            <div className="flex items-center gap-1.5 bg-amber-50/80 border border-amber-200 rounded-xl px-2.5 py-1">
              <span className="text-[11px] font-bold text-amber-900">Default Rate:</span>
              <div className="relative flex items-center">
                <span className="text-xs font-bold text-amber-800 mr-0.5">₹</span>
                <input
                  type="number"
                  inputMode="numeric"
                  step="1"
                  min="1"
                  value={defaultRate}
                  onChange={(e) => setDefaultRate(e.target.value.replace(/[^0-9]/g, ''))}
                  className="w-14 text-xs font-black font-mono text-slate-900 bg-white border border-amber-300 rounded-lg px-1.5 py-1 focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>
              <button
                type="button"
                onClick={() => handleApplyDefaultRate(true)}
                className="text-[11px] font-bold px-2 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white cursor-pointer transition-colors"
                title="Apply this rate to all rows in the table"
              >
                Apply All
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowMatcher((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                showMatcher || pendingEntries.length > 0
                  ? 'bg-purple-50 text-purple-800 border-purple-300 shadow-2xs'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 text-purple-600" />
              <span>Sheet Matcher</span>
              {pendingEntries.length > 0 && (
                <span className="bg-purple-600 text-white text-[10px] font-extrabold px-1.5 py-0.2 rounded-full">
                  {pendingEntries.length} Pending
                </span>
              )}
            </button>
          </div>
        </div>

        {/* Existing Operational Date Safety Banner */}
        <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200/80 rounded-xl px-3.5 py-2.5 text-xs">
          <div className="flex items-center gap-2 text-slate-700">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>
              <strong>{existingTally.length}</strong> existing {existingTally.length === 1 ? 'entry' : 'entries'} on{' '}
              <span className="font-mono font-bold">{formatDate(operationalDate)}</span> will be{' '}
              <strong className="text-slate-900">preserved untouched</strong>. New entries below are added safely.
            </span>
          </div>
          <button
            type="button"
            onClick={loadReferenceData}
            disabled={loadingData}
            className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-600 hover:text-slate-900 cursor-pointer"
          >
            <RefreshCw className={`w-3 h-3 ${loadingData ? 'animate-spin' : ''}`} />
            <span>Refresh Balances</span>
          </button>
        </div>
      </div>

      {/* Save Success Screen */}
      {saveResult && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-5 sm:p-6 shadow-xs space-y-4 animate-in fade-in duration-150">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <div className="flex-1">
              <h2 className="text-base sm:text-lg font-black text-emerald-950">
                {saveResult.duplicatePrevented
                  ? 'Duplicate Submission Prevented'
                  : 'Daily Entries Saved Successfully!'}
              </h2>
              <p className="text-xs sm:text-sm text-emerald-800 font-medium mt-0.5">
                {saveResult.message} for operational date{' '}
                <span className="font-mono font-bold">{formatDate(operationalDate)}</span>.
              </p>
              {saveResult.summary && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mt-3">
                  <div className="bg-white/90 border border-emerald-200 rounded-xl p-2.5">
                    <span className="text-[10px] font-bold text-slate-500 uppercase block">Entries Saved</span>
                    <span className="text-base font-black text-slate-900 font-mono">{saveResult.summary.totalEntries}</span>
                  </div>
                  <div className="bg-white/90 border border-emerald-200 rounded-xl p-2.5">
                    <span className="text-[10px] font-bold text-slate-500 uppercase block">Boxes Sold</span>
                    <span className="text-base font-black text-red-700 font-mono">{saveResult.summary.totalBigEquivalent} Big Eqv</span>
                  </div>
                  <div className="bg-white/90 border border-emerald-200 rounded-xl p-2.5">
                    <span className="text-[10px] font-bold text-slate-500 uppercase block">Bills Total</span>
                    <span className="text-base font-black text-slate-900 font-mono">{formatCurrency(saveResult.summary.totalBillAmount)}</span>
                  </div>
                  <div className="bg-white/90 border border-emerald-200 rounded-xl p-2.5">
                    <span className="text-[10px] font-bold text-slate-500 uppercase block">Payments Total</span>
                    <span className="text-base font-black text-emerald-700 font-mono">{formatCurrency(saveResult.summary.totalAmountPaid)}</span>
                  </div>
                </div>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => navigate('/')}
              className="px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer transition-colors"
            >
              View Dashboard & Print Bills
            </button>
            <button
              type="button"
              onClick={handleStartNewBatch}
              className="px-4 py-2.5 rounded-xl bg-white hover:bg-emerald-100 text-emerald-800 border border-emerald-300 text-xs font-bold cursor-pointer transition-colors"
            >
              Enter Another Batch
            </button>
          </div>
        </div>
      )}

      {/* Error Alerts */}
      {(loadError || saveError) && (
        <div className="p-3.5 bg-red-50 border border-red-200 text-red-700 text-xs sm:text-sm rounded-xl flex items-center gap-2.5">
          <AlertCircle className="w-5 h-5 shrink-0" />
          <span className="font-semibold">{loadError || saveError}</span>
        </div>
      )}

      {/* Optional Handwritten Sheet / Pending Confirmation Matcher */}
      {showMatcher && (
        <div className="bg-white rounded-2xl border border-purple-200 shadow-xs p-4 sm:p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-purple-100 pb-3">
            <div>
              <h2 className="text-sm sm:text-base font-black text-slate-900 flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-purple-600" />
                <span>Handwritten Sheet Matcher & Pending Queue</span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Type or paste handwritten entries (e.g. <code className="bg-slate-100 px-1 rounded">PVT 4100</code> or <code className="bg-slate-100 px-1 rounded">4 royal</code>). Unclear names stay pending until you manually confirm the registered customer.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleLoadHandwrittenPaymentsTemplate}
                className="px-3 py-1.5 rounded-xl bg-purple-50 hover:bg-purple-100 text-purple-800 border border-purple-200 text-xs font-bold cursor-pointer transition-colors"
                title="Load the 10 handwritten sheet payment amounts (Total ₹23,200) for manual customer confirmation"
              >
                Load Sheet Payments (₹23,200)
              </button>
              <button
                type="button"
                onClick={() => setShowMatcher(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* Shorthand Paste Box */}
            <div className="space-y-2">
              <label className="block text-xs font-bold text-slate-700">
                Quick Shorthand Lines (1 per line)
              </label>
              <textarea
                rows={4}
                value={shorthandInput}
                onChange={(e) => setShorthandInput(e.target.value)}
                placeholder={'PVT 4100\nSuresh 5000\n900\n4 royal'}
                className="w-full text-xs font-mono text-slate-800 bg-slate-50 border border-slate-300 rounded-xl p-2.5 focus:outline-none focus:ring-2 focus:ring-purple-500"
              />
              <button
                type="button"
                onClick={handleParseShorthand}
                disabled={!shorthandInput.trim()}
                className="w-full py-2 rounded-xl bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer transition-colors"
              >
                Add to Pending Confirmation Queue
              </button>
            </div>

            {/* Pending Confirmation List */}
            <div className="lg:col-span-2 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-amber-600" />
                  <span>Pending Customer Confirmation ({pendingEntries.length})</span>
                </span>
                {pendingEntries.length > 0 && (
                  <span className="text-xs font-mono font-bold text-purple-800">
                    Pending Payments: {formatCurrency(pendingPaymentsTotal)}
                  </span>
                )}
              </div>

              {pendingEntries.length === 0 ? (
                <div className="p-6 bg-slate-50 border border-dashed border-slate-300 rounded-xl text-center text-xs text-slate-500">
                  No unidentified entries pending. All entries are verified!
                </div>
              ) : (
                <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                  {pendingEntries.map((item) => (
                    <div
                      key={item.id}
                      className="p-3 bg-amber-50/60 border border-amber-200 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[10px] font-extrabold uppercase bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded border border-amber-200">
                            Pending
                          </span>
                          <span className="text-xs font-bold text-slate-900">{item.hint}</span>
                          {item.amountPaid > 0 && (
                            <span className="text-xs font-mono font-black text-emerald-700">
                              Paid {formatCurrency(item.amountPaid)}
                            </span>
                          )}
                          {item.bigBoxes > 0 && (
                            <span className="text-xs font-mono font-black text-red-700">
                              {item.bigBoxes} Big Boxes
                            </span>
                          )}
                        </div>

                        {/* Suggested matches for manual confirmation (never auto-assigned!) */}
                        {item.suggestedBuyers.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5 mt-2">
                            <span className="text-[10px] font-bold text-slate-500 uppercase">Suggested:</span>
                            {item.suggestedBuyers.map((sb) => (
                              <button
                                key={sb._id}
                                type="button"
                                onClick={() => handleConfirmPendingEntry(item.id, sb._id)}
                                className="text-[11px] font-bold px-2 py-0.5 rounded-lg bg-white hover:bg-emerald-50 text-slate-800 hover:text-emerald-800 border border-slate-300 hover:border-emerald-300 cursor-pointer transition-colors"
                              >
                                Confirm: {sb.name}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 w-full sm:w-64 shrink-0">
                        <div className="flex-1">
                          <SearchableBuyerSelect
                            buyers={buyers}
                            value=""
                            placeholder="Confirm registered buyer..."
                            onChange={(bId) => {
                              if (bId) handleConfirmPendingEntry(item.id, bId);
                            }}
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemovePendingEntry(item.id)}
                          className="p-2 text-slate-400 hover:text-red-600 rounded-lg hover:bg-red-50 cursor-pointer shrink-0"
                          title="Remove pending entry"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* LIVE SUMMARY BAR */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 sm:gap-3">
        <div className="bg-white rounded-2xl border border-slate-200/90 p-3 sm:p-3.5 shadow-2xs">
          <span className="text-[10px] sm:text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
            Customers Billed
          </span>
          <div className="flex items-baseline gap-1.5 mt-1">
            <span className="text-lg sm:text-xl font-black text-slate-900 font-mono">
              {summary.customersBilled}
            </span>
            {summary.paymentOnlyCount > 0 && (
              <span className="text-[11px] font-bold text-blue-600">
                +{summary.paymentOnlyCount} pay-only
              </span>
            )}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/90 p-3 sm:p-3.5 shadow-2xs">
          <span className="text-[10px] sm:text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
            Total Boxes Sold
          </span>
          <div className="text-lg sm:text-xl font-black text-red-700 font-mono mt-1">
            {summary.totalBigEquivalent} <span className="text-xs font-bold text-slate-500">Big Eq</span>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/90 p-3 sm:p-3.5 shadow-2xs">
          <span className="text-[10px] sm:text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
            Total Bill Amount
          </span>
          <div className="text-lg sm:text-xl font-black text-slate-900 font-mono mt-1">
            {formatCurrency(summary.totalBillAmount)}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/90 p-3 sm:p-3.5 shadow-2xs">
          <span className="text-[10px] sm:text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
            Total Payments
          </span>
          <div className="text-lg sm:text-xl font-black text-emerald-700 font-mono mt-1">
            {formatCurrency(summary.totalAmountPaid)}
          </div>
        </div>

        <div className="col-span-2 sm:col-span-1 bg-white rounded-2xl border border-amber-200/90 p-3 sm:p-3.5 shadow-2xs">
          <span className="text-[10px] sm:text-[11px] font-bold text-amber-800 uppercase tracking-wider block">
            Total Outstanding
          </span>
          <div className="text-lg sm:text-xl font-black text-amber-800 font-mono mt-1">
            {formatCurrency(summary.totalNewBalance)}
          </div>
        </div>
      </div>

      {/* Warning Banner if any rows lack customer confirmation */}
      {unconfirmedRows.length > 0 && (
        <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl flex items-center justify-between gap-2 text-xs text-amber-900">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>
              <strong>{unconfirmedRows.length}</strong> {unconfirmedRows.length === 1 ? 'row has' : 'rows have'} amounts/boxes entered without a selected registered customer. Select the customer to include them, or they will remain unsaved.
            </span>
          </div>
        </div>
      )}

      {/* EDITABLE BULK ENTRY TABLE (Desktop >= 768px) */}
      <div className="hidden md:block bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-visible">
        <div className="overflow-x-auto lg:overflow-visible">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-black uppercase tracking-wider text-slate-600">
                <th className="py-3 px-2.5 text-center w-9 rounded-tl-2xl">#</th>
                <th className="py-3 px-3 min-w-[230px]">Customer</th>
                <th className="py-3 px-3 text-right w-28">Old Balance</th>
                <th className="py-3 px-2.5 text-center w-32">Boxes</th>
                <th className="py-3 px-2.5 text-center w-24">Rate (₹)</th>
                <th className="py-3 px-3 text-right w-28">Today's Bill</th>
                <th className="py-3 px-2.5 text-right w-32">Amount Paid</th>
                <th className="py-3 px-3 text-right w-32">New Balance</th>
                <th className="py-3 px-2 text-center w-12 rounded-tr-2xl"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {computedRows.map((item, idx) => {
                const { row } = item;
                const existingToday = row.buyerId ? existingTodayByBuyer.get(String(row.buyerId)) : null;
                const duplicateInSheet = row.buyerId && (sheetCountByBuyer.get(String(row.buyerId)) || 0) > 1;
                const oldBalDisplay = formatBalance(item.oldBalance);
                const newBalDisplay = formatBalance(item.newBalance);

                return (
                  <tr
                    key={row.id}
                    ref={(el) => {
                      rowRefs.current[row.id] = el;
                    }}
                    className={`transition-colors ${
                      item.status === 'PENDING_CUSTOMER'
                        ? 'bg-amber-50/40'
                        : item.status === 'READY'
                        ? 'hover:bg-slate-50/80'
                        : 'hover:bg-slate-50/40'
                    }`}
                  >
                    {/* Row Number */}
                    <td className="py-2.5 px-2.5 text-center font-mono text-xs font-bold text-slate-400">
                      {idx + 1}
                    </td>

                    {/* Customer Searchable Dropdown */}
                    <td className="py-2.5 px-3 align-top">
                      <SearchableBuyerSelect
                        buyers={buyers}
                        value={row.buyerId}
                        placeholder="Search registered customer..."
                        onChange={(selectedId) => handleRowChange(row.id, 'buyerId', selectedId)}
                      />
                      {existingToday && (
                        <span className="inline-block text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded mt-1">
                          Already today: {existingToday.bigBoxes > 0 ? `${existingToday.bigBoxes}B ` : ''}
                          {existingToday.billAmount > 0 ? `${formatCurrency(existingToday.billAmount)} bill ` : ''}
                          {existingToday.amountPaid > 0 ? `/ ${formatCurrency(existingToday.amountPaid)} paid` : ''}
                        </span>
                      )}
                      {duplicateInSheet && (
                        <span className="inline-block text-[10px] font-bold text-blue-700 bg-blue-50 border border-blue-200 px-1.5 py-0.5 rounded mt-1 ml-1">
                          Multiple rows in sheet
                        </span>
                      )}
                      {item.status === 'PENDING_CUSTOMER' && (
                        <span className="inline-block text-[10px] font-bold text-amber-800 bg-amber-100 border border-amber-300 px-1.5 py-0.5 rounded mt-1">
                          Pending: confirm customer
                        </span>
                      )}
                    </td>

                    {/* Old Balance */}
                    <td className="py-2.5 px-3 text-right align-middle">
                      {item.buyer ? (
                        <span className={`inline-block font-mono font-bold text-xs px-2 py-1 rounded-lg border ${oldBalDisplay.color}`}>
                          {oldBalDisplay.text}
                        </span>
                      ) : (
                        <span className="text-xs text-slate-400 font-mono">—</span>
                      )}
                    </td>

                    {/* Boxes (Big + optional Small) */}
                    <td className="py-2.5 px-2.5 align-top">
                      <div className="flex items-center gap-1">
                        <input
                          type="number"
                          inputMode="numeric"
                          min="0"
                          step="1"
                          placeholder="Big"
                          value={row.bigBoxes}
                          onChange={(e) => handleRowChange(row.id, 'bigBoxes', e.target.value)}
                          className="w-full h-10 px-2 text-center font-mono font-black text-sm text-slate-900 bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-500"
                          aria-label={`Row ${idx + 1} Big Boxes`}
                        />
                        <button
                          type="button"
                          tabIndex={-1}
                          onClick={() => handleToggleSmallBoxes(row.id)}
                          className={`h-10 px-1.5 rounded-lg text-[10px] font-bold border cursor-pointer shrink-0 ${
                            row.showSmall || Number(row.smallBoxes) > 0
                              ? 'bg-red-50 text-red-700 border-red-200'
                              : 'bg-slate-50 text-slate-500 border-slate-200 hover:bg-slate-100'
                          }`}
                          title="Toggle Small Boxes (2 Small = 1 Big)"
                        >
                          +S
                        </button>
                      </div>
                      {(row.showSmall || Number(row.smallBoxes) > 0) && (
                        <input
                          type="number"
                          inputMode="numeric"
                          min="0"
                          step="1"
                          placeholder="Small"
                          value={row.smallBoxes}
                          onChange={(e) => handleRowChange(row.id, 'smallBoxes', e.target.value)}
                          className="w-full h-8 px-2 mt-1 text-center font-mono font-bold text-xs text-slate-700 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-500"
                          aria-label={`Row ${idx + 1} Small Boxes`}
                        />
                      )}
                    </td>

                    {/* Rate */}
                    <td className="py-2.5 px-2.5 align-top">
                      <input
                        type="number"
                        inputMode="numeric"
                        min="0"
                        step="1"
                        placeholder="600"
                        value={row.ratePerBigBox}
                        onChange={(e) =>
                          handleRowChange(row.id, 'ratePerBigBox', e.target.value.replace(/[^0-9]/g, ''))
                        }
                        className="w-full h-10 px-2 text-right font-mono font-bold text-sm text-slate-900 bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-500"
                        aria-label={`Row ${idx + 1} Rate`}
                      />
                    </td>

                    {/* Today's Bill */}
                    <td className="py-2.5 px-3 text-right align-middle font-mono font-black text-sm text-slate-900">
                      {item.todayBill > 0 ? formatCurrency(item.todayBill) : '—'}
                    </td>

                    {/* Amount Paid */}
                    <td className="py-2.5 px-2.5 align-top">
                      <input
                        type="number"
                        inputMode="numeric"
                        min="0"
                        step="1"
                        placeholder="0"
                        value={row.amountPaid}
                        onChange={(e) =>
                          handleRowChange(row.id, 'amountPaid', e.target.value.replace(/[^0-9]/g, ''))
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && idx === computedRows.length - 1) {
                            e.preventDefault();
                            handleAddRows(1, true);
                          }
                        }}
                        className="w-full h-10 px-2.5 text-right font-mono font-black text-sm text-emerald-700 bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
                        aria-label={`Row ${idx + 1} Amount Paid`}
                      />
                    </td>

                    {/* New Balance */}
                    <td className="py-2.5 px-3 text-right align-middle">
                      {item.buyer || item.hasAnyValues ? (
                        <span className={`inline-block font-mono font-black text-xs px-2.5 py-1 rounded-lg border ${newBalDisplay.color}`}>
                          {newBalDisplay.text}
                        </span>
                      ) : (
                        <span className="text-xs text-slate-400 font-mono">—</span>
                      )}
                    </td>

                    {/* Remove */}
                    <td className="py-2.5 px-2 text-center align-middle">
                      <button
                        type="button"
                        tabIndex={-1}
                        onClick={() => handleRemoveRow(row.id)}
                        className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
                        title="Remove row"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>

            {/* Live Table Footer Totals */}
            <tfoot>
              <tr className="bg-slate-50 border-t-2 border-slate-200 text-xs font-black text-slate-900">
                <td className="py-3.5 px-2.5 text-center rounded-bl-2xl">#</td>
                <td className="py-3.5 px-3 uppercase tracking-wider">
                  Live Totals ({summary.readyCount} ready)
                </td>
                <td className="py-3.5 px-3 text-right text-slate-400 font-mono">—</td>
                <td className="py-3.5 px-2.5 text-center font-mono text-red-700">
                  {summary.totalBigEquivalent} Big Eq
                </td>
                <td className="py-3.5 px-2.5 text-center text-slate-400 font-mono">—</td>
                <td className="py-3.5 px-3 text-right font-mono text-sm text-slate-900">
                  {formatCurrency(summary.totalBillAmount)}
                </td>
                <td className="py-3.5 px-2.5 text-right font-mono text-sm text-emerald-700">
                  {formatCurrency(summary.totalAmountPaid)}
                </td>
                <td className="py-3.5 px-3 text-right font-mono text-sm text-amber-800">
                  {formatCurrency(summary.totalNewBalance)}
                </td>
                <td className="py-3.5 px-2 rounded-br-2xl"></td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      {/* MOBILE CARD ENTRY LIST (< 768px) */}
      <div className="md:hidden space-y-3">
        {computedRows.map((item, idx) => {
          const { row } = item;
          const existingToday = row.buyerId ? existingTodayByBuyer.get(String(row.buyerId)) : null;
          const oldBalDisplay = formatBalance(item.oldBalance);
          const newBalDisplay = formatBalance(item.newBalance);

          return (
            <div
              key={row.id}
              className={`bg-white rounded-2xl border p-3.5 shadow-xs space-y-3 ${
                item.status === 'PENDING_CUSTOMER' ? 'border-amber-300 bg-amber-50/20' : 'border-slate-200/90'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-black text-slate-500 uppercase tracking-wider">
                  Entry #{idx + 1}
                </span>
                <div className="flex items-center gap-2">
                  {item.buyer && (
                    <span className={`font-mono font-bold text-[11px] px-2 py-0.5 rounded-md border ${oldBalDisplay.color}`}>
                      Old: {oldBalDisplay.text}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => handleRemoveRow(row.id)}
                    className="p-1.5 text-slate-400 hover:text-red-600 rounded-lg hover:bg-red-50 cursor-pointer"
                    title="Remove row"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Customer Search */}
              <div>
                <SearchableBuyerSelect
                  buyers={buyers}
                  value={row.buyerId}
                  placeholder="Search registered customer..."
                  onChange={(selectedId) => handleRowChange(row.id, 'buyerId', selectedId)}
                />
                {existingToday && (
                  <p className="text-[10px] font-bold text-amber-700 mt-1">
                    Existing today: {existingToday.bigBoxes}B / {formatCurrency(existingToday.billAmount)} bill / {formatCurrency(existingToday.amountPaid)} paid
                  </p>
                )}
              </div>

              {/* Boxes, Rate, Amount Paid */}
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                    Big Boxes
                  </label>
                  <input
                    type="number"
                    inputMode="numeric"
                    min="0"
                    step="1"
                    placeholder="0"
                    value={row.bigBoxes}
                    onChange={(e) => handleRowChange(row.id, 'bigBoxes', e.target.value)}
                    className="w-full h-10 px-2 text-center font-mono font-black text-sm text-slate-900 bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-500"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                    Rate (₹)
                  </label>
                  <input
                    type="number"
                    inputMode="numeric"
                    min="0"
                    step="1"
                    placeholder="600"
                    value={row.ratePerBigBox}
                    onChange={(e) =>
                      handleRowChange(row.id, 'ratePerBigBox', e.target.value.replace(/[^0-9]/g, ''))
                    }
                    className="w-full h-10 px-2 text-center font-mono font-bold text-sm text-slate-900 bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-500"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-emerald-700 uppercase mb-1">
                    Paid (₹)
                  </label>
                  <input
                    type="number"
                    inputMode="numeric"
                    min="0"
                    step="1"
                    placeholder="0"
                    value={row.amountPaid}
                    onChange={(e) =>
                      handleRowChange(row.id, 'amountPaid', e.target.value.replace(/[^0-9]/g, ''))
                    }
                    className="w-full h-10 px-2 text-center font-mono font-black text-sm text-emerald-700 bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>

              {/* Optional Small Boxes Toggle on Mobile */}
              <div className="flex items-center justify-between text-xs pt-1 border-t border-slate-100">
                <div className="flex items-center gap-2">
                  <span className="text-slate-500 font-semibold">Bill:</span>
                  <span className="font-mono font-black text-slate-900">
                    {formatCurrency(item.todayBill)}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-500 font-semibold">New:</span>
                  <span className={`font-mono font-black text-xs px-2 py-0.5 rounded-md border ${newBalDisplay.color}`}>
                    {newBalDisplay.text}
                  </span>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Bottom Action Bar: Add Rows + Review & Save */}
      <div className="bg-white rounded-2xl border border-slate-200/90 p-3.5 sm:p-4 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handleAddRows(1, true)}
            className="inline-flex items-center gap-1.5 h-10 px-3.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Add Row</span>
          </button>
          <button
            type="button"
            onClick={() => handleAddRows(5, true)}
            className="inline-flex items-center gap-1.5 h-10 px-3.5 rounded-xl bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-bold transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Add 5 Rows</span>
          </button>
        </div>

        <div className="flex items-center gap-2.5 justify-end">
          <button
            type="button"
            onClick={handleOpenReview}
            disabled={readyEntries.length === 0 || saving}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 h-11 px-6 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-sm font-black shadow-xs transition-all active:scale-[0.98] cursor-pointer"
          >
            <Eye className="w-4 h-4" />
            <span>Review & Save ({readyEntries.length})</span>
          </button>
        </div>
      </div>

      {/* REVIEW SCREEN MODAL BEFORE SAVING */}
      {reviewOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-900/60 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget && !saving) setReviewOpen(false);
          }}
        >
          <div className="bg-white rounded-t-3xl sm:rounded-2xl max-w-4xl w-full p-4 sm:p-6 shadow-2xl border border-slate-200 max-h-[92vh] overflow-y-auto space-y-4">
            <div className="sm:hidden w-12 h-1.5 bg-slate-200 rounded-full mx-auto" />

            {/* Review Header */}
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3.5">
              <div>
                <h3 className="text-lg font-black text-slate-900">
                  Review Daily Entries Before Saving
                </h3>
                <p className="text-xs text-slate-500 font-medium mt-0.5">
                  Operating Date: <span className="font-mono font-bold text-slate-900">{formatDate(operationalDate)}</span> • Existing {existingTally.length} bills remain untouched.
                </p>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => setReviewOpen(false)}
                className="w-8 h-8 rounded-lg hover:bg-slate-100 flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Warnings for Unconfirmed or Duplicate-Today Buyers */}
            {(unconfirmedRows.length > 0 || pendingEntries.length > 0) && (
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <strong>Pending entries excluded:</strong> {unconfirmedRows.length + pendingEntries.length} unidentified{' '}
                  {unconfirmedRows.length + pendingEntries.length === 1 ? 'entry has' : 'entries have'} no confirmed registered customer and will stay pending without being saved.
                </div>
              </div>
            )}

            {saveError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 font-semibold flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{saveError}</span>
              </div>
            )}

            {/* Review Table */}
            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-left border-collapse text-xs sm:text-sm">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-black uppercase text-slate-600">
                    <th className="py-2.5 px-3">Customer</th>
                    <th className="py-2.5 px-3 text-right">Old Bal</th>
                    <th className="py-2.5 px-3 text-center">Boxes × Rate</th>
                    <th className="py-2.5 px-3 text-right">Today's Bill</th>
                    <th className="py-2.5 px-3 text-right">Paid</th>
                    <th className="py-2.5 px-3 text-right">New Bal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {readyEntries.map((item) => {
                    const { row, buyer, oldBalance, bigBoxes, smallBoxes, ratePerBigBox, todayBill, amountPaid, newBalance } = item;
                    const newBal = formatBalance(newBalance);
                    const hasExisting = existingTodayByBuyer.has(String(row.buyerId));

                    return (
                      <tr key={row.id} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-3">
                          <span className="font-bold text-slate-900 block">{buyer.name}</span>
                          {hasExisting && (
                            <span className="text-[10px] font-bold text-amber-700">
                              Also has earlier bill/payment today
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-slate-600">
                          {formatCurrency(oldBalance)}
                        </td>
                        <td className="py-2.5 px-3 text-center font-mono">
                          {item.hasBoxes ? (
                            <span className="inline-block px-2 py-0.5 rounded-full bg-red-50 text-red-700 text-xs font-bold border border-red-100">
                              {bigBoxes > 0 ? `${bigBoxes} Big` : ''}
                              {bigBoxes > 0 && smallBoxes > 0 ? ' + ' : ''}
                              {smallBoxes > 0 ? `${smallBoxes} Small` : ''} @ ₹{ratePerBigBox.toLocaleString('en-IN')}
                            </span>
                          ) : (
                            <span className="inline-block px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 text-xs font-bold border border-blue-100">
                              Payment Only
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900">
                          {todayBill > 0 ? formatCurrency(todayBill) : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold text-emerald-700">
                          {amountPaid > 0 ? formatCurrency(amountPaid) : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <span className={`inline-block font-mono font-black text-xs px-2 py-0.5 rounded-md border ${newBal.color}`}>
                            {newBal.text}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="bg-slate-100 border-t-2 border-slate-300 font-black text-xs sm:text-sm">
                    <td className="py-3 px-3 uppercase">
                      Total ({summary.readyCount} Entries)
                    </td>
                    <td className="py-3 px-3 text-right font-mono text-slate-400">—</td>
                    <td className="py-3 px-3 text-center font-mono text-red-700">
                      {summary.totalBigEquivalent} Big Eq
                    </td>
                    <td className="py-3 px-3 text-right font-mono text-slate-900">
                      {formatCurrency(summary.totalBillAmount)}
                    </td>
                    <td className="py-3 px-3 text-right font-mono text-emerald-700">
                      {formatCurrency(summary.totalAmountPaid)}
                    </td>
                    <td className="py-3 px-3 text-right font-mono text-amber-800">
                      {formatCurrency(summary.totalNewBalance)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>

            {/* Modal Footer */}
            <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={saving}
                onClick={() => setReviewOpen(false)}
                className="px-4 py-2.5 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                Back to Edit
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={handleConfirmSave}
                className="inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-black shadow-xs cursor-pointer transition-all active:scale-[0.98]"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>{saving ? 'Saving All Entries...' : `Confirm & Save All (${summary.readyCount})`}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
