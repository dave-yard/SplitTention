import { registerLocaleData } from '@angular/common';
import localeDe from '@angular/common/locales/de';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExpenseItem, ExpenseList } from '../../../types/group';
import { AuthService } from '../../auth/auth.service';
import { ExpenseDetailPage } from './expense-detail.page';

const list: ExpenseList = {
  id: 'list-1', groupId: 'group-1', name: 'Einkauf', status: 'open',
  createdAt: '2026-01-01', completedAt: null, paidAt: null,
};

function item(overrides: Partial<ExpenseItem>): ExpenseItem {
  return {
    id: 'receipt', listId: 'list-1', name: 'Supermarkt', amountCents: 1000,
    paidByMemberId: 'member-1', isPayerAllocation: false, isReceipt: true,
    processingStatus: 'completed_manual', parentItemId: null, comment: null,
    item_date: '2026-01-01', createdAt: '2026-01-01', ...overrides,
  };
}

describe('ExpenseDetailPage', () => {
  let fixture: ComponentFixture<ExpenseDetailPage>;
  let page: ExpenseDetailPage;

  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.spyOn(ExpenseDetailPage.prototype, 'ngOnInit').mockResolvedValue();
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value: vi.fn(function (this: HTMLDialogElement) { this.setAttribute('open', ''); }),
    });
    registerLocaleData(localeDe);
    await TestBed.configureTestingModule({
      imports: [ExpenseDetailPage],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: new Map([['groupId', 'group-1'], ['listId', 'list-1']]) } } },
        { provide: AuthService, useValue: { session: () => null } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(ExpenseDetailPage);
    page = fixture.componentInstance;
    page.list.set(list);
    page.loading.set(false);
    page.canCreate.set(true);
    page.canEdit.set(true);
    page.canDelete.set(true);
    page.items.set([
      item({}),
      item({ id: 'child', name: 'Bio Milch', amountCents: 400, isReceipt: false, parentItemId: 'receipt' }),
      item({ id: 'single', name: 'Brot', amountCents: 250, isReceipt: false }),
    ]);
    fixture.detectChanges();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows a direct settlement without adding it to the expense total', () => {
    page.members.set([
      { id: 'member-1', displayName: 'Alex' } as never,
      { id: 'member-2', displayName: 'Anna' } as never,
    ]);
    page.items.set([
      item({ id: 'expense', isReceipt: false, amountCents: 60000 }),
      item({ id: 'payment', name: 'Ausgleich', isReceipt: false, amountCents: 20000,
        paidByMemberId: 'member-2', settlementRecipientId: 'member-1' }),
    ]);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('.expense-toolbar__title')?.textContent).toContain('600,00');
    expect(root.querySelector('.settlement-details')?.textContent).toContain('100,00');
    expect(root.textContent).toContain('Ausgleichszahlung an Alex');
    const paymentRow = Array.from(root.querySelectorAll('.item-row'))
      .find((row) => row.textContent?.includes('Ausgleichszahlung an Alex'));
    expect(paymentRow?.textContent).toContain('Ausgleich');
    expect(paymentRow?.textContent).toContain('01.01.2026');
    expect(paymentRow?.textContent).toContain('200,00');
  });

  it('offers all three PDF report variants beside the search field', () => {
    const root: HTMLElement = fixture.nativeElement;
    const settings = root.querySelector('.report-options summary');
    expect(settings?.getAttribute('aria-label')).toBe('Listenoptionen und PDF-Berichte');
    expect(root.querySelector('#item-search')?.parentElement).toContain(settings);
    expect(root.querySelector('.report-options')?.textContent).toContain('Nach Datum');
    expect(root.querySelector('.report-options')?.textContent).toContain('Alphabetisch');
    expect(root.querySelector('.report-options')?.textContent).toContain('Nach Kategorie');
    expect(root.querySelector('.report-options')?.textContent).toContain('Alle drei PDF-Berichte');
  });

  it('reserves the preview tab before generating the PDF and opens the resulting blob', async () => {
    page.group.set({
      id: 'group-1', name: 'Gruppe', sortNr: 0, memberCount: 1,
      currentUserIsAdmin: true, archivedAt: null,
    });
    const replace = vi.fn();
    const preview: Window = Object.create(window);
    Object.defineProperty(preview, 'location', { value: { replace } });
    Object.defineProperty(preview, 'closed', { value: false });
    const open = vi.spyOn(window, 'open').mockReturnValue(preview);
    page.members.set([{
      id: 'member-1', displayName: 'Alex', userId: null, email: null,
      role: 'member', membershipStatus: 'active', canCreateItems: false,
      canEditItems: false, canDeleteItems: false, canEditSplits: false, canCloseLists: false,
    }]);
    page.items.set([item({ id: 'expense', isReceipt: false })]);
    const createObjectURL = vi.fn().mockReturnValue('blob:pdf-preview');
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL }));

    const result = page.printPdf('date');
    expect(open).toHaveBeenCalledOnce();
    expect(createObjectURL).not.toHaveBeenCalled();
    await result;

    expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
    expect(createObjectURL.mock.calls[0][0].type).toBe('application/pdf');
    expect(replace).toHaveBeenCalledWith('blob:pdf-preview');
    expect(page.error()).toBe('');
  });

  it('closes reserved tabs and reports a blocked preview', async () => {
    page.group.set({
      id: 'group-1', name: 'Gruppe', sortNr: 0, memberCount: 1,
      currentUserIsAdmin: true, archivedAt: null,
    });
    const close = vi.fn();
    const preview: Window = Object.create(window);
    Object.defineProperty(preview, 'close', { value: close });
    vi.spyOn(window, 'open').mockReturnValueOnce(preview).mockReturnValueOnce(null);

    await page.printAllPdfs();

    expect(close).toHaveBeenCalledOnce();
    expect(page.error()).toContain('Pop-ups');
    expect(page.printingPdf()).toBe(false);
  });

  it('opens all three previews in tabs reserved during the click', async () => {
    page.group.set({
      id: 'group-1', name: 'Gruppe', sortNr: 0, memberCount: 1,
      currentUserIsAdmin: true, archivedAt: null,
    });
    page.members.set([{
      id: 'member-1', displayName: 'Alex', userId: null, email: null,
      role: 'member', membershipStatus: 'active', canCreateItems: false,
      canEditItems: false, canDeleteItems: false, canEditSplits: false, canCloseLists: false,
    }]);
    page.items.set([item({ id: 'expense', isReceipt: false })]);
    const replacements = [vi.fn(), vi.fn(), vi.fn()];
    const open = vi.spyOn(window, 'open');
    for (const replace of replacements) {
      const preview: Window = Object.create(window);
      Object.defineProperty(preview, 'location', { value: { replace } });
      Object.defineProperty(preview, 'closed', { value: false });
      open.mockReturnValueOnce(preview);
    }
    const createObjectURL = vi.fn()
      .mockReturnValueOnce('blob:date')
      .mockReturnValueOnce('blob:alphabetical')
      .mockReturnValueOnce('blob:category');
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL }));

    const result = page.printAllPdfs();
    expect(open).toHaveBeenCalledTimes(3);
    await result;

    expect(replacements[0]).toHaveBeenCalledWith('blob:date');
    expect(replacements[1]).toHaveBeenCalledWith('blob:alphabetical');
    expect(replacements[2]).toHaveBeenCalledWith('blob:category');
    expect(page.error()).toBe('');
  });

  it('closes the reserved tab when PDF generation fails', async () => {
    page.group.set({
      id: 'group-1', name: 'Gruppe', sortNr: 0, memberCount: 0,
      currentUserIsAdmin: true, archivedAt: null,
    });
    const close = vi.fn();
    const preview: Window = Object.create(window);
    Object.defineProperty(preview, 'close', { value: close });
    vi.spyOn(window, 'open').mockReturnValue(preview);

    await page.printPdf('date');

    expect(close).toHaveBeenCalledOnce();
    expect(page.error()).toContain('Gruppenmitglieder');
  });

  it('shows a red remainder while collapsed and totals only top-level items even when searching', () => {
    const root: HTMLElement = fixture.nativeElement;
    const details = root.querySelector('details.item-children') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.querySelector('.remainder-warning')?.textContent).toContain('6,00');
    expect(root.querySelector('.expense-toolbar__title')?.textContent).toContain('12,50');

    page.searchText = 'milch';
    fixture.detectChanges();
    expect(root.querySelector('details.item-children')?.hasAttribute('open')).toBe(true);
    expect(root.querySelector('mark')?.textContent?.toLowerCase()).toBe('milch');
    expect(root.textContent).toContain('Supermarkt');
    expect(root.textContent).not.toContain('Brot');
    expect(root.querySelector('.expense-toolbar__title')?.textContent).toContain('12,50');
  });

  it('shows a settlement preview for the whole list, including receipt splits, while searching', () => {
    page.members.set([
      { id: 'member-1', displayName: 'Alex' } as never,
      { id: 'member-2', displayName: 'Anna' } as never,
    ]);
    page.splitRules.set({ child: { mode: 'complete', memberId: 'member-2' } });
    page.searchText = 'Brot';
    fixture.detectChanges();

    const root: HTMLElement = fixture.nativeElement;
    const details = root.querySelector<HTMLDetailsElement>('.settlement-details')!;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain('Anna erstattet Alex');
    expect(details.textContent).toContain('8,25');
    expect(details.textContent).toContain('Bonbeträge und individuelle Verteilungen');
    expect(details.textContent).not.toContain('noch nicht berücksichtigt');
    expect(root.querySelector('.expense-sticky-header #item-search')).not.toBeNull();
    expect(root.querySelector('.expense-sticky-header .expense-toolbar')).not.toBeNull();
    expect(details.querySelector('summary')?.textContent).toContain('8,25');
    expect(details.querySelector('summary')?.textContent).toContain('ca.');
    expect(root.querySelector('.expense-sticky-footer')?.textContent).not.toContain('Gesamtsumme');
  });

  it('includes the receipt total and calculates individually distributed sub-items separately', () => {
    page.members.set([
      { id: 'member-1', displayName: 'Alex' } as never,
      { id: 'member-2', displayName: 'Anna' } as never,
    ]);
    page.items.set([
      item({ amountCents: 10000 }),
      item({ id: 'personal', amountCents: 2000, isReceipt: false, parentItemId: 'receipt' }),
      item({ id: 'shared', amountCents: 3000, isReceipt: false, parentItemId: 'receipt' }),
    ]);
    page.splitRules.set({
      personal: { mode: 'complete', memberId: 'member-2' },
      shared: { mode: 'percentage', shares: [
        { memberId: 'member-1', basisPoints: 7500 },
        { memberId: 'member-2', basisPoints: 2500 },
      ] },
    });
    fixture.detectChanges();

    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('.expense-toolbar__title')?.textContent).toContain('100,00');
    expect(root.querySelector('.settlement-details')?.textContent).toContain('Anna erstattet Alex');
    expect(root.querySelector('.settlement-details summary')?.textContent).toContain('52,50');

    page.items.set([item({ amountCents: 10000 })]);
    fixture.detectChanges();
    expect(root.querySelector('.settlement-details summary')?.textContent).toContain('50,00');
  });

  it('warns only when a receipt is still being processed or reviewed', () => {
    page.members.set([
      { id: 'member-1', displayName: 'Alex' } as never,
      { id: 'member-2', displayName: 'Anna' } as never,
    ]);
    page.items.set([
      item({ amountCents: 10000 }),
      item({ id: 'pending', amountCents: 0, processingStatus: 'needs_review' }),
    ]);
    fixture.detectChanges();
    const details: HTMLElement = fixture.nativeElement.querySelector('.settlement-details');
    expect(details.textContent).toContain('muss geprüft werden');
    expect(details.querySelector('summary')?.textContent).toContain('50,00');

    page.items.update((items) => items.map((entry) => entry.id === 'pending'
      ? { ...entry, amountCents: 2000, processingStatus: 'completed_manual' }
      : entry));
    fixture.detectChanges();
    expect(details.textContent).not.toContain('muss geprüft werden');
    expect(details.querySelector('summary')?.textContent).toContain('60,00');
  });

  it('reports invalid settlement data instead of showing an empty or incorrect preview', () => {
    page.members.set([{ id: 'member-1', displayName: 'Alex' } as never]);
    page.items.set([item({}), item({ id: 'child', amountCents: 1100, isReceipt: false, parentItemId: 'receipt' })]);
    fixture.detectChanges();
    const details: HTMLElement = fixture.nativeElement.querySelector('.settlement-details');
    expect(details.querySelector('[role="alert"]')?.textContent).toContain('übersteigen');
    expect(details.querySelector('summary')?.textContent).toContain('nicht verfügbar');
    expect(details.textContent).not.toContain('keine Rückzahlungen');

    page.splitRulesError.set('Aufteilungen konnten nicht geladen werden.');
    fixture.detectChanges();
    expect(details.querySelector('[role="alert"]')?.textContent).toContain('nicht geladen');
  });

  it('uses saved payments for completed lists rather than recalculating them', () => {
    page.list.set({ ...list, status: 'completed' });
    page.members.set([
      { id: 'member-1', displayName: 'Alex' } as never,
      { id: 'member-2', displayName: 'Anna' } as never,
    ]);
    page.payments.set([
      { id: 'payment-1', listId: 'list-1', fromMemberId: 'member-2', toMemberId: 'member-1',
        amountCents: 999, status: 'paid', paidAt: null, paidByUserId: null },
      { id: 'payment-2', listId: 'list-1', fromMemberId: 'member-2', toMemberId: 'member-1',
        amountCents: 321, status: 'pending', paidAt: null, paidByUserId: null },
      { id: 'payment-3', listId: 'list-1', fromMemberId: 'member-2', toMemberId: 'member-1',
        amountCents: 500, status: 'pending', paidAt: null, paidByUserId: null },
    ]);
    page.splitRulesError.set('Aufteilungen konnten nicht geladen werden.');
    fixture.detectChanges();
    const details: HTMLElement = fixture.nativeElement.querySelector('.settlement-details');
    expect(details.textContent).toContain('Anna erstattet Alex');
    expect(details.textContent).toContain('3,21');
    expect(details.querySelector('summary')?.textContent).toContain('5,00');
    expect(details.querySelector('[role="alert"]')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Bezahlt');

    page.payments.update((payments) => payments.map((payment) => ({ ...payment, status: 'paid' })));
    fixture.detectChanges();
    expect(details.querySelector('summary')?.textContent).toContain('0,00');
  });

  it('lists completely assigned sub-items first with the payer or own percentage under the price', () => {
    page.items.set([
      item({}),
      item({ id: 'rest', name: 'Rest', amountCents: 100, isReceipt: false, parentItemId: 'receipt' }),
      item({ id: 'split', name: 'Käse', amountCents: 200, isReceipt: false, parentItemId: 'receipt' }),
      item({ id: 'full', name: 'Wein', amountCents: 300, isReceipt: false, parentItemId: 'receipt' }),
    ]);
    page.members.set([{ id: 'member-2', displayName: 'Anna' } as never]);
    page.currentMemberId.set('member-1');
    page.splitRules.set({
      full: { mode: 'complete', memberId: 'member-2' },
      split: { mode: 'percentage', shares: [{ memberId: 'member-1', basisPoints: 5500 }, { memberId: 'member-2', basisPoints: 4500 }] },
    });
    fixture.detectChanges();

    const rows = Array.from(fixture.nativeElement.querySelectorAll('details.item-children .item-row')) as HTMLElement[];
    expect(rows.map((row) => row.querySelector('h3')?.textContent)).toEqual([
      expect.stringContaining('Wein'), expect.stringContaining('Rest'), expect.stringContaining('Käse'),
    ]);
    expect(rows[0].querySelector('.item-assignment')?.textContent).toBe('Anna');
    expect(rows[1].querySelector('.item-assignment')).toBeNull();
    expect(rows[2].querySelector('.item-assignment')?.textContent).toBe('55%');
  });

  it('shows complete assignments on receipt headers and single items as on sub-items', () => {
    page.members.set([
      { id: 'member-1', displayName: 'Alex' } as never,
      { id: 'member-2', displayName: 'Anna' } as never,
    ]);
    page.splitRules.set({
      receipt: { mode: 'complete', memberId: 'member-2' },
      child: { mode: 'complete', memberId: 'member-2' },
      single: { mode: 'complete', memberId: 'member-1' },
    });
    fixture.detectChanges();

    const rows = Array.from(fixture.nativeElement.querySelectorAll('.item-row')) as HTMLElement[];
    expect(rows.map((row) => row.querySelector('.item-assignment')?.textContent)).toEqual([
      'Anna', 'Anna', 'Alex',
    ]);
    expect(fixture.nativeElement.querySelector('.settlement-details summary')?.textContent).toContain('10,00');
  });

  it('only shows delete controls when enabled and permitted', () => {
    const root: HTMLElement = fixture.nativeElement;
    const toggle = root.querySelector<HTMLButtonElement>('button[aria-label="Löschmodus umschalten"]')!;
    expect(root.querySelector('button[aria-label^="Position löschen:"]')).toBeNull();
    toggle.click();
    fixture.detectChanges();
    expect(root.querySelectorAll('button[aria-label^="Position löschen:"]').length).toBe(3);
    page.canDelete.set(false);
    fixture.detectChanges();
    expect(root.querySelector('button[aria-label="Löschmodus umschalten"]')).toBeNull();
    expect(root.querySelector('button[aria-label^="Position löschen:"]')).toBeNull();
  });

  it('offers distinct camera and file inputs', () => {
    const root: HTMLElement = fixture.nativeElement;
    const camera = root.querySelector<HTMLInputElement>('input[capture="environment"]');
    expect(camera?.accept).toBe('image/*');
    expect(root.querySelector<HTMLInputElement>('.scan-options input:not([capture])')?.accept)
      .toBe('image/*,application/pdf');
  });

  it('opens the shared dialog for adding and protects transferred items from modification', () => {
    const root: HTMLElement = fixture.nativeElement;
    root.querySelector<HTMLButtonElement>('button[aria-label="Position hinzufügen"]')!.click();
    page.transferLockedIds.set(new Set(['single']));
    page.deleteMode.set(true);
    fixture.detectChanges();
    expect(root.querySelector('app-expense-item-dialog dialog')).not.toBeNull();
    expect(root.querySelector('#dialog-item-kind')).not.toBeNull();
    expect(root.querySelector('#expense-dialog-title')?.textContent).toContain('Position hinzufügen');
    expect(root.querySelector('button[aria-label="Position bearbeiten: Brot"]')).toBeNull();
    expect(root.querySelector('button[aria-label="Position löschen: Brot"]')).toBeNull();
    expect(root.textContent).toContain('Übertrag · geschützt');
  });

  it('opens editing in a modal and keeps transfer inside that modal', async () => {
    page.canCreate.set(true);
    page.transferTargets.set([{ ...list, id: 'list-2' }]);
    page.editSplitRule = { mode: 'equal' };
    page.editingItemId.set('single');
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('app-expense-item-dialog dialog')).not.toBeNull();
    expect(root.querySelector('button[aria-label="Position bearbeiten: Brot"]')).toBeNull();
    expect(root.querySelector('button[aria-label="Position bearbeiten: Supermarkt"]')).not.toBeNull();
    expect(root.textContent).toContain('In andere Liste übertragen');
  });
});
