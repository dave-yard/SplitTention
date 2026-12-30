import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExpenseItem, ExpenseList } from '../../../types/group';
import { ExpenseItemDialogComponent } from './expense-item-dialog';

const item: ExpenseItem = {
  id: 'item-1', listId: 'list-1', name: 'Supermarkt', amountCents: 1250,
  paidByMemberId: 'member-1', isPayerAllocation: false, isReceipt: false,
  processingStatus: 'completed_manual', parentItemId: null, comment: null,
  item_date: '2026-01-01', createdAt: '2026-01-01',
};
const targets: ExpenseList[] = [{
  id: 'list-2', groupId: 'group-1', name: 'Dezember', status: 'open',
  createdAt: '2026-01-01', completedAt: null, paidAt: null,
}];

describe('ExpenseItemDialogComponent', () => {
  let fixture: ComponentFixture<ExpenseItemDialogComponent>;
  let component: ExpenseItemDialogComponent;

  beforeEach(async () => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value: vi.fn(function (this: HTMLDialogElement) { this.setAttribute('open', ''); }),
    });
    await TestBed.configureTestingModule({ imports: [ExpenseItemDialogComponent] }).compileComponents();
    fixture = TestBed.createComponent(ExpenseItemDialogComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('item', item);
    fixture.componentRef.setInput('canTransfer', true);
    fixture.componentRef.setInput('transferTargets', targets);
    fixture.componentRef.setInput('canEditSplits', true);
    fixture.componentRef.setInput('splitRule', { mode: 'equal' });
    fixture.componentRef.setInput('groupDefaultSplitRule', { mode: 'equal' });
    fixture.componentRef.setInput('members', [
      { id: 'member-1', displayName: 'Alex', membershipStatus: 'active' },
      { id: 'member-2', displayName: 'Anna', membershipStatus: 'active' },
    ]);
  });

  it('opens as a modal and submits edited values', () => {
    const saved = vi.fn();
    component.save.subscribe(saved);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('dialog').hasAttribute('open')).toBe(true);
    component.name = '  Markt  ';
    fixture.nativeElement.querySelector('button[type="submit"]').click();
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({ name: 'Markt' }));
  });

  it('loads shared dialog and distribution styles with the component', () => {
    fixture.detectChanges();
    expect(getComputedStyle(fixture.nativeElement.querySelector('.expense-dialog')).position).toBe('fixed');
    expect(getComputedStyle(fixture.nativeElement.querySelector('.expense-dialog__distribution')).display).toBe('grid');
  });

  it('turns a settlement back into an expense without losing the form', async () => {
    fixture.componentRef.setInput('item', { ...item, settlementRecipientId: 'member-2' });
    fixture.componentRef.setInput('members', [
      { id: 'member-1', displayName: 'Alex', membershipStatus: 'active' },
      { id: 'member-2', displayName: 'Anna', membershipStatus: 'active' },
    ]);
    const saved = vi.fn();
    component.save.subscribe(saved);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('#dialog-item-recipient')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('#dialog-split-mode')).toBeNull();
    component.submitEdit();
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({
      isSettlement: true, settlementRecipientId: 'member-2',
    }));
    component.isSettlement = false;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#dialog-split-mode')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('#dialog-item-recipient')).toBeNull();
    component.submitEdit();
    expect(saved).toHaveBeenLastCalledWith(expect.objectContaining({ isSettlement: false }));
  });

  it('places transfer inside edit mode and emits only a valid target', () => {
    const transferred = vi.fn();
    component.transfer.subscribe(transferred);
    fixture.detectChanges();
    const buttons = Array.from(fixture.nativeElement.querySelectorAll('button')) as HTMLButtonElement[];
    buttons.find((button) => button.textContent.includes('In andere Liste übertragen'))!.click();
    fixture.detectChanges();
    component.targetListId = 'list-2';
    fixture.nativeElement.querySelector('button[type="submit"]').click();
    expect(transferred).toHaveBeenCalledWith('list-2');
  });

  it('allows selecting a full-amount allocation', async () => {
    const changed = vi.fn();
    component.splitRuleChange.subscribe(changed);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('Gleichmäßig auf alle Gruppenmitglieder');
    component.changeSplitMode('complete');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Übernimmt den gesamten Betrag');
    component.setCompleteMember('member-1');
    component.submitEdit();
    expect(changed).toHaveBeenCalledWith({ mode: 'complete', memberId: 'member-1' });
  });

  it.each([false, true])('selects a person directly from equal distribution (creating: %s)', async (creating) => {
    fixture.componentRef.setInput('creating', creating);
    const changed = vi.fn();
    component.splitRuleChange.subscribe(changed);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const select: HTMLSelectElement = fixture.nativeElement.querySelector('#dialog-split-mode');
    const radios = fixture.nativeElement.querySelectorAll('input[name="completeMember"]') as NodeListOf<HTMLInputElement>;
    expect(radios).toHaveLength(2);
    expect(Array.from(radios).every((radio) => !radio.checked)).toBe(true);
    radios[1].click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(select.value).toBe('complete');
    expect(radios[1].checked).toBe(true);
    if (creating) component.amount = '12,50';
    component.submitEdit();
    expect(changed).toHaveBeenCalledWith({ mode: 'complete', memberId: 'member-2' });
    select.value = 'equal';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(Array.from(radios).every((radio) => !radio.checked)).toBe(true);
  });

  it('validates percentage shares and saves the selected rule', () => {
    const changed = vi.fn();
    const saved = vi.fn();
    component.splitRuleChange.subscribe(changed);
    component.save.subscribe(saved);
    fixture.detectChanges();
    component.changeSplitMode('percentage');
    component.percentageDrafts['member-1'] = '40,25';
    component.percentageDrafts['member-2'] = '50';
    component.submitEdit();
    expect(saved).not.toHaveBeenCalled();
    expect(component.splitError).toContain('100 %');
    component.percentageDrafts['member-2'] = '59,75';
    component.submitEdit();
    expect(changed).toHaveBeenCalledWith({ mode: 'percentage', shares: [
      { memberId: 'member-1', basisPoints: 4025 },
      { memberId: 'member-2', basisPoints: 5975 },
    ] });
    expect(saved).toHaveBeenCalledOnce();
  });

  it('loads and edits an existing percentage rule', () => {
    fixture.componentRef.setInput('splitRule', { mode: 'percentage', shares: [
      { memberId: 'member-1', basisPoints: 2500 },
      { memberId: 'member-2', basisPoints: 7500 },
    ] });
    const changed = vi.fn();
    component.splitRuleChange.subscribe(changed);
    fixture.detectChanges();
    expect(component.splitMode).toBe('percentage');
    expect(component.percentageDrafts).toEqual({ 'member-1': '25,00', 'member-2': '75,00' });
    component.percentageDrafts['member-1'] = '40';
    component.percentageDrafts['member-2'] = '60';
    component.submitEdit();
    expect(changed).toHaveBeenCalledWith({ mode: 'percentage', shares: [
      { memberId: 'member-1', basisPoints: 4000 },
      { memberId: 'member-2', basisPoints: 6000 },
    ] });
  });

  it('updates the other fixed share when two members or the amount change', () => {
    const changed = vi.fn();
    component.splitRuleChange.subscribe(changed);
    fixture.detectChanges();
    component.changeSplitMode('fixed');
    component.setFixedDraft('member-1', '2,50');
    expect(component.fixedDrafts['member-2']).toBe('10,00');
    component.setAmount('20,00');
    expect(component.fixedDrafts['member-2']).toBe('17,50');
    component.submitEdit();
    expect(changed).toHaveBeenCalledWith({ mode: 'fixed', shares: [
      { memberId: 'member-1', amountCents: 250 },
      { memberId: 'member-2', amountCents: 1750 },
    ] });
  });

  it('rejects fixed shares above the item amount', () => {
    const saved = vi.fn();
    component.save.subscribe(saved);
    fixture.detectChanges();
    component.changeSplitMode('fixed');
    component.fixedDrafts['member-1'] = '13,00';
    component.fixedDrafts['member-2'] = '0,00';
    component.submitEdit();
    expect(saved).not.toHaveBeenCalled();
    expect(component.splitError).toContain('überschreiten');
  });

  it('hides distribution while the settlement checkbox is selected', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    component.changeSplitMode('percentage');
    component.percentageDrafts['member-1'] = '30';
    fixture.detectChanges();
    const checkbox: HTMLInputElement = fixture.nativeElement.querySelector('#dialog-is-settlement');
    checkbox.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#dialog-split-mode')).toBeNull();
    expect(fixture.nativeElement.querySelector('#dialog-item-recipient')).not.toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain('In andere Liste übertragen');
    checkbox.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#dialog-split-mode')).not.toBeNull();
    expect(component.percentageDrafts['member-1']).toBe('30');
  });

  it('does not change distribution without split permission', () => {
    fixture.componentRef.setInput('canEditSplits', false);
    const changed = vi.fn();
    const saved = vi.fn();
    component.splitRuleChange.subscribe(changed);
    component.save.subscribe(saved);
    fixture.detectChanges();
    component.submitEdit();
    expect(changed).not.toHaveBeenCalled();
    expect(saved).toHaveBeenCalledOnce();
  });

  it('selects multiple categories and emits their IDs', () => {
    fixture.componentRef.setInput('categories', [
      { id: 'food', name: 'Lebensmittel' },
      { id: 'household', name: 'Haushalt' },
    ]);
    fixture.componentRef.setInput('item', { ...item, categoryIds: ['food'] });
    const saved = vi.fn();
    component.save.subscribe(saved);
    fixture.detectChanges();
    const checkboxes = fixture.nativeElement.querySelectorAll(
      '.category-token input'
    ) as NodeListOf<HTMLInputElement>;
    expect(checkboxes[0].checked).toBe(true);
    checkboxes[1].click();
    component.amount = '12,50';
    component.submitEdit();
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({
      categoryIds: ['food', 'household'],
    }));
  });
});
