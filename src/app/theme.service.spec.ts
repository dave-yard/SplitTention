import { TestBed } from '@angular/core/testing';
import { ThemeService } from './theme.service';

describe('ThemeService', () => {
  beforeEach(() => {
    localStorage.removeItem('splittention-theme');
    document.documentElement.removeAttribute('data-theme');
    TestBed.resetTestingModule();
  });

  afterEach(() => {
    localStorage.removeItem('splittention-theme');
    document.documentElement.removeAttribute('data-theme');
  });

  it('uses teal by default and switches and saves the theme', () => {
    const service = TestBed.inject(ThemeService);
    expect(service.theme()).toBe('teal');
    expect(document.documentElement.dataset['theme']).toBe('teal');

    service.setTheme('zelda');
    expect(service.theme()).toBe('zelda');
    expect(document.documentElement.dataset['theme']).toBe('zelda');
    expect(localStorage.getItem('splittention-theme')).toBe('zelda');
  });

  it('restores a saved theme and ignores unknown saved values', () => {
    localStorage.setItem('splittention-theme', 'zelda-gold');
    expect(TestBed.inject(ThemeService).theme()).toBe('zelda-gold');

    TestBed.resetTestingModule();
    localStorage.setItem('splittention-theme', 'invalid');
    expect(TestBed.inject(ThemeService).theme()).toBe('teal');
    expect(document.documentElement.dataset['theme']).toBe('teal');
  });
});
