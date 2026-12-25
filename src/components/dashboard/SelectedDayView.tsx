"use client";

import {
  useState,
  useTransition,
  useMemo,
  useCallback,
  memo,
  useEffect,
  useRef,
} from "react";
import { useDroppable, useDndMonitor } from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { format, addDays, subDays, isToday, parseISO } from "date-fns";
import { useAppStore } from "@/store/useAppStore";
import { useLocale } from "@/hooks/useLocale";
import {
  useTransactions,
  useDeleteTransaction,
  useSaveTransactionAsCard,
  useCopyFromYesterday,
  useUpdateTransaction,
  useCloneTransaction,
} from "@/hooks/useData";
import {
  formatVND,
  formatCompact,
  parseCompact,
  isValidCompactAmount,
} from "@/lib/currency";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  ChevronLeft,
  ChevronRight,
  TrendingDown,
  TrendingUp,
  CalendarDays,
  Pencil,
  Trash2,
  BookmarkPlus,
  GripVertical,
  Copy,
  CopyPlus,
  Loader2,
  LayoutList,
  Table2,
  Save,
} from "lucide-react";
import { EditTransactionDialog } from "./EditTransactionDialog";
import { TransactionTableView, type DraftEdit } from "./TransactionTableView";
import { useDashboardT } from "@/hooks/useDashboardT";
import { useAdStrategy } from "@/hooks/useAdStrategy";
import { SmartBanner } from "@/components/SmartBanner";
import { AdBanner } from "@/components/AdBanner";
import { toast } from "sonner";
import type { Transaction, TransactionType } from "@/types";

const EMPTY: Transaction[] = [];

export function SelectedDayView() {
  const locale = useLocale();
  const t = useDashboardT();
  const selectedDate = useAppStore((s) => s.selectedDate);
  const setSelectedDate = useAppStore((s) => s.setSelectedDate);
  const categories = useAppStore((s) => s.categories);
  // Granular selector: only re-renders when the selected date's transactions change
  const transactions =
    useAppStore((s) => s.transactionsByDate[s.selectedDate]) ?? EMPTY;
  const [, startTransition] = useTransition();

  useTransactions(selectedDate);
  const copyFromYesterday = useCopyFromYesterday();
  // Lift mutations to parent — avoids creating 2 mutation instances per TransactionItemFull
  const deleteTransaction = useDeleteTransaction();
  const saveAsCard = useSaveTransactionAsCard();
  const updateTransaction = useUpdateTransaction();
  const handleDelete = useCallback(
    (args: { id: string; date: string }) =>
      deleteTransaction.mutate(args, {
        onSuccess: () => {
          setDraftEdits((current) => {
            const next = { ...current };
            delete next[args.id];
            return next;
          });
        },
      }),
    [deleteTransaction],
  );
  const handleSave = useCallback(
    (txn: Transaction) => saveAsCard.mutate(txn),
    [saveAsCard],
  );
  const cloneTransaction = useCloneTransaction();
  const handleClone = useCallback(
    (txn: Transaction) => {
      cloneTransaction.mutate({ txn, position: transactions.length });
    },
    [cloneTransaction, transactions.length],
  );
  const [pendingEditTxn, setPendingEditTxn] = useState<Transaction | null>(
    null,
  );
  const [pendingDeleteTxn, setPendingDeleteTxn] = useState<Transaction | null>(
    null,
  );
  const [editTxn, setEditTxn] = useState<Transaction | null>(null);

  // ── Table view mode ──────────────────────────────────────────
  type ViewMode = "list" | "table";
  const [viewMode, setViewMode] = useState<ViewMode>("list");
  const [draftEdits, setDraftEdits] = useState<Record<string, DraftEdit>>({});
  const [showUnsavedDialog, setShowUnsavedDialog] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const isDirty = Object.keys(draftEdits).length > 0;
  const hasTableErrors = Object.values(draftEdits).some(
    (draft) =>
      (draft.title !== undefined && !draft.title.trim()) ||
      (draft.amount !== undefined && !isValidCompactAmount(draft.amount)),
  );

  // Clear drafts when navigating to another day
  useEffect(() => {
    setDraftEdits({});
  }, [selectedDate]);

  const handleDraftEdit = useCallback(
    (
      id: string,
      field: keyof DraftEdit,
      value: string | TransactionType | null,
    ) => {
      setDraftEdits((prev) => ({
        ...prev,
        [id]: { ...prev[id], [field]: value },
      }));
    },
    [],
  );

  // Table mode delete — routes through the same confirm dialog as list mode
  const handleTableDelete = useCallback(
    ({ id }: { id: string; date: string }) => {
      const txn = transactions.find((tr) => tr.id === id);
      if (txn) setPendingDeleteTxn(txn);
    },
    [transactions],
  );

  function requestSwitchToList() {
    if (isDirty) {
      setShowUnsavedDialog(true);
    } else {
      setViewMode("list");
    }
  }

  async function handleSaveChanges() {
    // Hard validation before sending — catches any case reactive UI missed
    for (const [id, draft] of Object.entries(draftEdits)) {
      const txn = transactions.find((tr) => tr.id === id);
      if (!txn) continue;
      const effectiveTitle =
        draft.title !== undefined ? draft.title : txn.title;
      if (!effectiveTitle.trim()) {
        toast.error(t.titleRequired);
        return;
      }
      if (
        draft.amount !== undefined &&
        !isValidCompactAmount(draft.amount)
      ) {
        toast.error(t.amountInvalidFormat);
        return;
      }
    }

    setIsSaving(true);
    try {
      const entries = Object.entries(draftEdits);
      const updates = entries.map(async ([id, draft]) => {
        const txn = transactions.find((tr) => tr.id === id);
        if (!txn) return;
        return updateTransaction.mutateAsync({
          id,
          date: txn.date,
          ...(draft.title !== undefined && { title: draft.title }),
          ...(draft.amount !== undefined && {
            amount: parseCompact(draft.amount),
          }),
          ...(draft.type !== undefined && { type: draft.type }),
          ...(draft.category_id !== undefined && {
            category_id: draft.category_id,
          }),
        });
      });
      const results = await Promise.allSettled(updates);
      setDraftEdits((current) => {
        const next = { ...current };
        results.forEach((result, index) => {
          const [id, draft] = entries[index];
          if (result.status === "fulfilled" && next[id] === draft) {
            delete next[id];
          }
        });
        return next;
      });
    } finally {
      setIsSaving(false);
    }
  }

  const { expenses, incomes, totalExpense, totalIncome, net } = useMemo(() => {
    const expenses = transactions.filter((txn) => txn.type === "expense");
    const incomes = transactions.filter((txn) => txn.type === "income");
    const totalExpense = expenses.reduce((s, txn) => s + txn.amount, 0);
    const totalIncome = incomes.reduce((s, txn) => s + txn.amount, 0);
    return {
      expenses,
      incomes,
      totalExpense,
      totalIncome,
      net: totalIncome - totalExpense,
    };
  }, [transactions]);

  const dayAdConfig = useAdStrategy({
    totalExpense,
    totalIncome,
    transactionCount: expenses.length,
  });

  const INITIAL_CHUNK = 40;
  const CHUNK_SIZE = 30;
  const [expenseRenderCount, setExpenseRenderCount] = useState(INITIAL_CHUNK);
  const [incomeRenderCount, setIncomeRenderCount] = useState(INITIAL_CHUNK);
  const prevExpenseLen = useRef(0);
  const prevIncomeLen = useRef(0);

  // Reset chunking when date changes (expenses.length intentionally omitted —
  // expansion is handled by the effects below to avoid resetting mid-scroll)
  useEffect(() => {
    setExpenseRenderCount(Math.min(INITIAL_CHUNK, expenses.length));
    setIncomeRenderCount(Math.min(INITIAL_CHUNK, incomes.length));
    prevExpenseLen.current = expenses.length;
    prevIncomeLen.current = incomes.length;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDate]);

  // Clamp (or auto-expand) render count when list length changes
  useEffect(() => {
    setExpenseRenderCount((c) => {
      const prevLen = prevExpenseLen.current;
      prevExpenseLen.current = expenses.length;
      if (c >= prevLen) return expenses.length; // keep fully-rendered state
      return Math.min(c, expenses.length);
    });
  }, [expenses.length]);

  useEffect(() => {
    setIncomeRenderCount((c) => {
      const prevLen = prevIncomeLen.current;
      prevIncomeLen.current = incomes.length;
      if (c >= prevLen) return incomes.length; // keep fully-rendered state
      return Math.min(c, incomes.length);
    });
  }, [incomes.length]);

  // Progressive render to avoid blocking on very large lists
  useEffect(() => {
    if (expenseRenderCount >= expenses.length) return;
    const id = window.setTimeout(() => {
      setExpenseRenderCount((c) => Math.min(expenses.length, c + CHUNK_SIZE));
    }, 16);
    return () => clearTimeout(id);
  }, [expenseRenderCount, expenses.length]);

  useEffect(() => {
    if (incomeRenderCount >= incomes.length) return;
    const id = window.setTimeout(() => {
      setIncomeRenderCount((c) => Math.min(incomes.length, c + CHUNK_SIZE));
    }, 16);
    return () => clearTimeout(id);
  }, [incomeRenderCount, incomes.length]);

  const visibleExpenses =
    expenseRenderCount >= expenses.length
      ? expenses
      : expenses.slice(0, expenseRenderCount);
  const visibleIncomes =
    incomeRenderCount >= incomes.length
      ? incomes
      : incomes.slice(0, incomeRenderCount);

  // Stable id arrays for SortableContext — avoids recreation on every render
  const expenseIds = useMemo(
    () => visibleExpenses.map((e) => e.id),
    [visibleExpenses],
  );
  const incomeIds = useMemo(
    () => visibleIncomes.map((i) => i.id),
    [visibleIncomes],
  );

  const { setNodeRef, isOver: isOverZone } = useDroppable({
    id: `day-${selectedDate}`,
  });

  // Also light up when a card is dragged over any transaction belonging to this day
  const [isCardOverList, setIsCardOverList] = useState(false);
  useDndMonitor({
    onDragOver({ active, over }) {
      if (!over) {
        setIsCardOverList(false);
        return;
      }
      const isCard = active.data.current?.kind === "card";
      const overTxn =
        over.data.current?.kind === "transaction" &&
        over.data.current?.fromDate === selectedDate;
      setIsCardOverList(isCard && overTxn);
    },
    onDragEnd() {
      setIsCardOverList(false);
    },
    onDragCancel() {
      setIsCardOverList(false);
    },
  });
  const isOver = isOverZone || isCardOverList;

  const parsedDate = parseISO(selectedDate);
  const todayFlag = isToday(parsedDate);

  function goPrev() {
    startTransition(() =>
      setSelectedDate(format(subDays(parsedDate, 1), "yyyy-MM-dd")),
    );
  }
  function goNext() {
    startTransition(() =>
      setSelectedDate(format(addDays(parsedDate, 1), "yyyy-MM-dd")),
    );
  }
  function goToday() {
    startTransition(() => setSelectedDate(format(new Date(), "yyyy-MM-dd")));
  }

  return (
    <div className="flex flex-col h-full">
      {/* Day header */}
      <div className="px-3 pt-3 pb-3 lg:pb-4 border-b border-slate-100 dark:border-slate-700">
        <div className="flex items-center justify-between mb-1 gap-1">
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            <Button
              variant="ghost"
              size="sm"
              className="h-8 w-8 p-0 shrink-0"
              onClick={goPrev}>
              <ChevronLeft className="w-4 h-4" />
            </Button>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <h2 className="text-base font-bold text-slate-800 dark:text-slate-100 capitalize truncate min-w-0">
                  {format(parsedDate, "EEEE", { locale })}
                </h2>
                {todayFlag && (
                  <span className="text-[11px] font-semibold bg-indigo-100 dark:bg-indigo-900/40 text-indigo-600 dark:text-indigo-400 px-2 py-0.5 rounded-full shrink-0">
                    {t.today}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 dark:text-slate-500 truncate">
                {format(parsedDate, "d MMMM yyyy", { locale })}
              </p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 w-8 p-0 shrink-0"
              onClick={goNext}>
              <ChevronRight className="w-4 h-4" />
            </Button>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {!todayFlag && (
              <Button
                variant="outline"
                size="sm"
                className="h-8 w-8 p-0"
                title={t.today}
                onClick={goToday}>
                <CalendarDays className="w-3.5 h-3.5" />
              </Button>
            )}

            {/* View mode toggle */}
            <Button
              variant="outline"
              size="sm"
              className="h-8 w-8 p-0"
              title={viewMode === "list" ? t.switchToTable : t.switchToList}
              onClick={() =>
                viewMode === "list"
                  ? setViewMode("table")
                  : requestSwitchToList()
              }>
              {viewMode === "list" ? (
                <Table2 className="w-4 h-4" />
              ) : (
                <LayoutList className="w-4 h-4" />
              )}
            </Button>

            {/* Save changes button — only in table mode with edits */}
            {viewMode === "table" && isDirty && (
              <Button
                size="sm"
                className="h-8 text-xs gap-1.5 bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-600 text-white"
                disabled={isSaving || hasTableErrors}
                onClick={handleSaveChanges}>
                {isSaving ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Save className="w-3.5 h-3.5" />
                )}
                {isSaving ? t.savingChanges : t.saveChangesBtn}
              </Button>
            )}
          </div>
        </div>

        {/* Day summary chips */}
        {transactions.length > 0 && (
          <div className="flex items-center flex-wrap gap-x-3 gap-y-1 mt-2">
            {totalIncome > 0 && (
              <div className="flex items-center gap-1 text-xs">
                <TrendingUp className="w-3 h-3 text-green-500" />
                <span className="text-green-600 font-semibold">
                  +{formatCompact(totalIncome)}
                </span>
              </div>
            )}
            {totalExpense > 0 && (
              <div className="flex items-center gap-1 text-xs">
                <TrendingDown className="w-3 h-3 text-red-400" />
                <span className="text-red-500 font-semibold">
                  -{formatCompact(totalExpense)}
                </span>
              </div>
            )}
            {transactions.length > 0 && (
              <span
                className={cn(
                  "text-xs font-bold",
                  net < 0
                    ? "text-red-500"
                    : net > 0
                      ? "text-green-600"
                      : "text-slate-400",
                )}>
                {net === 0
                  ? "±0"
                  : `${net > 0 ? "+" : ""}${formatCompact(net)}`}
              </span>
            )}
            <span className="text-[11px] text-slate-400">
              {transactions.length} {t.transactions}
            </span>
          </div>
        )}
      </div>

      {/* Drop zone */}
      <div
        ref={setNodeRef}
        className={cn(
          "flex-1 overflow-y-auto transition-colors duration-150",
          isOver
            ? "bg-indigo-50/70 dark:bg-indigo-950/20"
            : "bg-white dark:bg-slate-900",
        )}>
        {/* Table mode */}
        {viewMode === "table" ? (
          <div className="p-4">
            <TransactionTableView
              transactions={transactions}
              categories={categories}
              drafts={draftEdits}
              onEdit={handleDraftEdit}
              onDelete={handleTableDelete}
            />
            {transactions.length === 0 && (
              <p className="text-sm text-slate-400 dark:text-slate-500 text-center py-8">
                {t.dropEmpty}
              </p>
            )}
          </div>
        ) : transactions.length === 0 ? (
          <div
            className={cn(
              "h-full flex flex-col items-center justify-center gap-3 transition-all",
              isOver ? "scale-105" : "",
            )}>
            <div
              className={cn(
                "w-24 h-24 rounded-full border-2 border-dashed flex items-center justify-center transition-colors",
                isOver ? "border-indigo-400 bg-indigo-50" : "border-slate-200",
              )}>
              <span className="text-3xl">{isOver ? "✨" : "📋"}</span>
            </div>
            <p
              className={cn(
                "text-sm font-medium transition-colors",
                isOver ? "text-indigo-600" : "text-slate-400",
              )}>
              {isOver ? t.dropHover : t.dropEmpty}
            </p>
            {!isOver && (
              <Button
                variant="outline"
                size="sm"
                className="h-8 text-xs gap-1.5 text-slate-500 hover:text-indigo-600 hover:border-indigo-300"
                disabled={copyFromYesterday.isPending}
                onClick={() => copyFromYesterday.mutate(selectedDate)}>
                {copyFromYesterday.isPending ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                {t.copyYesterday}
              </Button>
            )}
          </div>
        ) : (
          <div className="p-4 space-y-4">
            {/* Expense transactions */}
            {expenses.length > 0 && (
              <section>
                <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2 flex items-center gap-1.5">
                  <TrendingDown className="w-3 h-3 text-red-400" />
                  {t.expense}
                </p>
                <SortableContext
                  items={expenseIds}
                  strategy={verticalListSortingStrategy}>
                  <div className="space-y-1">
                    {visibleExpenses.map((txn) => (
                      <TransactionItemFull
                        key={txn.id}
                        transaction={txn}
                        t={t}
                        onRequestEdit={setPendingEditTxn}
                        onRequestDelete={setPendingDeleteTxn}
                        onSave={handleSave}
                        onClone={handleClone}
                      />
                    ))}
                  </div>
                </SortableContext>
              </section>
            )}

            {/* Native inline banner after 3+ expenses — tip/insight */}
            {dayAdConfig && expenses.length >= 3 && (
              <SmartBanner config={dayAdConfig} />
            )}

            {/* Google AdSense banner */}
            <AdBanner />

            {/* Income transactions */}
            {incomes.length > 0 && (
              <section>
                <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2 flex items-center gap-1.5">
                  <TrendingUp className="w-3 h-3 text-green-500" />
                  {t.income}
                </p>
                <SortableContext
                  items={incomeIds}
                  strategy={verticalListSortingStrategy}>
                  <div className="space-y-1">
                    {visibleIncomes.map((txn) => (
                      <TransactionItemFull
                        key={txn.id}
                        transaction={txn}
                        t={t}
                        onRequestEdit={setPendingEditTxn}
                        onRequestDelete={setPendingDeleteTxn}
                        onSave={handleSave}
                        onClone={handleClone}
                      />
                    ))}
                  </div>
                </SortableContext>
              </section>
            )}

            {(expenseRenderCount < expenses.length ||
              incomeRenderCount < incomes.length) && (
              <p className="text-[11px] text-slate-400 dark:text-slate-500 text-center pt-2">
                {t.loadingMore ?? "Đang tải thêm..."}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Bottom total bar */}
      {transactions.length > 0 && (
        <div className="border-t border-slate-100 dark:border-slate-700 px-3 py-2 bg-slate-50 dark:bg-slate-800 flex items-center justify-between flex-wrap gap-y-1">
          <span className="text-xs text-slate-500 dark:text-slate-400">
            {transactions.length} {t.transactions}
          </span>
          <div className="flex items-center gap-3 text-sm flex-wrap justify-end">
            {totalIncome > 0 && (
              <span className="text-green-600 dark:text-green-400">
                +{formatVND(totalIncome)}
              </span>
            )}
            {totalExpense > 0 && (
              <span className="text-red-500 dark:text-red-400">
                -{formatVND(totalExpense)}
              </span>
            )}
            <span
              className={cn(
                "font-bold",
                net < 0
                  ? "text-red-500"
                  : net > 0
                    ? "text-green-600"
                    : "text-slate-500",
              )}>
              {net > 0 ? "+" : ""}
              {formatVND(net)}
            </span>
          </div>
        </div>
      )}

      {/* Shared dialogs (single instance, not per row) */}
      <ConfirmDialog
        open={!!pendingEditTxn}
        onOpenChange={(v) => {
          if (!v) setPendingEditTxn(null);
        }}
        title={t.editTxnTitle}
        description={
          pendingEditTxn
            ? `"${pendingEditTxn.title}" — ${formatVND(pendingEditTxn.amount)}`
            : undefined
        }
        confirmLabel={t.editTxnConfirm}
        onConfirm={() => {
          if (pendingEditTxn) setEditTxn(pendingEditTxn);
          setPendingEditTxn(null);
        }}
      />
      <ConfirmDialog
        open={!!pendingDeleteTxn}
        onOpenChange={(v) => {
          if (!v) setPendingDeleteTxn(null);
        }}
        title={t.deleteTxnTitle}
        description={
          pendingDeleteTxn
            ? `"${pendingDeleteTxn.title}" — ${formatVND(
                pendingDeleteTxn.amount,
              )} ${t.deleteTxnSuffix}`
            : undefined
        }
        confirmLabel={t.deleteTxnConfirm}
        danger
        onConfirm={() => {
          if (pendingDeleteTxn) {
            handleDelete({
              id: pendingDeleteTxn.id,
              date: pendingDeleteTxn.date,
            });
          }
          setPendingDeleteTxn(null);
        }}
      />
      {editTxn && (
        <EditTransactionDialog
          open={!!editTxn}
          onOpenChange={(open) => {
            if (!open) setEditTxn(null);
          }}
          transaction={editTxn}
        />
      )}

      {/* Unsaved changes guard */}
      <ConfirmDialog
        open={showUnsavedDialog}
        onOpenChange={(v) => {
          if (!v) setShowUnsavedDialog(false);
        }}
        title={t.unsavedTitle}
        description={t.unsavedDesc}
        confirmLabel={t.discardChanges}
        onConfirm={() => {
          setDraftEdits({});
          setViewMode("list");
          setShowUnsavedDialog(false);
        }}
      />
    </div>
  );
}

// ─── Confirm Dialog ───────────────────────────────────────────────────────────
function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  danger = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: string;
  description?: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
}) {
  const t = useDashboardT();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onConfirm();
            onOpenChange(false);
          }}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description && (
              <p className="text-sm text-slate-500 mt-1">{description}</p>
            )}
          </DialogHeader>
          <DialogFooter className="gap-2 mt-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOpenChange(false)}>
              {t.cancel}
            </Button>
            <Button
              type="submit"
              size="sm"
              className={
                danger ? "bg-red-500 hover:bg-red-600 text-white" : ""
              }>
              {confirmLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ─── Transaction Row ───────────────────────────────────────────────────────────
type DashboardT = ReturnType<typeof useDashboardT>;

interface TransactionItemFullProps {
  transaction: Transaction;
  t: DashboardT;
  onRequestEdit: (txn: Transaction) => void;
  onRequestDelete: (txn: Transaction) => void;
  onSave: (txn: Transaction) => void;
  onClone: (txn: Transaction) => void;
}

const TransactionItemFull = memo(function TransactionItemFull({
  transaction: txn,
  t,
  onRequestEdit,
  onRequestDelete,
  onSave,
  onClone,
}: TransactionItemFullProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: txn.id,
    data: { kind: "transaction", transaction: txn, fromDate: txn.date },
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.3 : 1,
  };

  return (
    <>
      <div
        ref={setNodeRef}
        style={style}
        className={cn(
          "group flex items-center gap-2 px-2 py-2 rounded-lg",
          "transition-colors duration-100 hover:bg-slate-50",
        )}>
        {/* Drag handle */}
        <button
          {...attributes}
          {...listeners}
          className="text-slate-200 hover:text-slate-400 cursor-grab active:cursor-grabbing touch-none shrink-0 p-0.5">
          <GripVertical className="w-3.5 h-3.5" />
        </button>

        {/* Icon */}
        <span className="text-base shrink-0 leading-none">
          {txn.category?.icon ?? (txn.type === "expense" ? "💸" : "💰")}
        </span>

        {/* Title + note */}
        <div className="flex-1 min-w-0">
          <p className="text-sm text-slate-700 truncate leading-tight">
            {txn.title}
          </p>
          {txn.note && (
            <p className="text-xs text-slate-400 italic truncate">{txn.note}</p>
          )}
        </div>

        {/* Amount */}
        <span
          className={cn(
            "text-sm font-semibold shrink-0 tabular-nums",
            txn.type === "expense" ? "text-red-500" : "text-green-600",
          )}>
          {txn.type === "expense" ? "-" : "+"}
          {formatVND(txn.amount)}
        </span>

        {/* Inline action buttons */}
        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
          <button
            onClick={() => onRequestEdit(txn)}
            className="w-6 h-6 flex items-center justify-center rounded hover:bg-slate-200 text-slate-400 hover:text-indigo-500 transition-colors"
            title={t.btnTitleEdit}>
            <Pencil className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => onClone(txn)}
            className="w-6 h-6 flex items-center justify-center rounded hover:bg-slate-200 text-slate-400 hover:text-indigo-500 transition-colors"
            title={t.btnTitleClone}>
            <CopyPlus className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => onSave(txn)}
            className="w-6 h-6 flex items-center justify-center rounded hover:bg-slate-200 text-slate-400 hover:text-amber-500 transition-colors"
            title={t.btnTitleSave}>
            <BookmarkPlus className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => onRequestDelete(txn)}
            className="w-6 h-6 flex items-center justify-center rounded hover:bg-red-50 text-slate-400 hover:text-red-500 transition-colors"
            title={t.btnTitleDelete}>
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </>
  );
});
