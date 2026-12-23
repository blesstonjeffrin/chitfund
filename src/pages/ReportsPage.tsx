import { t as tr } from '@/lib/language';
import React, { useCallback, useEffect, useState } from 'react';
import { Download, Filter, Printer } from 'lucide-react';
import { api } from '@/lib/api';
import {
  Button,
  Card,
  ErrorBanner,
  InputField,
  LoadingState,
  SelectField,
} from '@/components/ui/Primitives';
import { businessNow, formatDateDDMMYYYY, formatDateTimeDDMMYYYY } from '@shared/businessDate';
import { formatINR } from '@shared/money';
import { downloadCsv } from '@/lib/csvExport';

const REPORT_TYPES = [
  { id: 'DAILY_COLLECTION', get label() { return tr("1. Daily Collection Report"); } },
  { id: 'MONTHLY_COLLECTION', get label() { return tr("2. Monthly Collection Report"); } },
  { id: 'YEARLY_COLLECTION', get label() { return tr("3. Yearly Collection Report"); } },
  { id: 'CUSTOMER_PAYMENT', get label() { return tr("4. Customer Payment Report"); } },
  { id: 'FIXED_CHIT', get label() { return tr("5. Fixed Chit Report"); } },
  { id: 'BID_CHIT', get label() { return tr("6. Bid Chit Report"); } },
  { id: 'AUCTION_REPORT', get label() { return tr("7. Auction Report"); } },
  { id: 'OUTSTANDING_DUES', get label() { return tr("8. Outstanding Dues Report"); } },
  { id: 'PAYOUT_REPORT', get label() { return tr("9. Payout Report"); } },
  { id: 'COMMISSION_REPORT', get label() { return tr("10. Commission Report"); } },
];

interface ReportApiResponse {
  reportType: string;
  company: { company_name: string; address: string };
  rows: Array<Record<string, unknown>>;
  summary: Record<string, number>;
}

export function ReportsPage() {
  const [reportType, setReportType] = useState('DAILY_COLLECTION');
  const [specificDate, setSpecificDate] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [month, setMonth] = useState('');
  const [year, setYear] = useState('');
  const [chitCategory, setChitCategory] = useState('ALL');
  const [seriesCode, setSeriesCode] = useState('ALL');
  const [customerId, setCustomerId] = useState('');
  const [paymentStatus, setPaymentStatus] = useState('ALL');

  const [customers, setCustomers] = useState<Array<{ id: number; customer_code: string; full_name: string }>>([]);
  const [data, setData] = useState<ReportApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .get<{ customers: Array<{ id: number; customer_code: string; full_name: string }> }>('/api/customers')
      .then((res) => setCustomers(res.customers))
      .catch(() => {});
  }, []);

  const fetchReport = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ type: reportType });
      if (specificDate) qs.set('date', specificDate);
      if (dateFrom) qs.set('dateFrom', dateFrom);
      if (dateTo) qs.set('dateTo', dateTo);
      if (month) qs.set('month', month);
      if (year) qs.set('year', year);
      if (chitCategory !== 'ALL') qs.set('chitCategory', chitCategory);
      if (seriesCode !== 'ALL') qs.set('seriesCode', seriesCode);
      if (customerId) qs.set('customerId', customerId);
      if (paymentStatus !== 'ALL') qs.set('paymentStatus', paymentStatus);

      const res = await api.get<ReportApiResponse>(`/api/reports?${qs.toString()}`);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("Failed to generate report"));
    } finally {
      setLoading(false);
    }
  }, [
    reportType,
    specificDate,
    dateFrom,
    dateTo,
    month,
    year,
    chitCategory,
    seriesCode,
    customerId,
    paymentStatus,
  ]);

  useEffect(() => {
    void fetchReport();
  }, [fetchReport]);

  const formatCell = (key: string, val: unknown): string => {
    if (val === null || val === undefined || val === '') return '—';
    if (key.endsWith('_paise') && typeof val === 'number') {
      return formatINR(val);
    }
    if (key.endsWith('_at') && typeof val === 'string') {
      return formatDateTimeDDMMYYYY(val);
    }
    if (/(?:^|_)(?:date|dob)$/i.test(key) && typeof val === 'string') {
      return formatDateDDMMYYYY(val);
    }
    if (key === 'is_reserved') return val ? tr("Reserved") : tr("Auction");
    return /status|method|category/.test(key) ? tr(String(val)) : String(val);
  };

  const columns = data && data.rows.length > 0 ? Object.keys(data.rows[0]) : [];
  const prettyHeader = (key: string) => tr(
    key
      .replace(/_?paise$/i, '').replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase()));

  const summaryItems = data
    ? Object.entries(data.summary).map(([k, v]) => ({
        label: prettyHeader(k),
        value: k.endsWith('Paise') ? formatINR(v) : String(v),
      }))
    : [];

  const filterSummaryText = [
    specificDate && `${tr('Date')}=${formatDateDDMMYYYY(specificDate)}`,
    dateFrom && `${tr('From')}=${formatDateDDMMYYYY(dateFrom)}`,
    dateTo && `${tr('To')}=${formatDateDDMMYYYY(dateTo)}`,
    month && `${tr('Month')}=${month}`,
    year && `${tr('Year')}=${year}`,
    chitCategory !== 'ALL' && `${tr('Type')}=${chitCategory}`,
    seriesCode !== 'ALL' && `${tr('Series')}=${seriesCode}`,
    paymentStatus !== 'ALL' && `${tr('Status')}=${paymentStatus}`,
  ]
    .filter(Boolean)
    .join(' | ');

  const handleExportPdf = () => {
    if (!data) return;
    const title = REPORT_TYPES.find((r) => r.id === reportType)?.label || reportType;
    void import('@/lib/pdfGenerator').then(({ downloadReportPdf }) =>
      downloadReportPdf({
        title,
        companyName: data.company?.company_name || 'ChitFlow Financial Services',
        companyAddress: data.company?.address || '',
        filterSummary: filterSummaryText || tr("All Records"),
        columns: columns.map(prettyHeader),
        rows: data.rows.map((r) => columns.map((c) => formatCell(c, r[c]))),
        summaryItems,
        filename: `${reportType}-${businessNow().date}`,
      }),
    );
  };

  const handleExportCsv = () => {
    if (!data) return;
    downloadCsv(
      columns.map(prettyHeader),
      data.rows.map((r) => columns.map((c) => formatCell(c, r[c]))),
      `${reportType}-${businessNow().date}`,
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-end empty:hidden gap-3 no-print">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            icon={<Printer className="w-3.5 h-3.5" />}
            onClick={() => window.print()}
          >
            {tr("Print")}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<Download className="w-3.5 h-3.5" />}
            disabled={!data || data.rows.length === 0}
            onClick={handleExportCsv}
          >
            {tr("Download CSV")}
          </Button>
          <Button
            size="sm"
            icon={<Download className="w-3.5 h-3.5" />}
            disabled={!data || data.rows.length === 0}
            onClick={handleExportPdf}
          >
            {tr("Download PDF")}
          </Button>
        </div>
      </div>

      {/* Filters Card */}
      <Card
        title={tr("Filters")}
        action={
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setSpecificDate('');
              setDateFrom('');
              setDateTo('');
              setMonth('');
              setYear('');
              setChitCategory('ALL');
              setSeriesCode('ALL');
              setCustomerId('');
              setPaymentStatus('ALL');
            }}
          >
            {tr("Reset Filters")}
          </Button>
        }
        className="no-print"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <SelectField
            label={tr("Report Category")}
            value={reportType}
            onChange={(e) => setReportType(e.target.value)}
            className="lg:col-span-2"
          >
            {REPORT_TYPES.map((rt) => (
              <option key={rt.id} value={rt.id}>
                {rt.label}
              </option>
            ))}
          </SelectField>
          <InputField
            label={tr("Specific Date")}
            type="date"
            value={specificDate}
            onChange={(e) => setSpecificDate(e.target.value)}
          />
          <InputField
            label={tr("Month (YYYY-MM)")}
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
          />
          <InputField
            label={tr("Year (YYYY)")}
            placeholder={tr("e.g. 2026")}
            value={year}
            onChange={(e) => setYear(e.target.value)}
          />
          <InputField
            label={tr("Date From")}
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
          />
          <InputField
            label={tr("Date To")}
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
          />
          <SelectField
            label={tr("Chit Type")}
            value={chitCategory}
            onChange={(e) => setChitCategory(e.target.value)}
          >
            <option value="ALL">{tr("All Types")}</option>
            <option value="FIXED">{tr("Fixed Chit")}</option>
            <option value="BID">{tr("Bid Chit")}</option>
          </SelectField>
          <SelectField
            label={tr("Fixed Series")}
            value={seriesCode}
            onChange={(e) => setSeriesCode(e.target.value)}
          >
            <option value="ALL">{tr("All Series")}</option>
            <option value="A">{tr("Series A")}</option>
            <option value="B">{tr("Series B")}</option>
            <option value="C">{tr("Series C")}</option>
            <option value="D">{tr("Series D")}</option>
          </SelectField>
          <SelectField
            label={tr("Customer")}
            value={customerId}
            onChange={(e) => setCustomerId(e.target.value)}
          >
            <option value="">{tr("All Customers")}</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.full_name} ({c.customer_code})
              </option>
            ))}
          </SelectField>
          <SelectField
            label={tr("Transaction status")}
            value={paymentStatus}
            onChange={(e) => setPaymentStatus(e.target.value)}
          >
            <option value="ALL">{tr("All Statuses")}</option>
            <option value="COMPLETED">{tr("Completed")}</option>
            <option value="PENDING_VERIFICATION">{tr("Pending Verification")}</option>
            <option value="REVERSED">{tr("Reversed")}</option>
          </SelectField>
          <div className="flex items-end">
            <Button
              variant="secondary"
              className="w-full"
              icon={<Filter className="w-3.5 h-3.5" />}
              onClick={fetchReport}
            >
              {tr("Apply Filters")}
            </Button>
          </div>
        </div>
      </Card>

      {/* Report Output */}
      {loading ? (
        <LoadingState label={tr("Generating report from ledger...")} />
      ) : error ? (
        <ErrorBanner message={error} onRetry={fetchReport} />
      ) : data ? (
        <Card
          title={REPORT_TYPES.find((r) => r.id === reportType)?.label}
          subtitle={`Generated ${formatDateDDMMYYYY(new Date())} · ${
            filterSummaryText || tr("All Records")
          }`}
          noPadding
        >
          {/* Summary Bar */}
          <div className="px-5 py-3 bg-[#F8FAFC] border-b border-[#E2E8F0] flex flex-wrap items-center gap-6 text-xs">
            {summaryItems.map((item) => (
              <div key={item.label}>
                <span className="text-[#758195]">{item.label}: </span>
                <span className="font-bold text-[#14243A] tabular-nums">{item.value}</span>
              </div>
            ))}
          </div>

          {data.rows.length === 0 ? (
            <div className="p-10 text-center text-xs text-[#758195]">
              {tr("No matching records.")}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#758195] text-[11px] uppercase">
                  <tr>
                    {columns.map((col) => (
                      <th
                        key={col}
                        className={`px-4 py-2.5 whitespace-nowrap ${
                          col.endsWith('_paise') ? 'text-right' : 'text-left'
                        }`}
                      >
                        {prettyHeader(col)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0] tabular-nums">
                  {data.rows.map((row, idx) => (
                    <tr key={idx} className="hover:bg-[#F8FAFC]">
                      {columns.map((col) => (
                        <td
                          key={col}
                          className={`px-4 py-2.5 whitespace-nowrap ${
                            col.endsWith('_paise') ? 'text-right font-medium' : ''
                          }`}
                        >
                          {formatCell(col, row[col])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : null}
    </div>
  );
}
