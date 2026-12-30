import { AfterViewInit, Component, ElementRef, EventEmitter, Input, OnInit, Output, ViewChild, ViewEncapsulation } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { ExpenseItem, ExpenseList, GroupMember } from '../../../types/group';
import {
  calculateExpenseSplit, createEqualPercentageDrafts, parseNonNegativeCents,
  parsePercentageToBasisPoints, type ExpenseSplitRule,
} from '../../../lib/expenseSplit';
import { parseSignedAmountToCents } from '../../../lib/money';
import { ButtonComponent } from '../button/button';
import { DateTimePickerComponent } from '../date-time-picker/date-time-picker';
import type { ExpenseCategory } from '../../../services/categoryService';

export interface ExpenseItemEditValues {
  name: string;
  amount: string;
  payerId: string;
  comment: string;
  isReceipt: boolean;
  isSettlement: boolean;
  settlementRecipientId: string;
  itemDate: string;
  categoryIds: string[];
}

@Component({
  selector: 'app-expense-item-dialog',
  imports: [FormsModule, ButtonComponent, DateTimePickerComponent],
  templateUrl: './expense-item-dialog.html',
  styleUrls: ['./dialog-shared.css', './expense-item-dialog.css'],
  encapsulation: ViewEncapsulation.None,
})
export class ExpenseItemDialogComponent implements OnInit, AfterViewInit {
  @Input({ required: true }) item!: ExpenseItem;
  @Input() creating = false;
  @Input() members: GroupMember[] = [];
  @Input() categories: ExpenseCategory[] = [];
  @Input() transferTargets: ExpenseList[] = [];
  @Input() hasChildren = false;
  @Input() canTransfer = false;
  @Input() canEditSplits = false;
  @Input() splitRule: ExpenseSplitRule = { mode: 'equal' };
  @Input() groupDefaultSplitRule: ExpenseSplitRule = { mode: 'equal' };
  @Input() busy = false;
  @Input() error = '';
  @Output() readonly save = new EventEmitter<ExpenseItemEditValues>();
  @Output() readonly transfer = new EventEmitter<string>();
  @Output() readonly splitRuleChange = new EventEmitter<ExpenseSplitRule>();
  @Output() readonly closed = new EventEmitter<void>();
  @ViewChild('dialog') private dialog?: ElementRef<HTMLDialogElement>;

  name = '';
  amount = '';
  payerId = '';
  comment = '';
  itemDate = '';
  isReceipt = false;
  isSettlement = false;
  settlementRecipientId = '';
  completeMemberId = '';
  splitMode: ExpenseSplitRule['mode'] = 'equal';
  percentageDrafts: Record<string, string> = {};
  fixedDrafts: Record<string, string> = {};
  splitError = '';
  private lastFixedMemberId = '';
  showTransfer = false;
  targetListId = '';
  categoryIds: string[] = [];

  ngOnInit(): void {
    this.name = this.item.name;
    this.amount = this.creating ? '' : (this.item.amountCents / 100).toLocaleString('de-DE', {
      minimumFractionDigits: 2,
    });
    this.payerId = this.item.paidByMemberId ?? '';
    this.comment = this.item.comment ?? '';
    this.isReceipt = this.item.isReceipt;
    this.isSettlement = !!this.item.settlementRecipientId;
    this.settlementRecipientId = this.item.settlementRecipientId ?? '';
    this.itemDate = this.item.item_date;
    const availableIds = new Set(this.categories.map((category) => category.id));
    this.categoryIds = (this.item.categoryIds ?? []).filter((id) => availableIds.has(id));
    this.completeMemberId = this.splitRule.mode === 'complete'
      ? this.splitRule.memberId
      : '';
    this.splitMode = this.splitRule.mode;
    this.percentageDrafts = this.splitRule.mode === 'percentage'
      ? Object.fromEntries(this.activeMembers.map((member) => [
          member.id,
          ((this.splitRule.mode === 'percentage'
            ? this.splitRule.shares.find((share) => share.memberId === member.id)?.basisPoints ?? 0
            : 0) / 100).toFixed(2).replace('.', ','),
        ]))
      : createEqualPercentageDrafts(this.activeMembers.map((member) => member.id));
    this.fixedDrafts = Object.fromEntries(this.activeMembers.map((member) => [
      member.id,
      this.splitRule.mode === 'fixed'
        ? this.formatDraft(this.splitRule.shares.find((share) => share.memberId === member.id)?.amountCents ?? 0)
        : '0,00',
    ]));
  }

  ngAfterViewInit(): void {
    this.dialog?.nativeElement.showModal();
  }

  submitEdit(): void {
    this.splitError = '';
    if (!this.isSettlement && this.canEditSplits) {
      const rule = this.buildSplitRule();
      if (!rule) return;
      this.splitRuleChange.emit(rule);
    }
    this.save.emit({
      name: this.name.trim(),
      amount: this.amount,
      payerId: this.payerId,
      comment: this.comment.trim(),
      isReceipt: !this.isSettlement && this.isReceipt,
      isSettlement: this.isSettlement,
      settlementRecipientId: this.settlementRecipientId,
      itemDate: this.itemDate,
      categoryIds: this.isSettlement ? [] : [...this.categoryIds],
    });
  }

  changeSplitMode(mode: string): void {
    if (mode === 'equal' || mode === 'complete' || mode === 'percentage' || mode === 'fixed') {
      this.splitMode = mode;
      this.splitError = '';
    }
    if (mode === 'complete') {
      this.completeMemberId = this.activeMembers.some((member) => member.id === this.completeMemberId)
        ? this.completeMemberId
        : this.activeMembers.find((member) => member.id === this.payerId)?.id ?? this.activeMembers[0]?.id ?? '';
    }
  }

  setCompleteMember(memberId: string): void {
    this.completeMemberId = memberId;
    this.splitMode = 'complete';
    this.splitError = '';
  }

  get activeMembers(): GroupMember[] {
    return this.members.filter((member) => member.membershipStatus !== 'removed');
  }

  toggleCategory(categoryId: string, checked: boolean): void {
    const selected = new Set(this.categoryIds);
    if (checked) selected.add(categoryId);
    else selected.delete(categoryId);
    this.categoryIds = [...selected];
  }

  setFixedDraft(memberId: string, value: string): void {
    this.fixedDrafts[memberId] = value;
    this.lastFixedMemberId = memberId;
    this.updateFixedRemainder();
  }

  setAmount(value: string): void {
    this.amount = value;
    this.updateFixedRemainder();
  }

  private updateFixedRemainder(): void {
    if (this.activeMembers.length !== 2 || !this.lastFixedMemberId) return;
    const total = parseSignedAmountToCents(this.amount);
    const fixed = parseNonNegativeCents(this.fixedDrafts[this.lastFixedMemberId] ?? '');
    const other = this.activeMembers.find((member) => member.id !== this.lastFixedMemberId);
    if (total !== null && fixed !== null && fixed <= Math.abs(total) && other) {
      this.fixedDrafts[other.id] = this.formatDraft(Math.abs(total) - fixed);
    }
  }

  private formatDraft(cents: number): string {
    return (cents / 100).toFixed(2).replace('.', ',');
  }

  private buildSplitRule(): ExpenseSplitRule | null {
    let rule: ExpenseSplitRule;
    if (this.splitMode === 'complete') {
      rule = { mode: 'complete', memberId: this.completeMemberId };
    } else if (this.splitMode === 'percentage') {
      const shares = this.activeMembers.map((member) => ({
        memberId: member.id,
        basisPoints: parsePercentageToBasisPoints(this.percentageDrafts[member.id] ?? ''),
      }));
      if (shares.some((share) => share.basisPoints === null)) {
        this.splitError = 'Bitte gültige Prozentanteile mit höchstens zwei Nachkommastellen eingeben.';
        return null;
      }
      rule = { mode: 'percentage', shares: shares.map((share) => ({
        memberId: share.memberId, basisPoints: share.basisPoints!,
      })) };
    } else if (this.splitMode === 'fixed') {
      const shares = this.activeMembers.map((member) => ({
        memberId: member.id,
        amountCents: parseNonNegativeCents(this.fixedDrafts[member.id] ?? ''),
      }));
      if (shares.some((share) => share.amountCents === null)) {
        this.splitError = 'Bitte gültige nicht negative Festbeträge eingeben.';
        return null;
      }
      rule = { mode: 'fixed', shares: shares.map((share) => ({
        memberId: share.memberId, amountCents: share.amountCents!,
      })) };
    } else {
      rule = { mode: 'equal' };
    }
    const amount = parseSignedAmountToCents(this.amount);
    if (amount === null) {
      this.splitError = 'Bitte einen gültigen Betrag ungleich 0 eingeben.';
      return null;
    }
    try {
      calculateExpenseSplit(amount, this.activeMembers.map((member) => member.id), rule, this.groupDefaultSplitRule, this.item.id);
      return rule;
    } catch (error) {
      this.splitError = error instanceof Error ? error.message : 'Die Verteilung ist ungültig.';
      return null;
    }
  }

  get groupDefaultLabel(): string {
    return this.groupDefaultSplitRule.mode === 'equal'
      ? 'Gleichmäßig auf alle Gruppenmitglieder'
      : this.groupDefaultSplitRule.mode === 'complete'
        ? 'Komplett für eine Person'
        : this.groupDefaultSplitRule.mode === 'percentage' ? 'Prozentual' : 'Fester Betrag';
  }

  get isGroupDistribution(): boolean {
    if (this.splitMode !== this.groupDefaultSplitRule.mode) return false;
    if (this.splitMode === 'complete' && this.groupDefaultSplitRule.mode === 'complete') {
      return this.completeMemberId === this.groupDefaultSplitRule.memberId;
    }
    if (this.splitMode === 'percentage' && this.groupDefaultSplitRule.mode === 'percentage') {
      return this.activeMembers.every((member) =>
        parsePercentageToBasisPoints(this.percentageDrafts[member.id] ?? '') ===
        (this.groupDefaultSplitRule.mode === 'percentage'
          ? this.groupDefaultSplitRule.shares.find((share) => share.memberId === member.id)?.basisPoints ?? 0
          : 0));
    }
    if (this.splitMode === 'fixed' && this.groupDefaultSplitRule.mode === 'fixed') {
      return this.activeMembers.every((member) =>
        parseNonNegativeCents(this.fixedDrafts[member.id] ?? '') ===
        (this.groupDefaultSplitRule.mode === 'fixed'
          ? this.groupDefaultSplitRule.shares.find((share) => share.memberId === member.id)?.amountCents ?? 0
          : 0));
    }
    return true;
  }

  submitTransfer(): void {
    if (this.transferTargets.some((target) => target.id === this.targetListId)) {
      this.transfer.emit(this.targetListId);
    }
  }

  close(): void {
    if (!this.busy) this.closed.emit();
  }

  onCancel(event: Event): void {
    event.preventDefault();
    this.close();
  }

  onBackdropClick(event: MouseEvent): void {
    if (event.target === this.dialog?.nativeElement) this.close();
  }
}
