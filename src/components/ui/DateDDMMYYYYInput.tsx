import React, { useEffect, useRef, useState } from 'react';
import { CalendarDays } from 'lucide-react';
import { formatDateDDMMYYYY, normalizeTypedDDMMYYYY, parseDateToIso } from '@shared/businessDate';
import { t as tr } from '@/lib/language';

/**
 * Controlled DD/MM/YYYY date input with synchronized calendar picker.
 * Always displays and accepts DD/MM/YYYY while emitting ISO YYYY-MM-DD cleanly
 * to preserve backend compatibility and prevent timezone or MM/DD/YYYY confusion.
 */
export function DateDDMMYYYYInput({
  label,
  value,
  onChange,
  required = false,
  error,
  disabled = false,
  min,
  max,
  className = '',
  id: explicitId,
}: {
  label: string;
  value: string;
  onChange: (isoDate: string) => void;
  required?: boolean;
  error?: string;
  disabled?: boolean;
  min?: string;
  max?: string;
  className?: string;
  id?: string;
}) {
  const generatedId = React.useId();
  const id = explicitId ?? generatedId;
  const nativePickerRef = useRef<HTMLInputElement | null>(null);
  const [textValue, setTextValue] = useState(() => (value ? formatDateDDMMYYYY(value, '') : ''));
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (value && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
      setTextValue(formatDateDDMMYYYY(value, ''));
      setLocalError(null);
    } else if (!value && textValue === '') {
      setLocalError(null);
    }
  }, [value]);

  const effectiveError = error || localError || undefined;

  const handleTextChange = (raw: string) => {
    const cleaned = normalizeTypedDDMMYYYY(raw);
    setTextValue(cleaned);
    if (!cleaned.trim()) {
      setLocalError(null);
      onChange('');
      return;
    }
    const iso = parseDateToIso(cleaned);
    if (iso) {
      setLocalError(null);
      onChange(iso);
    } else {
      onChange('');
    }
  };

  const handleBlur = () => {
    const trimmed = textValue.trim();
    if (!trimmed) {
      setLocalError(required ? tr('Enter a valid date in DD/MM/YYYY format (e.g., 15/02/2027).') : null);
      return;
    }
    const iso = parseDateToIso(trimmed);
    if (!iso) {
      setLocalError(tr('Enter a valid date in DD/MM/YYYY format (e.g., 15/02/2027).'));
      onChange('');
      return;
    }
    setTextValue(formatDateDDMMYYYY(iso, ''));
    setLocalError(null);
    onChange(iso);
  };

  return (
    <div className={className}>
      <label htmlFor={id} className="block text-sm font-semibold text-[#182230] mb-1.5">
        {label}
        {required && <span className="text-[#B42318] ml-0.5">*</span>}
      </label>
      <div className="relative flex items-center">
        <input
          id={id}
          type="text"
          inputMode="numeric"
          placeholder="DD/MM/YYYY"
          maxLength={10}
          required={required}
          disabled={disabled}
          value={textValue}
          onChange={(e) => handleTextChange(e.target.value)}
          onBlur={handleBlur}
          aria-required={required}
          aria-invalid={Boolean(effectiveError)}
          className={`w-full min-h-11 sm:min-h-10 pl-3 pr-10 py-2 text-sm bg-white border rounded-lg text-[#182230] placeholder:text-[#94A3B8] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#3676B8]/25 focus:border-[#3676B8] transition-colors ${
            effectiveError ? 'border-[#D94B4B]' : 'border-[#CBD5E1]'
          }`}
        />
        <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center justify-center">
          <button
            type="button"
            disabled={disabled}
            aria-label={tr('Open calendar picker')}
            title={tr('Open calendar picker')}
            onClick={() => {
              const picker = nativePickerRef.current;
              if (!picker || disabled) return;
              if (typeof picker.showPicker === 'function') {
                try {
                  picker.showPicker();
                  return;
                } catch {
                  // Fallback to focus/click below
                }
              }
              picker.focus();
              picker.click();
            }}
            className="min-h-9 min-w-9 flex items-center justify-center rounded-md text-[#475569] hover:text-[#14243A] hover:bg-[#F1F5F9] cursor-pointer"
          >
            <CalendarDays className="w-4 h-4" />
          </button>
          <input
            ref={nativePickerRef}
            type="date"
            aria-hidden="true"
            tabIndex={-1}
            min={min}
            max={max}
            disabled={disabled}
            value={/^\d{4}-\d{2}-\d{2}$/.test(value) ? value : ''}
            onChange={(e) => {
              const nextIso = e.target.value;
              if (nextIso && /^\d{4}-\d{2}-\d{2}$/.test(nextIso)) {
                setTextValue(formatDateDDMMYYYY(nextIso, ''));
                setLocalError(null);
                onChange(nextIso);
              }
            }}
            className="sr-only"
          />
        </div>
      </div>
      {effectiveError && <p className="text-sm text-[#B42318] mt-1">{effectiveError}</p>}
    </div>
  );
}
