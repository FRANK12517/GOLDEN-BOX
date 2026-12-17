'use strict';

function cents(value, label = 'Amount') {
  const raw = String(value ?? '');
  if (!/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(raw)) throw Object.assign(new Error(`${label} must be a non-negative amount with at most two decimal places`), { status: 400 });
  const [whole, fraction = ''] = raw.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0') || '0');
}

function money(centsValue) {
  const value = BigInt(centsValue);
  return `${value / 100n}.${String(value % 100n).padStart(2, '0')}`;
}

function bufferByMonth(periods, mode, value) {
  if (!['pct', 'amt'].includes(mode)) throw Object.assign(new Error('Buffer type must be Percentage or GHS'), { status: 400 });
  const valueCents = cents(value, 'Buffer value');
  if (mode === 'pct' && valueCents > 10000n) throw Object.assign(new Error('Buffer percentage cannot exceed 100%'), { status: 400 });
  let base = 0n, calculated = 0n;
  const normalized = periods.map(period => {
    const gross = cents(period.gross_interest, 'Interest base');
    const reserve = mode === 'pct' ? (gross * valueCents + 5000n) / 10000n : (gross < valueCents ? gross : valueCents);
    base += gross;
    calculated += reserve;
    return { month: String(period.month), gross_interest: money(gross), buffer_amount: money(reserve) };
  });
  return { base_cents: base, calculated_cents: calculated, periods: normalized };
}

function evenSplit(totalCents, count) {
  if (!Number.isInteger(count) || count < 1) throw Object.assign(new Error('Add at least one Buffer Settlement recipient'), { status: 400 });
  const total = BigInt(totalCents), divisor = BigInt(count), base = total / divisor, remainder = Number(total % divisor);
  return Array.from({ length: count }, (_, index) => money(base + (index < remainder ? 1n : 0n)));
}

function validateSettlementEntries(entries, availableCents) {
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > 100) throw Object.assign(new Error('Add between 1 and 100 Buffer Settlement recipients'), { status: 400 });
  const parsed = entries.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw Object.assign(new Error(`Invalid Buffer Settlement row ${index + 1}`), { status: 400 });
    const memberId = String(entry.member_id || '').trim();
    const name = String(entry.name || '').trim().replace(/\s+/g, ' ');
    if (memberId && name) throw Object.assign(new Error(`Choose a registered member or enter a non-registered name in row ${index + 1}, not both`), { status: 400 });
    if (!memberId && (!name || name.length > 160)) throw Object.assign(new Error(`Enter a valid recipient name in row ${index + 1}`), { status: 400 });
    return { member_id: memberId || null, name: memberId ? null : name, raw_amount: entry.amount == null || String(entry.amount).trim() === '' ? '' : String(entry.amount).trim() };
  });
  const members = parsed.filter(row => row.member_id).map(row => row.member_id);
  if (new Set(members).size !== members.length) throw Object.assign(new Error('A registered member may appear only once in the settlement list'), { status: 400 });
  const specified = parsed.filter(row => row.raw_amount !== '');
  let amounts;
  if (!specified.length) amounts = evenSplit(availableCents, parsed.length);
  else {
    if (specified.length !== parsed.length) throw Object.assign(new Error('Enter an amount for every recipient or leave all amounts blank for an even split'), { status: 400 });
    amounts = parsed.map((row, index) => {
      const amount = cents(row.raw_amount, `Recipient ${index + 1} amount`);
      return money(amount);
    });
    const total = amounts.reduce((sum, amount) => sum + cents(amount), 0n);
    if (total !== BigInt(availableCents)) throw Object.assign(new Error('Recipient amounts must add up exactly to the available GHC buffer amount'), { status: 400 });
  }
  return parsed.map((row, index) => ({ ...row, amount: amounts[index] }));
}

function rankTopContributors(members, contributions, archivedContributions, limit = 3) {
  const totals = new Map(members.map(member => [member.id, 0n]));
  for (const row of [...contributions, ...archivedContributions]) {
    if (totals.has(row.member_id)) totals.set(row.member_id, totals.get(row.member_id) + cents(row.amount));
  }
  return members.map(member => ({ ...member, contribution_total: totals.get(member.id) || 0n }))
    .sort((a, b) => a.contribution_total === b.contribution_total
      ? String(a.full_name).localeCompare(String(b.full_name)) || String(a.id).localeCompare(String(b.id))
      : a.contribution_total > b.contribution_total ? -1 : 1)
    .slice(0, limit);
}

module.exports = { cents, money, bufferByMonth, evenSplit, validateSettlementEntries, rankTopContributors };
