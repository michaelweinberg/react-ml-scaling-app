import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SearchPage } from '../pages/SearchPage';

// "Today" is Friday 15 January 2027 in every test.
const TODAY = new Date(2027, 0, 15, 12);

type Pending = { url: string; signal?: AbortSignal; answer: (dates: string[]) => void; fail: () => void };
let requests: Pending[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: TODAY });
  requests = [];
  // Every call waits until the test answers it.
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      return new Promise<Response>((resolve, reject) => {
        requests.push({
          url,
          signal: init?.signal ?? undefined,
          answer: (dates) => resolve(Response.json({ lowPriceDates: dates })),
          fail: () => resolve(new Response('busy', { status: 503 })),
        });
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const lowPriceDays = () =>
  [...document.querySelectorAll('td.low-price')].map((td) => td.getAttribute('data-day'));
const day = (name: RegExp) => screen.getByRole('button', { name });

async function pickLisbon(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByRole('combobox', { name: 'Where to' }), 'lisbon{Enter}');
}
const openCalendar = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole('button', { name: 'Dates' }));

describe('date range calendar', () => {
  it('marks the low-price days the pricing service returns', async () => {
    const user = userEvent.setup();
    render(<SearchPage />);
    await pickLisbon(user);
    await openCalendar(user);

    expect(requests.map((r) => r.url)).toEqual(['/prices/low-days?location=LIS&month=2027-01']);
    expect(screen.getByText('Checking prices…')).toBeTruthy();
    expect(lowPriceDays()).toEqual([]);

    await act(async () => requests[0]!.answer(['2027-01-20', '2027-01-27']));

    await waitFor(() => expect(lowPriceDays()).toEqual(['2027-01-20', '2027-01-27']));
    expect(day(/January 20th, 2027, low price/)).toBeTruthy();
    expect(screen.queryByText('Checking prices…')).toBeNull();
    expect(screen.getByText('Low price')).toBeTruthy();
  });

  it('asks once per month view and never marks a month with another month’s answer', async () => {
    const user = userEvent.setup();
    render(<SearchPage />);
    await pickLisbon(user);
    await openCalendar(user);
    await user.click(screen.getByRole('button', { name: /next month/i }));

    expect(requests.map((r) => r.url)).toEqual([
      '/prices/low-days?location=LIS&month=2027-01',
      '/prices/low-days?location=LIS&month=2027-02',
    ]);
    expect(requests[0]!.signal?.aborted).toBe(true);

    // January's answer arrives late, while February is on show.
    await act(async () => requests[0]!.answer(['2027-01-20']));
    expect(lowPriceDays()).toEqual([]);
    expect(screen.getByText('Checking prices…')).toBeTruthy();

    await act(async () => requests[1]!.answer(['2027-02-03']));
    await waitFor(() => expect(lowPriceDays()).toEqual(['2027-02-03']));

    // Going back asks again: nothing is kept.
    await user.click(screen.getByRole('button', { name: /previous month/i }));
    expect(requests).toHaveLength(3);
    expect(lowPriceDays()).toEqual([]);
  });

  it('asks again when the city changes', async () => {
    const user = userEvent.setup();
    render(<SearchPage />);
    await pickLisbon(user);
    await openCalendar(user);
    await act(async () => requests[0]!.answer(['2027-01-20']));
    await user.click(screen.getByRole('button', { name: 'Done' }));

    const city = screen.getByRole('combobox', { name: 'Where to' });
    await user.clear(city);
    await user.type(city, 'tokyo{Enter}');
    await openCalendar(user);

    expect(requests.at(-1)!.url).toMatch(/^\/prices\/low-days\?location=(?!LIS)[A-Z]{3}&month=2027-01$/);
    expect(lowPriceDays()).toEqual([]);
  });

  it('asks for no prices until a city is chosen', async () => {
    const user = userEvent.setup();
    render(<SearchPage />);
    await openCalendar(user);

    expect(requests).toEqual([]);
    expect(screen.getByText('Choose a city to see low-price days.')).toBeTruthy();
  });

  it('disables past days and stops at 12 months', async () => {
    const user = userEvent.setup();
    render(<SearchPage />);
    await openCalendar(user);

    expect((day(/January 14th, 2027/) as HTMLButtonElement).disabled).toBe(true);
    expect((day(/January 15th, 2027/) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByRole('button', { name: /previous month/i }).getAttribute('aria-disabled')).toBe('true');
    for (let i = 0; i < 11; i++) await user.click(screen.getByRole('button', { name: /next month/i }));
    expect(screen.getByText('December 2027')).toBeTruthy();
    expect(screen.getByRole('button', { name: /next month/i }).getAttribute('aria-disabled')).toBe('true');
  });

  it('stays usable and shows no error when the pricing service fails', async () => {
    const user = userEvent.setup();
    render(<SearchPage />);
    await pickLisbon(user);
    await openCalendar(user);
    await act(async () => requests[0]!.fail());

    await waitFor(() => expect(screen.queryByText('Checking prices…')).toBeNull());
    expect(lowPriceDays()).toEqual([]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.body.textContent).not.toMatch(/error|fail|503|unavailable/i);

    await user.click(day(/January 20th, 2027/));
    await user.click(day(/January 27th, 2027/));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.getByRole('button', { name: 'Dates' }).textContent).toBe('Wed 20 Jan – Wed 27 Jan');

    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(screen.getByRole('status').textContent).toContain('Wed 20 Jan 2027 – Wed 27 Jan 2027');
  });

  it('gives up on a slow pricing call after 2 seconds, with days selectable meanwhile', async () => {
    // Clicks are fired directly here: user-event waits on the timers this test fakes.
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: TODAY });
    render(<SearchPage />);
    const city = screen.getByRole('combobox', { name: 'Where to' });
    fireEvent.change(city, { target: { value: 'lisbon' } });
    fireEvent.keyDown(city, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: 'Dates' }));

    fireEvent.click(day(/January 20th, 2027/));
    expect(day(/January 20th, 2027, selected/)).toBeTruthy();

    await act(async () => vi.advanceTimersByTime(1900));
    expect(screen.getByText('Checking prices…')).toBeTruthy();
    await act(async () => vi.advanceTimersByTime(200));
    expect(screen.queryByText('Checking prices…')).toBeNull();
    expect(requests[0]!.signal?.aborted).toBe(true);
    expect(lowPriceDays()).toEqual([]);
    expect(requests).toHaveLength(1);
  });
});
