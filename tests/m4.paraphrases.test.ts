import { describe, expect, it } from 'vitest';
import { parseRuleText } from '../src/engine/compiler/index.js';

const L = (fact: string, op: string, value: unknown) => ({ fact, op, value });
const H = (cond: string) => `If ${cond}, hold it as mule activity and keep checking the rest.`;

// [text, expected condition]. Covers features, built-ins, event paths, structures and near-duplicates.
const CASES: Array<[string, unknown]> = [
  // Wordings from NIGHT_WATCH_FAILURE_REPORT.md.
  [H('the memo is none of an empty list of values, which is true for a present memo'), L('event.memo', 'not_in', [])],
  [H("the customer's age band equals ages 26 to 35"), L('event.customer.age_band', 'eq', '26-35')],
  [H("the days since the customer's last activity before tonight equals 2"), L('event.customer.last_active_days', 'eq', 2)],
  [H('the customer\'s usual city equals "Dhaka"'), L('event.customer.home_geo', 'eq', 'Dhaka')],
  [H('whether the payee is new is missing or null'), L('counterparty.is_new', 'is_missing', null)],
  [H("whether it is made from the customer's usual city or district is not equal to the number 1"), L('txn.geo_is_home', 'neq', 1)],
  [H('whether the payee has been confirmed as fraud is missing or null'), L('counterparty.confirmed_fraud', 'is_missing', null)],
  [H("the total of the account's transfers to a never-before-paid payee in the 90 minutes before this one is 100 Taka or more"), L('f.out_new_sum_90m', 'gte', 100)],
  [H('the number of different device values the customer logged in from in the 60 minutes before this one is missing'), L('f.devices_60m', 'is_missing', null)],
  [H('the number of different customer values on the same device across logins or transfers in the 60 minutes before this one is missing'), L('f.dev_people_60m', 'is_missing', null)],
  [H('the number of transfers or MFS cash-outs of at least 10000 Taka from the same device in the 60 minutes before this one is missing'), L('f.dev_big_60m', 'is_missing', null)],
  [H('the number of card payments of no more than 100 Taka on the same card in the 10 minutes before this one is missing'), L('f.small_card_10m', 'is_missing', null)],
  [H('the amount sent to a new payee is 5000 Taka or more'), L('event.amount', 'gte', 5000)],
  [H("the customer's usual city is missing"), L('event.customer.home_geo', 'is_missing', null)],
  ['If the customer moved to a new device 30 minutes ago or less and the amount is at least 20000 Taka, hold it as an account takeover and keep checking the rest.', { all: [L('f.mins_since_device_change', 'lte', 30), L('event.amount', 'gte', 20000)] }],
  ["If the customer reset their password 15 minutes ago or less, decline it as an account takeover and don't check any further rules.", L('f.mins_since_reset', 'lte', 15)],
  ['Hold it as mule activity when the account made 3 or more MFS cash-outs in the 10 minutes before this one. Keep checking the rest.', L('f.cashouts_10m', 'gte', 3)],
  [H('the largest MFS cash-out from this account in the 45 minutes before this one is more than 20000 Taka'), L('f.cash_max_45m', 'gt', 20000)],
  [H('2 or more different people used this device for logins or transfers in the 60 minutes before this one'), L('f.dev_people_60m', 'gte', 2)],
  [H('the customer logged in from 3 or more different devices in the 60 minutes before this one'), L('f.devices_60m', 'gte', 3)],
  [H('this device had 4 or more failed logins in the 30 minutes before this one'), L('f.dev_fail_30m', 'gte', 4)],
  [H('the customer failed to log in 2 or more times in the 30 minutes before this one'), L('f.failed_logins_30m', 'gte', 2)],
  [H('the customer failed to log in 5 or more times in the 60 minutes before this one'), L('f.failed_logins_60m', 'gte', 5)],
  [H('the memo of the latest transfer from this account contains any of these, ignoring case: "gift card", "bitcoin"'), L('f.last_memo', 'contains_any', ['gift card', 'bitcoin'])],
  [H('the total sent to payees they had never paid before in the 90 minutes before this one is 30000 Taka or more'), L('f.out_new_sum_90m', 'gte', 30000)],
  [H('the customer is a student and the amount is more than 5000 Taka'), { all: [L('event.customer.segment', 'eq', 'STUDENT'), L('event.amount', 'gt', 5000)] }],
  [H('the transfer is sent over RTGS'), L('event.rail', 'eq', 'RTGS')],
  [H('the account was opened less than 30 days ago'), L('event.customer.account_age_days', 'lt', 30)],
  [H('the customer was last active 180 days ago or more'), L('event.customer.last_active_days', 'gte', 180)],
  [H('the hour of the day in Dhaka is 2 or more and the hour is 4 or less'), { all: [L('txn.hour', 'gte', 2), L('txn.hour', 'lte', 4)] }],
  [H('the card was used 3 or more times in the 5 minutes before this one'), L('f.card_cnt_5m', 'gte', 3)],
  [H('the customer has made 2 or more bill payments in the 20 minutes before this one'), L('f.bills_20m', 'gte', 2)],
  [H("the customer's transfers or logins in the 60 minutes before this one add up to a total of 40000 Taka or more"), L('f.cust_amt_60m', 'gte', 40000)],
  [H('this device was used for 2 or more transfers or MFS cash-outs of 10000 Taka or more in the 60 minutes before this one'), L('f.dev_big_60m', 'gte', 2)],
  [H('4 or more different senders paid this payee in the 15 minutes before this one'), L('f.senders_15m', 'gte', 4)],
  [H('3 or more different sending accounts sent transfers to this payee in the 30 minutes before this one, including this one'), L('f.cp_senders_30m', 'gte', 3)],
  [H('the largest card payment on this card in the 120 minutes before this one, including this one, is more than 50000 Taka'), L('f.card_max_120m', 'gt', 50000)],
  [H('the largest card payment on this card in the 30 minutes before this one is more than 5000 Taka'), L('f.card_max_30m', 'gt', 5000)],
  [H('the largest transfer from this account in the 60 minutes before this one is 50000 Taka or more'), L('f.tr_max_60m', 'gte', 50000)],
  [H('the account made 5 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 60 minutes before this one'), L('f.out_cnt_60m', 'gte', 5)],
  [H('the account made 5 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 30 minutes before this one'), L('f.out_count_30m', 'gte', 5)],
  [H('the account made 2 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 15 minutes before this one'), L('f.out_count_15m', 'gte', 2)],
  [H('the account made 2 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 20 minutes before this one'), L('f.out_count_20m', 'gte', 2)],
  [H('the account made 2 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 25 minutes before this one'), L('f.out_count_25m', 'gte', 2)],
  [H('the total of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 15 minutes before this one is 9000 Taka or more'), L('f.out_sum_15m', 'gte', 9000)],
  [H('the total of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 60 minutes before this one is 9000 Taka or more'), L('f.out_sum_60m', 'gte', 9000)],
  [H('the total of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 90 minutes before this one is 9000 Taka or more'), L('f.out_sum_90m', 'gte', 9000)],
  [H('the memo of the latest transfer or MFS cash-out from this account is missing'), L('f.last_out_memo', 'is_missing', null)],
  [H("the method of the customer's latest password reset is \"SMS\""), L('f.last_reset_method', 'eq', 'SMS')],
  [H('the device the customer last changed to is "D-9"'), L('f.new_device', 'eq', 'D-9')],
  [H('the customer last logged in successfully 2 minutes ago or less'), L('f.mins_since_login', 'lte', 2)],
  [H("the account's last outgoing payment was 1 minutes ago or less"), L('f.mins_since_out', 'lte', 1)],
  [H('the customer made 3 or more MFS cash-outs in the 60 minutes before this one'), L('f.cash_count_60m', 'gte', 3)],
  [H('the card was used 4 or more times in the 15 minutes before this one'), L('f.card_txn_15m', 'gte', 4)],
  [H('the card was used 6 or more times in the 30 minutes before this one'), L('f.card_30m', 'gte', 6)],
  [H('the customer failed to log in 3 or more times in the 25 minutes before this one'), L('f.failed_25m', 'gte', 3)],
  [H('the customer failed to log in 3 or more times in the 20 minutes before this one'), L('f.failed_logins_20m', 'gte', 3)],
  [H('the customer first paid this payee 400 days ago or more'), L('counterparty.first_seen_days', 'gte', 400)],
  [H("the payment was made away from the customer's home city and it's a transfer to a payee they have paid before"), { all: [L('txn.geo_is_home', 'eq', false), L('counterparty.is_new', 'eq', false)] }],
  [H('all of these are true: the amount is at least 1000 Taka, it\'s not the case that either the rail is INTERNAL or the payee\'s bank is "Byte City Bank", and the customer is aged 18-25'),
    { all: [L('event.amount', 'gte', 1000), { not: { any: [L('event.rail', 'eq', 'INTERNAL'), L('event.counterparty.bank', 'eq', 'Byte City Bank')] } }, L('event.customer.age_band', 'eq', '18-25')] }],
  [H('both the amount is at least 1000 Taka and the memo is "x"'), { all: [L('event.amount', 'gte', 1000), L('event.memo', 'eq', 'x')] }],
  [H('the merchant\'s category is one of "gambling", "crypto"'), L('event.merchant.category', 'in', ['gambling', 'crypto'])],
  [H('the biller category is not equal to "UTILITY"'), L('event.biller_category', 'neq', 'UTILITY')],
  [H('the device is "D-1"'), L('event.device_id', 'eq', 'D-1')],
  [H('the city where this event was made is "Dhaka"'), L('event.geo', 'eq', 'Dhaka')],
];

describe('M4 paraphrases (extended)', () => {
  for (const [text, when] of CASES) {
    it(text.slice(3, 100), () => {
      const r = parseRuleText(text);
      expect(r.when).toEqual(when);
      expect(r.soft).toEqual([]);
    });
  }
});
