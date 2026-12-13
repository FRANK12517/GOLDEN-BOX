function invalid(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function contributionPaymentFields(input = {}, existing = {}) {
  const mode = String(input.contribution_mode ?? input.mode ?? existing.contribution_mode ?? existing.mode ?? 'CASH').trim().toUpperCase();
  if (!['CASH', 'MOBILE_MONEY'].includes(mode)) throw invalid('Mode of contribution must be CASH or MOBILE_MONEY');
  if (mode === 'CASH') return { contribution_mode: 'CASH', momo_network: null, momo_phone: null, momo_transaction_id: null };

  const network = String(input.momo_network ?? existing.momo_network ?? '').trim().toUpperCase();
  if (!['MTN', 'TELECEL'].includes(network)) throw invalid('Choose MTN or TELECEL for the mobile money network');
  const rawPhone = String(input.momo_phone ?? existing.momo_phone ?? '').trim();
  const phone = rawPhone.replace(/[\s()-]/g, '');
  if (phone.length > 16 || !/^(?:0\d{9}|\+233\d{9})$/.test(phone)) {
    throw invalid('Enter a valid mobile money phone number, such as 0241234567 or +233241234567');
  }
  const transactionId = String(input.momo_transaction_id ?? existing.momo_transaction_id ?? '').trim();
  if (!transactionId || transactionId.length > 120) throw invalid('Mobile money transaction ID is required and must be at most 120 characters');
  return { contribution_mode: mode, momo_network: network, momo_phone: phone, momo_transaction_id: transactionId };
}

module.exports = { contributionPaymentFields };
