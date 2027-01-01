import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BidSchemeGroups } from '../src/pages/BidChitPage';
import { BID_SCHEMES_DATA } from '../shared/bidChitData';

const schemes = BID_SCHEMES_DATA.map(s => ({
  id: s.id, chit_value_paise: s.chitValuePaise, duration_months: s.durationMonths,
  bid_method: s.bidMethod, base_installment_paise: s.baseInstallmentPaise,
}));
const groups = [2, 3, 3, 1, 4].map((scheme_id, i) => ({
  id: i + 1, scheme_id, group_name: 'BID' + (i + 1), enrolled_members: 2, member_count: 20, status: 'ACTIVE',
}));
function render(selectedId: number | null) {
  return renderToStaticMarkup(<BidSchemeGroups schemes={schemes} groups={groups}
    selectedId={selectedId} select={() => {}} openGroup={() => {}} />);
}

describe('Bid groups by amount', () => {
  it('starts with four unselected amounts and no group list', () => {
    const html = render(null);
    expect(html.match(/<button/g)).toHaveLength(4);
    expect(html).not.toContain('Bid Chit Groups');
    expect(html).not.toMatch(/BID\d/);
  });
  it.each(schemes)('shows only names for the selected scheme $id', scheme => {
    const html = render(scheme.id);
    expect(html).toContain('Bid Chit Groups');
    expect(html).toContain('Group Name');
    expect(html).toContain('Minimum Required');
    expect(html).not.toContain('Base Installment');
    const matching = groups.filter(g => g.scheme_id === scheme.id);
    expect(html.match(/<tr/g)).toHaveLength(matching.length + 1);
    for (const group of groups) {
      expect(html.includes(group.group_name)).toBe(group.scheme_id === scheme.id);
    }
  });
});
