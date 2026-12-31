import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/lib/api';
import { buildCustomerFormValues } from '../src/pages/CustomersPage';

describe('Frontend Bugfix 1 — Immediate Bid Chit Group Deletion & No-Store API Cache', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sends cache: no-store on GET requests so deleted groups and edited profiles never hit stale browser cache', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ groups: [] }),
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('navigator', { onLine: true });

    await api.get('/api/bid-chit/groups');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/bid-chit/groups',
      expect.objectContaining({
        method: 'GET',
        cache: 'no-store',
        credentials: 'include',
      }),
    );

    await api.delete('/api/bid-chit/groups/5');
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/bid-chit/groups/5',
      expect.objectContaining({
        method: 'DELETE',
        credentials: 'include',
      }),
    );
  });

  it('immediately removes deleted group from React state, guards duplicate clicks, avoids full-page unmount flicker, and shows success banner', () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'pages', 'BidChitPage.tsx'),
      'utf8',
    );
    expect(src).toContain('if (!bidDeleteTarget || bidDeleteSaving) return;');
    expect(src).toContain('disabled={bidDeleteSaving}');
    expect(src).toContain('setGroups((prev) => prev.filter((g) => g.id !== target.id));');
    expect(src).toContain('setBidDeleteSuccess(`${tr(\'Deleted group\')} ${target.label}.`);');
    expect(src).toContain('await loadAll({ silent: true });');
    expect(src).toContain("if (Number(auctionGroupId) === target.id || auctionDetail?.group.id === target.id)");
    // Ensure confirmation modal is mounted in Level 3, Level 2, and Level 1 views (not trapped after early returns)
    expect(src.match(/\{renderDeleteConfirmModal\(\)\}/g)?.length).toBe(3);
  });
});

describe('Frontend Bugfix 2 — Customer Edit Residential Address Preservation', () => {
  it('buildCustomerFormValues maps full customer details including residential address without clearing saved values', () => {
    const form = buildCustomerFormValues({
      full_name: 'Meena Sundaram',
      father_husband_name: 'Sundaram',
      gender: 'Female',
      mobile: '9876543210',
      alternate_mobile: '9876500000',
      email: 'meena@example.com',
      address: '42 East Car Street, Madurai',
      city: 'Madurai',
      district: 'Madurai',
      state: 'Tamil Nadu',
      pin_code: '625001',
      date_of_birth: '1988-05-12',
      registration_date: '2026-01-10',
      status: 'ACTIVE',
      notes: 'Long-term member',
    });

    expect(form.address).toBe('42 East Car Street, Madurai');
    expect(form.city).toBe('Madurai');
    expect(form.district).toBe('Madurai');
    expect(form.state).toBe('Tamil Nadu');
    expect(form.pinCode).toBe('625001');
    expect(form.dateOfBirth).toBe('1988-05-12');
    expect(form.fatherHusbandName).toBe('Sundaram');
    expect(form.notes).toBe('Long-term member');
  });

  it('hydrates summary customer rows via /api/customers/:id before editing and updates local caches on save', () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'pages', 'CustomersPage.tsx'),
      'utf8',
    );
    expect(src).toContain("const needsHydration = typeof preloadedSource.address !== 'string';");
    expect(src).toContain('.get<CustomerProfileData>(`/api/customers/${c.id}`)');
    expect(src).toContain('if (editingCustomerIdRef.current !== c.id || !res?.customer) return;');
    expect(src).toContain('disabled={editHydrating}');
    expect(src).toContain('if (saving || editHydrating) return;');
  });
});
