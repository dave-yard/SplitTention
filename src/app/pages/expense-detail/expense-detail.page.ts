import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { CurrencyPipe, DatePipe, NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import type {
  ExpenseItem,
  ExpenseList,
  ExpenseListPayment,
  Group,
  GroupMember,
} from '../../../types/group';
import { getGroupMembers, getGroupSplitDefault, getMyGroups } from '../../../services/groupService';
import {
  createExpenseItem,
  completeReceiptManually,
  deleteExpenseItem,
  getExpenseItemSplitRule,
  getExpenseItemTransferPairs,
  getExpenseItems,
  getExpenseListSplitRules,
  retryReceiptProcessing,
  transferExpenseItemToList,
  uploadAndProcessReceipt,
  uploadReceiptForExistingItem,
  updateExpenseItem,
} from '../../../services/itemService';
import {
  getExpenseListPayments,
  getExpenseLists,
  markExpenseListPaymentPaid,
} from '../../../services/listService';
import { parseSignedAmountToCents } from '../../../lib/money';
import { getActionErrorMessage } from '../../../lib/errorMessage';
import { buildItemNodes, filterItemNodes, sumTopLevelCents, toSettlementItems } from '../../../lib/itemHierarchy';
import { describeItemAssignment, orderChildrenByAssignment } from '../../../lib/itemAssignment';
import { calculateSettlement } from '../../../lib/settlement';
import { isOpenReceipt } from '../../../lib/receiptProcessing';
import { AuthService } from '../../auth/auth.service';
import type { ExpenseSplitRule } from '../../../lib/expenseSplit';
import { ButtonComponent } from '../../components/button/button';
import { ExpenseItemDialogComponent, type ExpenseItemEditValues } from '../../components/expense-item-dialog/expense-item-dialog';
import { SearchHighlightPipe } from '../../components/search-highlight/search-highlight';
import {
  createExpenseListPdf,
  type ExpenseListPdfSort,
} from '../../print/expenseListPdf';
import {
  getExpenseCategoryNames,
  getGroupCategorySettings,
  type ExpenseCategory,
} from '../../../services/categoryService';

@Component({
  selector: 'app-expense-detail',
  imports: [
    CurrencyPipe, DatePipe, NgTemplateOutlet, FormsModule, RouterLink,
    ButtonComponent, ExpenseItemDialogComponent, SearchHighlightPipe,
  ],
  templateUrl: './expense-detail.page.html',
})
export class ExpenseDetailPage implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly auth = inject(AuthService);
  readonly groupId = this.route.snapshot.paramMap.get('groupId') ?? '';
  private readonly listId = this.route.snapshot.paramMap.get('listId') ?? '';
  readonly group = signal<Group | null>(null);
  readonly list = signal<ExpenseList | null>(null);
  readonly members = signal<GroupMember[]>([]);
  readonly categories = signal<ExpenseCategory[]>([]);
  readonly items = signal<ExpenseItem[]>([]);
  readonly payments = signal<ExpenseListPayment[]>([]);
  readonly transferTargets = signal<ExpenseList[]>([]);
  readonly transferLockedIds = signal<Set<string>>(new Set());
  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly message = signal('');
  readonly warning = signal('');
  readonly printingPdf = signal(false);
  readonly deleteMode = signal(false);
  readonly showItemForm = signal(false);
  readonly canCreate = signal(false);
  readonly canEdit = signal(false);
  readonly canEditSplits = signal(false);
  readonly groupDefaultSplitRule = signal<ExpenseSplitRule>({ mode: 'equal' });
  readonly canDelete = signal(false);
  readonly totalCents = computed(() => sumTopLevelCents(buildItemNodes(this.items())));
  readonly splitRules = signal<Record<string, ExpenseSplitRule>>({});
  readonly splitRulesError = signal('');
  readonly hasUnprocessedReceipts = computed(() => this.items().some(isOpenReceipt));
  readonly settlementPreview = computed(() => {
    if (this.list()?.status !== 'open') {
      return { transfers: this.payments(), error: '' };
    }
    if (this.splitRulesError()) {
      return { transfers: [], error: this.splitRulesError() };
    }
    try {
      return {
        transfers: calculateSettlement(
          toSettlementItems(buildItemNodes(this.items())),
          this.splitRules(),
          this.members().map((member) => member.id),
          this.groupDefaultSplitRule(),
        ).transfers,
        error: '',
      };
    } catch (error) {
      return { transfers: [], error: getActionErrorMessage(error) };
    }
  });
  readonly highestRepaymentCents = computed(() => {
    const transfers = this.list()?.status === 'open'
      ? this.settlementPreview().transfers
      : this.payments().filter((payment) => payment.status === 'pending');
    return transfers.reduce((highest, transfer) => Math.max(highest, transfer.amountCents), 0);
  });
  readonly currentMemberId = signal<string | null>(null);
  visibleNodes() {
    return filterItemNodes(buildItemNodes(this.items()), this.searchText).map((node) => ({
      ...node,
      children: orderChildrenByAssignment(node.children, this.splitRules()),
    }));
  }

  assignmentLabel(item: ExpenseItem): string | null {
    return describeItemAssignment(
      item,
      this.splitRules()[item.id],
      this.currentMemberId(),
      (memberId) => this.payerName(memberId),
    );
  }
  readonly editingItemId = signal<string | null>(null);
  readonly addingChildToId = signal<string | null>(null);
  searchText = '';
  newItem: ExpenseItem | null = null;
  payerId = '';
  childName = '';
  childAmount = '';
  childPayerId = '';
  editSplitRule: ExpenseSplitRule = { mode: 'equal' };
  receiptAmount = '';

  async ngOnInit(): Promise<void> {
    await this.load();
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set('');
    try {
      const [groups, lists] = await Promise.all([
        getMyGroups(),
        getExpenseLists(this.groupId, 'all'),
      ]);
      const group = groups.find((candidate) => candidate.id === this.groupId) ?? null;
      const list = lists.find((candidate) => candidate.id === this.listId) ?? null;
      this.group.set(group);
      this.list.set(list);
      this.transferTargets.set(
        lists.filter((candidate) => candidate.id !== this.listId && candidate.status === 'open'),
      );
      if (!group || !list) return;

      const [members, items, payments, groupDefaultSplitRule, categorySettings] = await Promise.all([
        getGroupMembers(group.id),
        getExpenseItems(list.id),
        getExpenseListPayments(list.id),
        getGroupSplitDefault(group.id),
        getGroupCategorySettings(group.id),
      ]);
      const transferPairs = await getExpenseItemTransferPairs(items.map((item) => item.id));
      try {
        this.splitRules.set(await getExpenseListSplitRules(list.id));
        this.splitRulesError.set('');
      } catch (error) {
        this.splitRules.set({});
        this.splitRulesError.set(`Aufteilungen konnten nicht geladen werden: ${getActionErrorMessage(error)}`);
      }
      this.members.set(members);
      this.items.set(items);
      this.payments.set(payments);
      this.groupDefaultSplitRule.set(groupDefaultSplitRule);
      this.categories.set(
        categorySettings.categories.filter((category) =>
          categorySettings.availableCategoryIds.includes(category.id)
        )
      );
      this.transferLockedIds.set(new Set(transferPairs.flatMap((pair) => [
        pair.sourceItemId, pair.offsetItemId, pair.targetItemId,
      ])));
      const currentMember = members.find(
        (member) => member.userId === this.auth.session()?.user.id,
      );
      const canChange = list.status === 'open' && !group.archivedAt;
      this.canCreate.set(
        canChange &&
          (group.currentUserIsAdmin || currentMember?.canCreateItems === true),
      );
      this.canEdit.set(
        canChange &&
          (group.currentUserIsAdmin || currentMember?.canEditItems === true),
      );
      this.canEditSplits.set(
        canChange &&
          (group.currentUserIsAdmin || currentMember?.canEditSplits === true),
      );
      this.canDelete.set(
        canChange &&
          (group.currentUserIsAdmin || currentMember?.canDeleteItems === true),
      );
      this.currentMemberId.set(currentMember?.id ?? null);
      if (!this.payerId) this.payerId = currentMember?.id ?? members[0]?.id ?? '';
    } catch (error) {
      this.error.set(getActionErrorMessage(error));
    } finally {
      this.loading.set(false);
    }
  }

  payerName(memberId: string | null): string {
    return this.members().find((member) => member.id === memberId)?.displayName ?? 'Unbekannt';
  }

  startAddItem(): void {
    const now = new Date().toISOString();
    this.error.set('');
    this.editingItemId.set(null);
    this.editSplitRule = this.groupDefaultSplitRule();
    this.newItem = {
      id: 'new-item', listId: this.listId, name: '', amountCents: 0,
      paidByMemberId: this.payerId || null, isPayerAllocation: false, isReceipt: false,
      processingStatus: 'completed', parentItemId: null, comment: null,
      item_date: now, createdAt: now,
    };
    this.showItemForm.set(true);
  }

  async addItem(values: ExpenseItemEditValues): Promise<void> {
    const cents = parseSignedAmountToCents(values.amount);
    if (cents === null || cents === 0) {
      this.error.set('Bitte einen gültigen Betrag ungleich 0 eingeben.');
      return;
    }
    if (values.isSettlement &&
        (cents <= 0 || !values.settlementRecipientId || values.settlementRecipientId === values.payerId)) {
      this.error.set('Bitte einen positiven Betrag und zwei verschiedene Personen für die Ausgleichszahlung auswählen.');
      return;
    }
    this.busy.set(true);
    this.error.set('');
    try {
      await createExpenseItem(this.listId, {
        name: values.name,
        amountCents: cents,
        paidByMemberId: values.payerId || null,
        isReceipt: values.isReceipt,
        settlementRecipientId: values.isSettlement ? values.settlementRecipientId : null,
        splitRule: !values.isSettlement && this.canEditSplits() ? this.editSplitRule : null,
        comment: values.comment,
        item_date: values.itemDate,
        categoryIds: values.categoryIds,
      });
      this.showItemForm.set(false);
      this.newItem = null;
      await this.load();
    } catch (error) {
      this.error.set(getActionErrorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }

  async removeItem(item: ExpenseItem): Promise<void> {
    const message = this.hasChildren(item)
      ? `Position „${item.name}“ und ihre Unterpositionen löschen?`
      : `Position „${item.name}“ löschen?`;
    if (!confirm(message)) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await deleteExpenseItem(item.id);
      await this.load();
    } catch (error) {
      this.error.set(getActionErrorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }

  childCount(parentId: string): number {
    return this.items().filter(
      (child) => child.parentItemId === parentId && !child.isPayerAllocation,
    ).length;
  }

  hasChildren(item: ExpenseItem): boolean {
    return this.items().some((child) => child.parentItemId === item.id && !child.isPayerAllocation);
  }

  isTransferLocked(item: ExpenseItem): boolean {
    return this.transferLockedIds().has(item.id) ||
      this.items().some((child) => child.parentItemId === item.id && this.transferLockedIds().has(child.id));
  }

  isReceiptCompleteOrSingle(item: ExpenseItem): boolean {
    return !item.isReceipt || this.isReceiptComplete(item);
  }

  startAddChild(parent: ExpenseItem): void {
    this.message.set('');
    this.childName = '';
    this.childAmount = '';
    this.childPayerId = parent.paidByMemberId ?? this.payerId;
    this.addingChildToId.set(parent.id);
  }

  async addChild(parent: ExpenseItem): Promise<void> {
    const cents = parseSignedAmountToCents(this.childAmount);
    if (cents === null || cents === 0) {
      this.error.set('Bitte einen gültigen Betrag ungleich 0 eingeben.');
      return;
    }
    this.busy.set(true);
    this.error.set('');
    try {
      await createExpenseItem(this.listId, {
        name: this.childName.trim(),
        amountCents: cents,
        paidByMemberId: this.childPayerId,
        parentItemId: parent.id,
      });
      this.addingChildToId.set(null);
      await this.load();
    } catch (error) {
      this.error.set(getActionErrorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }

  editingItem(): ExpenseItem | null {
    return this.items().find((item) => item.id === this.editingItemId()) ?? null;
  }

  canTransferItem(item: ExpenseItem): boolean {
    return this.list()?.status === 'open' && this.canCreate() &&
      !item.isPayerAllocation && !item.settlementRecipientId && !this.isTransferLocked(item) &&
      this.isReceiptCompleteOrSingle(item) && this.transferTargets().length > 0;
  }

  async transferItem(item: ExpenseItem, targetListId: string): Promise<void> {
    if (!this.transferTargets().some((target) => target.id === targetListId)) {
      this.error.set('Bitte eine offene Zielliste auswählen.');
      return;
    }
    if (!confirm(`Position „${item.name}“ in die ausgewählte Liste übertragen?`)) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await transferExpenseItemToList(item.id, { targetListId });
      this.editingItemId.set(null);
      await this.load();
      if (!this.error()) this.message.set('Die Position wurde übertragen.');
    } catch (error) {
      this.error.set(getActionErrorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }

    isReceiptComplete(item: ExpenseItem): boolean {
      return (
        item.processingStatus === 'completed' ||
        item.processingStatus === 'completed_ai' ||
        item.processingStatus === 'completed_manual'
      );
    }

    async startEdit(item: ExpenseItem): Promise<void> {
      this.error.set('');
      try {
        this.editSplitRule = await getExpenseItemSplitRule(item.id);
        this.showItemForm.set(false);
        this.newItem = null;
        this.editingItemId.set(item.id);
      } catch (error) {
        this.error.set(getActionErrorMessage(error));
      }
    }

    cancelEdit(): void {
      this.editingItemId.set(null);
    }

    setEditSplitRule(rule: ExpenseSplitRule): void {
      this.editSplitRule = rule;
    }

    async saveEdit(item: ExpenseItem, values: ExpenseItemEditValues): Promise<void> {
      const cents = parseSignedAmountToCents(values.amount);
      if (cents === null || cents === 0) {
        this.error.set('Bitte einen gültigen Betrag ungleich 0 eingeben.');
        return;
      }
      if (values.isSettlement &&
          (cents <= 0 || !values.settlementRecipientId || values.settlementRecipientId === values.payerId)) {
        this.error.set('Bitte einen positiven Betrag und zwei verschiedene Personen für die Ausgleichszahlung auswählen.');
        return;
      }
      this.busy.set(true);
      this.error.set('');
      try {
        await updateExpenseItem(item.id, {
          name: values.name,
          amountCents: cents,
          paidByMemberId: values.payerId || null,
          splitRule: !values.isSettlement && this.canEditSplits() ? this.editSplitRule : null,
          isReceipt: values.isReceipt,
          settlementRecipientId: values.isSettlement ? values.settlementRecipientId : null,
          wasSettlement: !!item.settlementRecipientId,
          parentItemId: item.parentItemId,
          comment: values.comment,
          item_date: values.itemDate,
          syncChildrenPaidBy: false,
          categoryIds: values.categoryIds,
        });
        this.editingItemId.set(null);
        await this.load();
      } catch (error) {
        this.error.set(getActionErrorMessage(error));
      } finally {
        this.busy.set(false);
      }
    }

    async uploadReceipt(event: Event): Promise<void> {
      const input = event.target as HTMLInputElement;
      const file = input.files?.[0];
      if (!file) return;
      this.busy.set(true);
      this.error.set('');
      this.warning.set('');
      try {
        const result = await uploadAndProcessReceipt(this.listId, file);
        await this.load();
        this.showReceiptWarning(result);
      } catch (error) {
        await this.reloadAfterReceiptFailure(error);
      } finally {
        this.busy.set(false);
        input.value = '';
      }
    }

    async retryReceipt(item: ExpenseItem): Promise<void> {
      this.busy.set(true);
      this.error.set('');
      this.warning.set('');
      try {
        const result = await retryReceiptProcessing(item.id);
        await this.load();
        this.showReceiptWarning(result);
      } catch (error) {
        await this.reloadAfterReceiptFailure(error);
      } finally {
        this.busy.set(false);
      }
    }

    async replaceReceiptFile(item: ExpenseItem, event: Event): Promise<void> {
      const input = event.target as HTMLInputElement;
      const file = input.files?.[0];
      if (!file) return;
      this.busy.set(true);
      this.error.set('');
      this.warning.set('');
      try {
        await uploadReceiptForExistingItem(this.listId, item.id, file);
        const result = await retryReceiptProcessing(item.id);
        await this.load();
        this.showReceiptWarning(result);
      } catch (error) {
        await this.reloadAfterReceiptFailure(error);
      } finally {
        this.busy.set(false);
        input.value = '';
      }
    }

    private showReceiptWarning(result: { status: string; warning?: string }): void {
      if (result.warning) {
        this.warning.set(result.warning);
      } else if (result.status === 'needs_review') {
        this.warning.set('Der Bon muss überprüft oder manuell abgeschlossen werden.');
      } else if (['pending_upload', 'uploaded', 'processing', 'retry_required'].includes(result.status)) {
        this.warning.set('Die Verarbeitung des Bons ist noch nicht abgeschlossen.');
      }
    }

    private async reloadAfterReceiptFailure(error: unknown): Promise<void> {
      const failure = getActionErrorMessage(error);
      await this.load();
      this.error.set(this.error() ? `${failure} ${this.error()}` : failure);
    }

    async completeReceipt(item: ExpenseItem): Promise<void> {
      const amountCents = parseSignedAmountToCents(this.receiptAmount);
      if (amountCents === null || amountCents <= 0) {
        this.error.set('Bitte einen gültigen Bonbetrag größer als 0 eingeben.');
        return;
      }
      this.busy.set(true);
      this.error.set('');
      try {
        await completeReceiptManually(item.id, amountCents);
        this.receiptAmount = '';
        await this.load();
      } catch (error) {
        this.error.set(getActionErrorMessage(error));
      } finally {
        this.busy.set(false);
      }
    }

    canConfirmPayment(payment: ExpenseListPayment): boolean {
      const currentUserId = this.auth.session()?.user.id;
      return this.members().some(
        (member) =>
          member.userId === currentUserId &&
          member.id === payment.toMemberId,
      );
    }

    async confirmPayment(payment: ExpenseListPayment): Promise<void> {
      this.busy.set(true);
      this.error.set('');
      try {
        await markExpenseListPaymentPaid(payment.id);
        await this.load();
      } catch (error) {
        this.error.set(getActionErrorMessage(error));
      } finally {
        this.busy.set(false);
      }
  }

  async printPdf(sort: ExpenseListPdfSort): Promise<void> {
    await this.printPdfs([sort]);
  }

  async printAllPdfs(): Promise<void> {
    await this.printPdfs(['date', 'alphabetical', 'category']);
  }

  private async printPdfs(sorts: ExpenseListPdfSort[]): Promise<void> {
    const group = this.group();
    const list = this.list();
    if (!group || !list) return;

    this.printingPdf.set(true);
    this.error.set('');
    const pendingWindows: Window[] = [];
    try {
      if (this.splitRulesError()) {
        throw new Error(`Der PDF-Bericht ist nicht vollständig: ${this.splitRulesError()}`);
      }
      for (const _sort of sorts) {
        const preview = window.open('', '_blank');
        if (!preview) {
          throw new Error('Die PDF-Vorschau wurde blockiert. Bitte Pop-ups für diese Seite erlauben.');
        }
        preview.opener = null;
        pendingWindows.push(preview);
      }
      const categoryNamesById = await getExpenseCategoryNames(
        this.items().flatMap((item) => item.categoryIds ?? []),
      );
      for (const sort of sorts) {
        const pdf = await createExpenseListPdf({
          group,
          list,
          nodes: buildItemNodes(this.items()),
          members: this.members(),
          rules: this.splitRules(),
          groupDefaultSplitRule: this.groupDefaultSplitRule(),
          sort,
          categoryNamesById,
        });
        const preview = pendingWindows[0];
        if (preview.closed) {
          throw new Error('Der Vorschau-Tab wurde geschlossen, bevor das PDF fertig war.');
        }
        const url = URL.createObjectURL(pdf);
        try {
          preview.location.replace(url);
        } catch (error) {
          URL.revokeObjectURL(url);
          throw error;
        }
        pendingWindows.shift();
      }
    } catch (error) {
      for (const preview of pendingWindows) preview.close();
      this.error.set(getActionErrorMessage(error));
    } finally {
      this.printingPdf.set(false);
    }
  }

  itemCategories(item: ExpenseItem): ExpenseCategory[] {
    const selected = new Set(item.categoryIds ?? []);
    return this.categories().filter((category) => selected.has(category.id));
  }
}
