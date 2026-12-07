import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { destinations, matchDestinations } from '../search/destinations';
import { SearchPage } from './SearchPage';

afterEach(cleanup);

const city = () => screen.getByRole('combobox', { name: 'Where to' });
const travelers = () => screen.getByRole('button', { name: 'Travelers' });
const cityNames = (text: string) => matchDestinations(text).map((d) => d.city);

describe('matching cities', () => {
  it('offers all 50 cities before anything is typed', () => {
    expect(matchDestinations('')).toHaveLength(50);
    expect(destinations).toHaveLength(50);
  });

  it('ignores case and accents', () => {
    expect(cityNames('BOGOTA')).toEqual(['Bogotá']);
    expect(cityNames('cancun')).toEqual(['Cancún']);
  });

  it('puts a city-name match ahead of a country match', () => {
    // "Mexico City" starts with the query; Cancún only matches by country.
    expect(cityNames('mex')).toEqual(['Mexico City', 'Cancún']);
  });

  it('matches a later word of the city name, and the airport code', () => {
    expect(cityNames('aires')).toEqual(['Buenos Aires']);
    expect(cityNames('eze')).toEqual(['Buenos Aires']);
  });

  it('returns nothing for a city not on the list', () => {
    expect(matchDestinations('zzz')).toEqual([]);
  });
});

describe('search form', () => {
  it('picks a city by typing, adjusts travelers and shows the summary', async () => {
    const user = userEvent.setup();
    render(<SearchPage />);

    await user.type(city(), 'lis');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['LisbonPortugalLIS']);
    await user.keyboard('{Enter}');
    expect(city()).toHaveProperty('value', 'Lisbon, Portugal');
    expect(screen.queryByRole('listbox')).toBeNull();

    await user.click(travelers());
    const popover = screen.getByRole('dialog', { name: 'Travelers' });
    await user.click(within(popover).getByRole('button', { name: 'Add one adult' }));
    await user.click(within(popover).getByRole('button', { name: 'Add one child' }));
    await user.click(within(popover).getByRole('button', { name: 'Done' }));
    expect(travelers().textContent).toBe('3 adults, 1 child');

    await user.click(screen.getByRole('button', { name: 'Search' }));
    const summary = screen.getByRole('status');
    expect(summary.textContent).toContain('Lisbon, Portugal (LIS)');
    expect(summary.textContent).toContain('3 adults, 1 child');
  });

  it('moves through the list with the arrow keys and picks with enter', async () => {
    const user = userEvent.setup();
    render(<SearchPage />);

    await user.type(city(), 'united');
    const names = screen.getAllByRole('option').map((o) => o.querySelector('strong')!.textContent);
    expect(names.length).toBeGreaterThan(1);
    await user.keyboard('{ArrowDown}');
    expect(screen.getAllByRole('option')[1].getAttribute('aria-selected')).toBe('true');
    expect(city().getAttribute('aria-activedescendant')).toBe(screen.getAllByRole('option')[1].id);
    await user.keyboard('{ArrowUp}{ArrowUp}'); // wraps to the last
    await user.keyboard('{Enter}');
    expect((city() as HTMLInputElement).value.startsWith(names[names.length - 1]!)).toBe(true);
  });

  it('closes the city list on escape and keeps what was typed', async () => {
    const user = userEvent.setup();
    render(<SearchPage />);

    await user.type(city(), 'par');
    expect(screen.getByRole('listbox')).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(city()).toHaveProperty('value', 'par');
  });

  it('closes the travelers popover on escape and returns focus to its button', async () => {
    const user = userEvent.setup();
    render(<SearchPage />);

    await user.click(travelers());
    await user.tab();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(travelers());
  });

  it('keeps at least one adult and at most 9 travelers', async () => {
    const user = userEvent.setup();
    render(<SearchPage />);

    await user.click(travelers());
    const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
    await user.click(button('Remove one adult'));
    expect(button('Remove one adult').disabled).toBe(true);
    expect(button('Remove one child').disabled).toBe(true);
    for (let i = 0; i < 12; i++) await user.click(button('Add one child'));
    expect(travelers().textContent).toBe('1 adult, 8 children');
    expect(button('Add one adult').disabled).toBe(true);
    expect(button('Add one child').disabled).toBe(true);
  });

  it('asks for a city instead of showing a summary when none is picked', async () => {
    const user = userEvent.setup();
    render(<SearchPage />);

    await user.type(city(), 'atlantis');
    expect(screen.getByText(/No city matches/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(screen.getByText('Choose a city from the list.')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('');
    expect(document.activeElement).toBe(city());
  });

  it('counts a city typed out in full as picked', async () => {
    const user = userEvent.setup();
    render(<SearchPage />);

    await user.type(city(), 'tokyo');
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(screen.getByRole('status').textContent).toContain('(');
    expect(screen.getByRole('status').textContent).toContain('Tokyo');
  });
});
