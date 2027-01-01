import { t as tr } from '@/lib/language';
import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Fingerprint,
  Loader2,
  MapPin,
  Phone,
  UserCheck,
  UserRound,
} from 'lucide-react';
import { api } from '@/lib/api';
import {
  normalizeOptionalUppercaseText,
  normalizeUppercaseText,
  toUppercaseInput,
} from '@shared/textNormalization';
import { Badge, Button, InputField, SelectField } from '@/components/ui/Primitives';

export interface MatchedCustomerOption {
  id: number;
  customer_code: string;
  full_name: string;
  mobile: string;
  alternate_mobile: string | null;
  email: string | null;
  address: string;
  city: string | null;
  state: string | null;
  status: string;
  kyc_status: string;
  matchType?: 'PRIMARY_MOBILE' | 'ALTERNATE_MOBILE';
}

export interface InlineCustomerFormState {
  fullName: string;
  fatherHusbandName: string;
  dateOfBirth: string;
  gender: string;
  mobile: string;
  alternateMobile: string;
  email: string;
  address: string;
  city: string;
  district: string;
  state: string;
  pinCode: string;
}

export const EMPTY_INLINE_CUSTOMER: InlineCustomerFormState = {
  fullName: '',
  fatherHusbandName: '',
  dateOfBirth: '',
  gender: '',
  mobile: '',
  alternateMobile: '',
  email: '',
  address: '',
  city: '',
  district: '',
  state: '',
  pinCode: '',
};

export function validateInlineCustomer(
  form: InlineCustomerFormState,
  selectedExisting: MatchedCustomerOption | null,
  matches: MatchedCustomerOption[],
): string | null {
  if (selectedExisting) return null;

  if (form.fullName.trim().length < 2) {
    return tr("Please enter the customer's name.");
  }
  if (!/^[0-9+\-\s]{10,15}$/.test(form.mobile.trim())) {
    return tr('Please enter a valid mobile number.');
  }
  if (matches.length > 0) {
    return tr('This mobile number is already registered. Please select "Use This Customer Profile" above or enter a different mobile number.');
  }
  if (form.alternateMobile.trim() && !/^[0-9+\-\s]{10,15}$/.test(form.alternateMobile.trim())) {
    return tr('Please enter a valid alternate mobile number.');
  }
  const normP = form.mobile.replace(/[\s-]/g, '');
  const normA = form.alternateMobile.replace(/[\s-]/g, '');
  if (normA && normA === normP) {
    return tr('Alternate mobile number must be different from primary mobile number.');
  }
  if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
    return tr('Please enter a valid email address.');
  }
  if (form.address.trim().length < 3) {
    return tr('Please enter the residential address.');
  }
  if (form.pinCode.trim() && !/^\d{6}$/.test(form.pinCode.trim())) {
    return tr('PIN code must be 6 digits.');
  }
  return null;
}

export function buildEnrollmentCustomerPayload(
  form: InlineCustomerFormState,
  selectedExisting: MatchedCustomerOption | null,
) {
  if (selectedExisting) {
    return { customerId: selectedExisting.id };
  }
  return {
    customerDetails: {
      fullName: normalizeUppercaseText(form.fullName),
      fatherHusbandName: normalizeOptionalUppercaseText(form.fatherHusbandName),
      dateOfBirth: form.dateOfBirth || null,
      gender: normalizeOptionalUppercaseText(form.gender),
      mobile: form.mobile.trim(),
      alternateMobile: form.alternateMobile.trim() || null,
      email: form.email.trim() || null,
      address: normalizeUppercaseText(form.address),
      city: normalizeOptionalUppercaseText(form.city),
      district: normalizeOptionalUppercaseText(form.district),
      state: normalizeOptionalUppercaseText(form.state),
      pinCode: form.pinCode.trim() || null,
    },
  };
}

export function InlineCustomerDetailsSection({
  form,
  onChange,
  selectedExisting,
  onSelectExisting,
  matches,
  onMatchesChange,
}: {
  form: InlineCustomerFormState;
  onChange: (next: InlineCustomerFormState) => void;
  selectedExisting: MatchedCustomerOption | null;
  onSelectExisting: (customer: MatchedCustomerOption | null) => void;
  matches: MatchedCustomerOption[];
  onMatchesChange: (matches: MatchedCustomerOption[]) => void;
}) {
  const [checkingMobile, setCheckingMobile] = useState(false);

  const normalizedDigits = form.mobile.replace(/\D/g, '');

  useEffect(() => {
    if (selectedExisting) return;
    if (normalizedDigits.length < 10) {
      onMatchesChange([]);
      return;
    }

    const timer = setTimeout(() => {
      setCheckingMobile(true);
      api
        .get<{ matches: MatchedCustomerOption[] }>(
          `/api/customers/lookup?mobile=${encodeURIComponent(form.mobile.trim())}`,
        )
        .then((res) => onMatchesChange(res.matches || []))
        .catch(() => onMatchesChange([]))
        .finally(() => setCheckingMobile(false));
    }, 250);

    return () => clearTimeout(timer);
  }, [form.mobile, normalizedDigits.length, selectedExisting, onMatchesChange]);

  return (
    <div className="border border-[#E2E8F0] rounded-lg bg-[#F8FAFC]/70 p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#E2E8F0]">
        <div className="flex items-center gap-2">
          <UserRound className="w-4 h-4 text-[#14243A]" />
          <h4 className="text-sm font-bold text-[#14243A]">{tr('Customer Details')}</h4>
        </div>
        <span className="text-[11px] text-[#758195]">
          {tr('Enter customer details below. Existing mobile numbers are detected automatically.')}
        </span>
      </div>

      {/* Confirmed Existing Customer Banner */}
      {selectedExisting ? (
        <div className="p-3.5 rounded-lg bg-[#16865C]/10 border border-[#16865C]/30 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold text-[#106344]">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{tr('Using Existing Customer Profile (No Duplicate Created)')}</span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => {
                onSelectExisting(null);
                onMatchesChange([]);
                onChange({ ...form, mobile: '' });
              }}
            >
              {tr('Use Different Customer')}
            </Button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs bg-white/80 p-2.5 rounded border border-[#16865C]/20">
            <div>
              <div className="text-[#758195]">{tr('Customer Name')}</div>
              <div className="font-semibold text-[#182230]">{selectedExisting.full_name}</div>
            </div>
            <div>
              <div className="text-[#758195]">{tr('Customer ID & Mobile')}</div>
              <div className="font-semibold text-[#14243A]">
                {selectedExisting.customer_code} · {selectedExisting.mobile}
              </div>
            </div>
            <div>
              <div className="text-[#758195]">{tr('Address')}</div>
              <div className="text-[#182230] truncate">
                {[selectedExisting.address, selectedExisting.city].filter(Boolean).join(', ')}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* B. Contact Information (Mobile First so existing customers are detected immediately) */}
          <div className="space-y-3">
            <div className="text-xs font-semibold text-[#14243A] flex items-center gap-1.5">
              <Phone className="w-3.5 h-3.5 text-[#16865C]" />
              <span>{tr('A. Contact & Mobile Check')}</span>
              {checkingMobile && (
                <span className="inline-flex items-center gap-1 text-[11px] font-normal text-[#3676B8] ml-2">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  {tr('Checking existing customers...')}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <InputField
                label={tr('Mobile Number')}
                required
                value={form.mobile}
                onChange={(e) => onChange({ ...form, mobile: e.target.value })}
                placeholder={tr('10-digit mobile number')}
              />
              <InputField
                label={tr('Alternate Mobile (Optional)')}
                value={form.alternateMobile}
                onChange={(e) => onChange({ ...form, alternateMobile: e.target.value })}
                placeholder={tr('Optional')}
              />
              <InputField
                label={tr('Email Address (Optional)')}
                type="email"
                value={form.email}
                onChange={(e) => onChange({ ...form, email: e.target.value })}
                placeholder="optional@email.com"
              />
            </div>

            {/* Duplicate / Existing Customer Match Prompt */}
            {matches.length > 0 && (
              <div className="p-3.5 rounded-lg bg-[#D99A28]/12 border border-[#D99A28]/40 space-y-2.5">
                <div className="flex items-start gap-2 text-xs text-[#805500]">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold">
                      {tr('This mobile number is already registered.')}
                    </div>
                    <div>
                      {tr('Existing customer found. Use this customer profile to continue without creating a duplicate record:')}
                    </div>
                  </div>
                </div>
                <div className="space-y-2">
                  {matches.map((m) => (
                    <div
                      key={m.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-md bg-white border border-[#E2E8F0] text-xs"
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-bold text-[#182230]">{m.full_name}</span>
                          <Badge tone="navy">
                            <Fingerprint className="w-3 h-3" />
                            <span>{m.customer_code}</span>
                          </Badge>
                          <span className="text-[#475569] tabular-nums">{m.mobile}</span>
                        </div>
                        <div className="text-[11px] text-[#758195]">
                          {[m.address, m.city, m.state].filter(Boolean).join(', ')}
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        icon={<UserCheck className="w-3.5 h-3.5" />}
                        onClick={() => onSelectExisting(m)}
                      >
                        {tr('Use This Customer Profile')}
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {normalizedDigits.length >= 10 && !checkingMobile && matches.length === 0 && (
              <div className="text-[11px] text-[#16865C] font-medium flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>
                  {tr('New mobile number — a customer profile will be created automatically in Customers.')}
                </span>
              </div>
            )}
          </div>

          {/* A. Personal Information */}
          <div className="space-y-3 pt-1">
            <div className="text-xs font-semibold text-[#14243A] flex items-center gap-1.5">
              <UserRound className="w-3.5 h-3.5 text-[#3676B8]" />
              <span>{tr('B. Personal Information')}</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <InputField
                label={tr('Customer Full Name')}
                required
                value={form.fullName}
                onChange={(e) => onChange({ ...form, fullName: toUppercaseInput(e.target.value) })}
                placeholder={tr('e.g. Rajesh Kumar')}
              />
              <InputField
                label={tr("Father's / Husband's Name")}
                value={form.fatherHusbandName}
                onChange={(e) => onChange({ ...form, fatherHusbandName: toUppercaseInput(e.target.value) })}
                placeholder={tr('Optional')}
              />
              <InputField
                label={tr('Date of Birth')}
                type="date"
                value={form.dateOfBirth}
                onChange={(e) => onChange({ ...form, dateOfBirth: e.target.value })}
              />
              <SelectField
                label={tr('Gender')}
                value={form.gender.toUpperCase()}
                onChange={(e) => onChange({ ...form, gender: toUppercaseInput(e.target.value) })}
              >
                <option value="">{tr('Optional')}</option>
                <option value="MALE">{tr('Male')}</option>
                <option value="FEMALE">{tr('Female')}</option>
                <option value="OTHER">{tr('Other')}</option>
              </SelectField>
            </div>
          </div>

          {/* C. Address Information */}
          <div className="space-y-3 pt-1">
            <div className="text-xs font-semibold text-[#14243A] flex items-center gap-1.5">
              <MapPin className="w-3.5 h-3.5 text-[#3676B8]" />
              <span>{tr('C. Address Information')}</span>
            </div>
            <InputField
              label={tr('Residential Address')}
              required
              value={form.address}
              onChange={(e) => onChange({ ...form, address: toUppercaseInput(e.target.value) })}
              placeholder={tr('Door No, Street, Locality')}
            />
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <InputField
                label={tr('City')}
                value={form.city}
                onChange={(e) => onChange({ ...form, city: toUppercaseInput(e.target.value) })}
                placeholder={tr('Optional')}
              />
              <InputField
                label={tr('District')}
                value={form.district}
                onChange={(e) => onChange({ ...form, district: toUppercaseInput(e.target.value) })}
                placeholder={tr('Optional')}
              />
              <InputField
                label={tr('State')}
                value={form.state}
                onChange={(e) => onChange({ ...form, state: toUppercaseInput(e.target.value) })}
                placeholder={tr('Optional')}
              />
              <InputField
                label={tr('PIN Code')}
                value={form.pinCode}
                onChange={(e) => onChange({ ...form, pinCode: e.target.value })}
                placeholder={tr('6 digits')}
                maxLength={6}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
