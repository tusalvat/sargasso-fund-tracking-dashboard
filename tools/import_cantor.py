"""Turn one day's Cantor Prime report files into dashboard database documents.

Usage: python3 -I tools/import_cantor.py <reports dir> <database snapshot dir> <output dir>

<reports dir> holds the text of each emailed attachment, saved under its attachment name
(PDFs as '<name>.pdf.txt'). <database snapshot dir> holds the dashboard database as read with
ArtifactData list (config/, statements/, trades/, cash/), used to map securities and to keep
classifications already made. Writes <output dir>/<collection>/<id>.json for each new or changed
document and <output dir>/import.json with the checks and anything that needs a person to look at.
Nothing is written to the database here; the caller writes the output with ArtifactData batch.
"""
import csv, glob, io, json, os, re, sys
from datetime import date, timedelta

# exchange code for an issuer country, and the currency unit Bloomberg quotes on that exchange
COUNTRY_EXCH = {'US': 'US', 'GB': 'LN', 'IE': 'ID', 'SE': 'SS', 'NO': 'NO', 'IT': 'IM', 'FR': 'FP', 'DE': 'GY', 'NL': 'NA',
                'CH': 'SW', 'DK': 'DC', 'FI': 'FH', 'ES': 'SM', 'BE': 'BB', 'AT': 'AV', 'PT': 'PL', 'CA': 'CN', 'JP': 'JT',
                'HK': 'HK', 'AU': 'AU'}
EXCH_QUOTE = {'US': 'USD', 'LN': 'GBp', 'ID': 'EUR', 'SS': 'SEK', 'NO': 'NOK', 'IM': 'EUR', 'FP': 'EUR', 'GY': 'EUR', 'NA': 'EUR',
              'SW': 'CHF', 'DC': 'DKK', 'FH': 'EUR', 'SM': 'EUR', 'BB': 'EUR', 'AV': 'EUR', 'PL': 'EUR', 'CN': 'CAD', 'JT': 'JPY',
              'HK': 'HKD', 'AU': 'AUD'}
SUBUNIT = {'GBp': ('GBP', 0.01), 'GBX': ('GBP', 0.01), 'ZAc': ('ZAR', 0.01), 'ILs': ('ILS', 0.01)}


def unit(q):
    return SUBUNIT.get(q, (q.upper(), 1.0))


def num(v):
    if v is None:
        return None
    s = str(v).strip().replace(',', '')
    if not s:
        return None
    neg = s.startswith('(') and s.endswith(')')
    s = s.strip('()')
    try:
        x = float(s)
    except ValueError:
        return None
    return -x if neg else x


def r2(x):
    return round(x + 0.0, 2)


def find(d, part):
    hits = [f for f in glob.glob(os.path.join(d, '*')) if part.lower() in os.path.basename(f).lower()]
    hits.sort(key=lambda f: (len(os.path.basename(f)), f))
    return hits[0] if hits else None


def read_csv(path, first_col):
    """Rows of the CSV block whose header starts with first_col; Cantor wraps some files in disclaimer lines."""
    if not path:
        return None
    lines = open(path, encoding='utf-8', errors='replace').read().splitlines()
    start = next((i for i, l in enumerate(lines) if l.lstrip('﻿').startswith(first_col)), None)
    if start is None:
        return None
    block = []
    for l in lines[start:]:
        if not l.strip():
            break
        block.append(l)
    return list(csv.DictReader(io.StringIO('\n'.join(block))))


def load_db(snap):
    db = {}
    for c in ('config', 'statements', 'trades', 'cash'):
        db[c] = {}
        for f in glob.glob(os.path.join(snap, c, '*.json')):
            o = json.load(open(f))
            if isinstance(o, dict) and isinstance(o.get('data'), dict) and len(o) <= 4:
                o = o['data']
            db[c][os.path.splitext(os.path.basename(f))[0]] = o
    return db


def main(rep_dir, snap_dir, out_dir):
    db = load_db(snap_dir)
    book = (db['config'].get('book') or {}).get('securities', {})
    by_isin = {v['isin']: k for k, v in book.items() if isinstance(v, dict) and v.get('isin')}
    exc, checks = [], []

    pb = read_csv(find(rep_dir, 'Positions & Balances Extract'), 'PosType')
    smp = read_csv(find(rep_dir, 'Swap Margin Position'), 'Account Name')
    scs = read_csv(find(rep_dir, 'Swap Cash Summary'), 'Account Name')
    fcr = read_csv(find(rep_dir, 'FreeCredit Report'), 'BusinessDt')
    slf = read_csv(find(rep_dir, 'Stock Loan Fee Detail'), 'AccountNumber')
    led = read_csv(find(rep_dir, 'Trade Date Cash Ledger Extract(MTD)'), 'Account Type')
    abf_path = find(rep_dir, 'Asset Based Financing Detail')
    sda = read_csv(find(rep_dir, 'Swap Daily Activity'), 'Account Name')
    sua = read_csv(find(rep_dir, 'Swap Unwind Activity'), 'Account Name')
    if pb is None:
        raise SystemExit('No Positions & Balances Extract: cannot build a statement.')

    closing = [r for r in pb if r['PosType'] == 'Cash' and r['Description'].strip() == 'Closing Balance']
    biz = max([r['BusinessDate'] for r in closing] + [r['BusinessDate'] for r in pb if r['PosType'] == 'Position'])
    month = biz[:7]

    # security names: book by ISIN, then the ledger's Bloomberg ticker, then issuer country
    led_bbg = {}
    for r in (led or []):
        if r.get('ISIN') and r.get('BBG Ticker'):
            led_bbg[r['ISIN'].strip()] = r['BBG Ticker'].strip()

    def sec_for(isin, symbol, country):
        isin = (isin or '').strip()
        if isin in by_isin:
            return by_isin[isin]
        if isin in led_bbg:
            return led_bbg[isin] + ' Equity'
        ex = COUNTRY_EXCH.get((country or '').strip())
        cand = '%s %s Equity' % (symbol.strip(), ex) if ex else None
        if cand and cand in book:
            return cand
        if cand:
            exc.append('New security %s (%s) named %s from its issuer country; check the Bloomberg ticker.' % (symbol.strip(), isin, cand))
            return cand
        exc.append('Cannot name security %s (%s).' % (symbol, isin))
        return symbol.strip() + ' Equity'

    fx = {}
    positions, equity = [], 0.0
    for r in pb:
        if r['PosType'] != 'Position':
            continue
        sec = sec_for(r['ISIN'], r['Symbol'], r['IssuerCountry'])
        qty, px, ccy = num(r['TradeQuantity']), num(r['LocalCleanPrice']), r['LocalCurrency'].strip()
        mvb, mvl = num(r['BaseTdMarketValue']), num(r['LocalTdMarketValue'])
        equity += mvb or 0
        if ccy != 'USD' and num(r['FxRate']):
            fx[ccy] = num(r['FxRate'])
        p = {'security': sec, 'name': r['Description'].strip().title() if sec not in book else book[sec].get('name', r['Description'].strip()),
             'qty': qty, 'price': px, 'priceCcy': ccy, 'mvBase': r2(mvb), 'isin': r['ISIN'].strip()}
        ex = sec.split(' ')[-2] if len(sec.split(' ')) >= 3 else ''
        quote = EXCH_QUOTE.get(ex)
        if quote and unit(quote)[0] == ccy and unit(quote)[1] != 1:
            p['priceCcy'], p['price'] = quote, round(mvl / qty / unit(quote)[1], 6)
        if 'mutual fund' in r['SecuritySubType'].lower() or 'MMKT' in r['Description'].upper():
            p['instrument'] = 'mmf'
        positions.append(p)
    cash = []
    for r in closing:
        bal = num(r['LocalTdMarketValue'])
        ccy = r['LocalCurrency'].strip()
        equity += num(r['BaseTdMarketValue']) or 0
        if ccy != 'USD' and num(r['FxRate']):
            fx[ccy] = num(r['FxRate'])
        if bal:
            cash.append({'ccy': ccy, 'balance': bal, 'type': r['AccountType'].strip()})
    prime_equity = equity

    swap_cash, accr, swap_events = [], {}, []
    swap_equity = None
    if scs:
        for r in scs:
            c = r['CCY'].strip()
            if c == 'Base CCY':
                swap_equity = num(r['Total Cash']) + num(r['Unrealised MTM P&L'])
                checks.append(['Swap total equity per Cantor', num(r['Total Equity'])])
                continue
            if c != 'USD':
                fx[c] = num(r['FX'])
            swap_cash.append({'ccy': c, 'balance': num(r['Total Cash'])})
            accr.setdefault('swap_financing', []).append({'ccy': c, 'amount': num(r['Accrued Notional Interest']), 'note': 'Swap Cash Summary, accrued notional interest'})
            accr.setdefault('credit_interest_swap', []).append({'ccy': c, 'amount': num(r['Accrued Interest on Cash']), 'note': 'Swap account cash (Swap Cash Summary)'})
            for col, typ in (('Swap Interest', 'swap_financing'), ('Interest on Cash', 'credit_interest'), ('Dividends', 'dividend'),
                             ('Cash Received', 'transfer'), ('Cash Paid Out', 'transfer')):
                v = num(r.get(col))
                if v:
                    swap_events.append({'date': biz, 'ccy': c, 'amount': v, 'type': typ, 'account': 'swap', 'description': 'Swap account: ' + col,
                                        'sourceRef': 'SWAP|%s|%s|%s|%.2f' % (biz, col, c, v)})
            for col in ('Commission', 'Taxes & Fees', 'Adjustments'):
                v = num(r.get(col))
                if v:
                    exc.append('Swap account %s %s %s on %s: classify by hand.' % (col, c, v, biz))
    swap_pos = []
    for r in (smp or []):
        bbg, qty, ccy = r['BBG Code'].strip(), num(r['Quantity']), r['Currency'].strip()
        sec = by_isin.get(r['ISIN'].strip()) or bbg + ' Equity'
        ex = bbg.split(' ')[-1]
        home = EXCH_QUOTE.get(ex, ccy)
        mtm_val, cost = num(r['MTM Value']), num(r['Notional'])
        p = {'security': sec, 'name': book.get(sec, {}).get('name', r['Security Long Name'].strip().title()), 'qty': qty, 'instrument': 'swap',
             'costLocal': cost, 'mtmLocal': num(r['Unrealised MTM P&L']), 'isin': r['ISIN'].strip()}
        if unit(home)[0] == ccy:
            p['priceCcy'], p['price'] = home, round(mtm_val / qty / unit(home)[1], 6)
        else:
            p['priceCcy'], p['price'], p['nativeCcy'] = ccy, num(r['MTM Px']), home
        if ccy != 'USD' and num(r['Fx Rate (USD)']):
            fx[ccy] = num(r['Fx Rate (USD)'])
        swap_pos.append(p)
    for name, rows in (('Swap Daily Activity', sda), ('Swap Unwind Activity', sua)):
        if rows:
            exc.append('%s has %d row(s): add the swap trades by hand (format not yet mapped).' % (name, len(rows)))

    # Cantor's accruals: only categories whose sources are all present, so missing files fall back to estimates
    accruals = []
    if fcr is not None and 'credit_interest_swap' in accr:
        mtd = {}
        for r in fcr:
            if r['BusinessDt'][:7] == month and r['BusinessDt'] <= biz:
                mtd[r['Currency'].strip()] = mtd.get(r['Currency'].strip(), 0) - (num(r['Credit_ChargeInLocal']) or 0)
        for c, v in mtd.items():
            accruals.append({'category': 'credit_interest', 'ccy': c, 'amount': r2(v), 'note': 'Prime credit balance, month to date (FreeCredit Report)'})
        for x in accr['credit_interest_swap']:
            accruals.append(dict(x, category='credit_interest'))
    if abf_path:
        txt = open(abf_path, encoding='utf-8', errors='replace').read()
        tot = {}
        for m in re.finditer(r'Total For\s+([A-Z]{3})\s*,[^:]*:\s*[\d,.]+\s+[\d.]+\s+(\(?[\d,.]+\)?)', txt):
            tot[m.group(1)] = tot.get(m.group(1), 0) + num(m.group(2))
        for c, v in tot.items():
            accruals.append({'category': 'debit_interest', 'ccy': c, 'amount': r2(v), 'note': 'Asset Based Financing Detail, month to date'})
        if not tot:
            accruals.append({'category': 'debit_interest', 'ccy': 'USD', 'amount': 0})
    if slf is not None:
        last = {}
        for r in slf:
            k = (r['Currency'].strip(), r['ISIN'].strip())
            if r['BusinessDate'][:7] == month and r['BusinessDate'] <= biz and (k not in last or r['BusinessDate'] >= last[k][0]):
                last[k] = (r['BusinessDate'], num(r['MTDAccrual']) or 0)
        tot = {}
        for (c, _), (_, v) in last.items():
            tot[c] = tot.get(c, 0) + v
        for c, v in tot.items():
            accruals.append({'category': 'short_rebate', 'ccy': c, 'amount': r2(v), 'note': 'Stock Loan Fee Detail, month to date'})
        if not tot:
            accruals.append({'category': 'short_rebate', 'ccy': 'USD', 'amount': 0})
        accruals.append({'category': 'borrow_fee', 'ccy': 'USD', 'amount': 0})
    for x in accr.get('swap_financing', []):
        accruals.append(dict(x, category='swap_financing'))

    statement = {'date': biz, 'kind': 'daily', 'source': 'Cantor Prime reports email, business date ' + biz,
                 'equity': r2(prime_equity + (swap_equity or 0)), 'positions': positions + swap_pos, 'cash': cash,
                 'swapCash': swap_cash, 'fx': fx, 'accruals': accruals,
                 'notes': 'Prime net liquidation value %s; swap cash and unrealised PnL %s (before accrued interest).' % (
                     '{:,.2f}'.format(prime_equity), '{:,.2f}'.format(swap_equity or 0))}
    checks.append(['Prime net liquidation value', r2(prime_equity)])
    checks.append(['Swap cash and unrealised PnL', r2(swap_equity or 0)])

    # trades and cash activity from the month-to-date ledger, netted by order so cancels and rebooks collapse
    trades, events = {}, {}
    known_refs = {(d.get('sourceRef') or '') for d in db['cash'].values()} | {(d.get('sourceRef') or '') for d in db['trades'].values()}
    orders, mmf, other = {}, {}, []
    held = positions + [p for s in db['statements'].values() for p in (s.get('positions') or [])]
    mmf_syms = sorted({p['security'].split(' ')[0] for p in held if p.get('instrument') == 'mmf'})
    for r in (led or []):
        tt = r['Transaction Type'].strip()
        if tt in ('Opening Balance', 'Closing Balance', 'SHORT ACCOUNT MARK TO MARKET'):
            continue
        is_trade = re.search(r'\b(Buy|Sell|Short|Cover)\b', tt, re.I) is not None
        if is_trade and r['Client Reference ID'].strip():
            orders.setdefault(r['Client Reference ID'].strip(), []).append(r)
        elif 'MMKT' in r['Investment Description'].upper() or r['Symbol'].strip() in mmf_syms:
            k = (r['Symbol'].strip() or (mmf_syms or ['MMF'])[0], r['Trade Date'])
            mmf.setdefault(k, []).append(r)
        else:
            other.append(r)
    for ref, rows in orders.items():
        qty = sum(num(r['Quantity']) or 0 for r in rows)
        amt = sum(num(r['Local Amount']) or 0 for r in rows)
        comm = sum(num(r['LocalCCYCommission']) or 0 for r in rows)
        fees = sum(num(r['TotalFees']) or 0 for r in rows)
        live = [r for r in rows if 'cancel' not in r['Transaction Type'].lower()]
        base = live[-1] if live else rows[-1]
        if abs(qty) < 1e-9:
            if abs(amt) > 0.01:
                exc.append('Order %s nets to zero shares but %s %s of cash: check for a price correction.' % (ref, base['Settle CCY'], amt))
            continue
        sec = sec_for(base['ISIN'], base['Symbol'], base['Issuer Country'])
        ccy = base['Settle CCY'].strip()
        price = (-amt - comm - fees) / qty
        pccy = ccy
        ex = sec.split(' ')[-2] if len(sec.split(' ')) >= 3 else ''
        quote = EXCH_QUOTE.get(ex)
        if quote and unit(quote)[0] == ccy and unit(quote)[1] != 1:
            pccy, price = quote, price / unit(quote)[1]
        la, ba = num(base['Local Amount']), num(base['Base Amount'])
        doc = {'tradeDate': base['Trade Date'], 'settleDate': base['Settle Date'], 'security': sec, 'priceCcy': pccy, 'qty': qty,
               'price': round(price, 6), 'commission': r2(comm), 'fees': r2(fees), 'fx': round(abs(ba / la), 6) if la and ba else None,
               'instrument': 'equity', 'sourceRef': ref, 'source': 'Cantor trade date cash ledger, ' + biz,
               'notes': '%d ledger row(s): %s' % (len(rows), ', '.join(r['Transaction Type'].strip() for r in rows))}
        trades['T-' + re.sub(r'[^A-Za-z0-9_\-.]', '_', ref)] = doc
    for (sym, td), rows in mmf.items():
        v = sum(num(r['Local Amount']) or 0 for r in rows)
        if abs(v) < 0.005:
            continue
        d = date.fromisoformat(td)
        per = (d.replace(day=1) - timedelta(days=1)).strftime('%Y-%m') if d.day <= 3 else d.strftime('%Y-%m')
        ref = 'MMF|%s|%s|%.2f' % (sym, td, v)
        events['C-MMF-%s-%s' % (sym, td)] = {'date': rows[0]['Entry Date'] or td, 'ccy': rows[0]['Settle CCY'].strip() or 'USD', 'amount': r2(v), 'type': 'mmf_income',
                                              'security': sym + ' US Equity', 'period': per, 'account': 'prime', 'sourceRef': ref,
                                              'source': 'Cantor trade date cash ledger, ' + biz, 'description': '%s income for %s' % (sym, per)}
    KEYS = [('CREDIT INTEREST', 'credit_interest'), ('DEBIT INTEREST', 'debit_interest'), ('REBATE', 'short_rebate'), ('STOCK LOAN', 'borrow_fee'),
            ('BORROW', 'borrow_fee'), ('DIVIDEND', 'dividend'), ('WITHHOLDING', 'withholding_tax'), ('FX', 'fx_conversion'),
            ('WIRE', 'transfer'), ('JOURNAL', 'transfer'), ('TRANSFER', 'transfer')]
    for r in other:
        tt = r['Transaction Type'].strip()
        v = num(r['Local Amount']) or 0
        if abs(v) < 0.005:
            continue
        typ = next((t for k, t in KEYS if k in tt.upper()), None)
        ccy = r['Local Currency'].strip() or r['Settle CCY'].strip()
        ref = '%s|%s|%.2f|%s' % (r['Entry Date'], tt, v, ccy)
        if ref in known_refs:
            continue
        doc = {'date': r['Entry Date'], 'ccy': ccy, 'amount': r2(v), 'type': typ or 'other', 'account': 'prime', 'sourceRef': ref,
               'source': 'Cantor trade date cash ledger, ' + biz, 'description': tt + (' ' + r['Investment Description'].strip() if r['Investment Description'].strip() else '')}
        if r['BBG Ticker'].strip() and typ in ('dividend', 'withholding_tax'):
            doc['security'] = r['BBG Ticker'].strip() + ' Equity'
        if typ in ('credit_interest', 'debit_interest', 'short_rebate', 'borrow_fee'):
            d = date.fromisoformat(r['Entry Date'])
            doc['period'] = (d.replace(day=1) - timedelta(days=1)).strftime('%Y-%m') if d.day <= 5 else d.strftime('%Y-%m')
        if typ in (None, 'transfer'):
            exc.append('Ledger entry "%s" %s %s on %s recorded as %s: confirm what it is.' % (tt, ccy, v, r['Entry Date'], typ or 'other'))
        events['C-%s-%s-%s' % (re.sub(r'[^A-Za-z0-9]', '', tt)[:20], r['Entry Date'], ('%.2f' % v).replace('-', 'm'))] = doc
    for e in swap_events:
        if e['sourceRef'] in known_refs:
            continue
        events['C-SWAP-%s-%s-%s' % (e['type'], e['ccy'], e['date'])] = dict(e, source='Cantor Swap Cash Summary, ' + biz)

    # keep anything classified by hand: an existing document with the same sourceRef wins
    by_ref = {}
    for coll in ('trades', 'cash'):
        for k, d in db[coll].items():
            if d.get('sourceRef'):
                by_ref[(coll, d['sourceRef'])] = k
    out = {'statements': {biz: statement}, 'trades': {}, 'cash': {}}
    for coll, docs in (('trades', trades), ('cash', events)):
        for k, d in docs.items():
            if (coll, d['sourceRef']) in by_ref and by_ref[(coll, d['sourceRef'])] != k:
                continue
            old = db[coll].get(k)
            if old and all(old.get(f) == v for f, v in d.items()):
                continue
            out[coll][k] = d
    for coll, docs in out.items():
        os.makedirs(os.path.join(out_dir, coll), exist_ok=True)
        for k, d in docs.items():
            json.dump(d, open(os.path.join(out_dir, coll, k + '.json'), 'w'), indent=1)
    summary = {'businessDate': biz, 'checks': checks, 'exceptions': exc,
               'written': {c: sorted(d.keys()) for c, d in out.items()},
               'missing': [n for n, v in (('Swap Margin Position', smp), ('Swap Cash Summary', scs), ('FreeCredit Report', fcr), ('Stock Loan Fee Detail', slf),
                                          ('Trade Date Cash Ledger Extract(MTD)', led), ('Asset Based Financing Detail', abf_path)) if v is None]}
    json.dump(summary, open(os.path.join(out_dir, 'import.json'), 'w'), indent=1)
    print(json.dumps(summary, indent=1))


if __name__ == '__main__':
    if len(sys.argv) != 4:
        raise SystemExit(__doc__)
    main(*sys.argv[1:])
